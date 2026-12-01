/**
 * Session Autospace — Host half.
 * A scratch conversation starts in its own folder and a temporary workspace.
 * After the first turn, the Host retires that registration so DSH can list the
 * conversation in Ungrouped. DSH controls the effective cwd and sandbox policy.
 *
 * A per-profile ownership journal lets the Host resume interrupted creation and
 * cleanup. Before moving a folder, it checks its identity, activity and claims
 * from other sessions and workspaces.
 *
 * @module dsh-session-autospace
 */

import { execFile } from 'node:child_process'
import { accessSync, constants as FS_CONSTANTS, statSync } from 'node:fs'
import { access, lstat, mkdir, opendir, readdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { basename, dirname, format, isAbsolute, join, parse, relative, sep } from 'node:path'
import { homedir } from 'node:os'

/** URL prefix shared by every route this plugin serves. */
export const ROUTE_PREFIX = '/api/session-autospace'

/** Directory names are session ids; anything else under the root is left alone. */
const SESSION_ID_PATTERN = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Request bodies are tiny JSON objects; anything larger is hostile. */
const MAX_BODY_BYTES = 64 * 1024

/** Inventory walk bounds: a scratch folder holds a conversation's files, not a backup. */
const MEASURE_ENTRY_LIMIT = 20_000
const MEASURE_DEPTH_LIMIT = 8

/** Retry backoff for the post-send cleanup (milliseconds). */
const SETTLE_BACKOFF = [200, 800, 2000]

/** Confirmed stop-and-archive must settle before its working folder is trashed. */
const ARCHIVE_SETTLE_TIMEOUT_MS = 5_000
const ARCHIVE_SETTLE_POLL_MS = 50

/** `/inventory` cache lifetime. */
const INVENTORY_TTL_MS = 10_000

/** A folder younger than this may still be waiting for its session; never treat it as an orphan. */
const ORPHAN_GRACE_MS = 15_000

/** The last new-conversation choice this plugin remembers. */
const PICK_KINDS = ['scratch', 'workspace']

/** Documented defaults; a row config only needs to carry the fields it changes. */
const DEFAULTS = {
  workspaceRoot: '',
  pickerEntry: true,
  rememberPick: true,
  management: true,
  trashOnDelete: true,
  reuseBlank: true,
  abandonOnSwitch: true,
  autoReclaimHours: 24,
}

/**
 * Build one structured failure.
 * @param code - stable machine code the browser reports.
 * @param message - short message safe to show; never another path.
 * @returns the error with its code attached.
 */
function fail(code, message) {
  const error = new Error(message ?? code)
  error.code = code
  error.autospace = true
  return error
}

/**
 * Read a message out of an unknown thrown value.
 * @param error - thrown value.
 * @returns a short message.
 */
function messageOf(error) {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : 'unknown error'
}

/**
 * Wait for a delay.
 * @param ms - milliseconds.
 * @returns resolution after the delay.
 */
function delay(ms) {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}

/**
 * Wait until DSH's authoritative activity providers report no running work for
 * one Session. Archive stop requests are intentionally not settlement awaits,
 * so a caller that removes the Session's cwd must observe this boundary itself.
 * @param ctx - Cordis context exposing the workspace activity waterfall.
 * @param sessionId - Session whose work is stopping.
 * @param options - bounded timeout and polling interval for tests/deployments.
 * @returns whether activity settled and the last reported activity.
 */
export async function waitForSessionIdle(ctx, sessionId, options = {}) {
  const timeoutMs = Number.isFinite(Number(options.timeoutMs))
    ? Math.max(0, Number(options.timeoutMs))
    : ARCHIVE_SETTLE_TIMEOUT_MS
  const pollMs = Number.isFinite(Number(options.pollMs))
    ? Math.max(1, Number(options.pollMs))
    : ARCHIVE_SETTLE_POLL_MS
  const unknown = { idle: false, activity: [], observed: false }
  if (typeof ctx.waterfall !== 'function') return unknown
  // Zero requests a single observation; providers can still require asynchronous I/O.
  const deadline = Date.now() + (timeoutMs || ARCHIVE_SETTLE_TIMEOUT_MS)
  let activity
  do {
    let timer
    try {
      const empty = Promise.resolve([])
      const result = ctx.waterfall('workspace/session-activity', { sessionId }, () => empty)
      // Cordis returns the terminal callback directly when there are no providers.
      if (result === empty) return unknown
      activity = await Promise.race([
        result,
        new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())) }),
      ])
    } catch {
      return unknown
    } finally {
      clearTimeout(timer)
    }
    if (!Array.isArray(activity)) return unknown
    if (activity.length === 0) return { idle: true, activity, observed: true }
    const remaining = deadline - Date.now()
    if (timeoutMs === 0 || remaining <= 0) break
    await delay(Math.min(pollMs, remaining))
  } while (Date.now() < deadline)
  return { idle: false, activity, observed: true }
}

/**
 * Coerce a row config into the documented shape, clamping numbers and ignoring
 * unknown fields so an older/newer patch cannot break activation.
 * @param raw - the row's `config` value.
 * @returns the effective config.
 */
export function normalizeConfig(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const bool = (value, fallback) => (typeof value === 'boolean' ? value : fallback)
  const hours = Number(source.autoReclaimHours)
  return {
    workspaceRoot: typeof source.workspaceRoot === 'string' ? source.workspaceRoot.trim() : DEFAULTS.workspaceRoot,
    pickerEntry: bool(source.pickerEntry, DEFAULTS.pickerEntry),
    rememberPick: bool(source.rememberPick, DEFAULTS.rememberPick),
    management: bool(source.management, DEFAULTS.management),
    trashOnDelete: bool(source.trashOnDelete, DEFAULTS.trashOnDelete),
    reuseBlank: bool(source.reuseBlank, DEFAULTS.reuseBlank),
    abandonOnSwitch: bool(source.abandonOnSwitch, DEFAULTS.abandonOnSwitch),
    autoReclaimHours: Number.isFinite(hours) ? Math.min(8760, Math.max(0, Math.round(hours))) : DEFAULTS.autoReclaimHours,
  }
}

/**
 * Validate a config patch coming from the settings page.
 * @param patch - raw patch object.
 * @returns only the known, well-typed fields.
 */
function validateConfigPatch(patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw fail('CONFIG_INVALID', 'expected an object')
  const next = {}
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(DEFAULTS, key)) throw fail('CONFIG_INVALID', 'Unknown configuration field')
    if (key === 'workspaceRoot') {
      if (typeof value !== 'string') throw fail('CONFIG_INVALID', 'workspaceRoot must be a string')
      const trimmed = value.trim()
      if (trimmed.includes('\0')) throw fail('CONFIG_INVALID', 'workspaceRoot contains a NUL byte')
      if (trimmed !== '' && !isAbsolute(trimmed) && !trimmed.startsWith('~/')) {
        throw fail('ROOT_INVALID', 'The working path must be absolute')
      }
      next.workspaceRoot = trimmed
      continue
    }
    if (key === 'autoReclaimHours') {
      const hours = Number(value)
      if (!Number.isFinite(hours) || hours < 0 || hours > 8760) throw fail('CONFIG_INVALID', 'autoReclaimHours must be 0-8760')
      next.autoReclaimHours = Math.round(hours)
      continue
    }
    if (typeof value !== 'boolean') throw fail('CONFIG_INVALID', `${key} must be a boolean`)
    next[key] = value
  }
  return next
}

/**
 * Collect a bounded request body as UTF-8 text.
 * @param req - incoming request.
 * @returns the text, or null when the ceiling was exceeded (stream drained).
 */
async function readBoundedBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) {
      req.resume()
      return null
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

/**
 * Write one JSON response.
 * @param res - server response.
 * @param status - HTTP status.
 * @param payload - JSON-serializable body.
 */
function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

/** The authenticated Peer selected for this request must represent the Host owner. */
function ownerRejection(peer) {
  return peer?.principal?.kind === 'owner' && peer.authenticated !== false && !peer.signal?.aborted ? undefined : 403
}

/** A legacy rejection-only API can refuse a request, but cannot establish its owner. */
function rejectionStatus(value) {
  return Number.isInteger(value) && value >= 400 && value <= 599 ? value : 503
}

/** Older carriers omit the handler Peer. Ask Connection to authenticate this request. */
function fallbackRejection(ctx, req) {
  try {
    const connection = ctx.get('connection')
    if (typeof connection?.admit === 'function') {
      const admission = connection.admit(req)
      if (!admission || typeof admission !== 'object') return 503
      if ('rejection' in admission) return rejectionStatus(admission.rejection)
      return 'peer' in admission ? ownerRejection(admission.peer) : 503
    }
    return rejectionStatus(connection?.requestRejection?.(req))
  } catch {
    return 503
  }
}

/**
 * Resolve the configured working path without touching the filesystem.
 * @param config - effective config.
 * @returns the absolute path that will be used.
 */
export function configuredRoot(config) {
  const value = config.workspaceRoot
  if (value === '') return join(homedir(), 'DSH')
  if (value.startsWith('~/')) return join(homedir(), value.slice(2))
  return value
}

/** Inspect the target or its closest existing parent without creating anything. */
async function inspectRoot(input) {
  // A trailing separator otherwise makes lstat follow even a dangling final link.
  const target = format(parse(input))
  if (!isAbsolute(target) || target.includes('\0')) throw fail('ROOT_INVALID', 'The working path must be absolute and contain no NUL bytes')
  const facts = { path: target, exists: false, writable: false, projectBase: null }
  for (let candidate = target; ; candidate = dirname(candidate)) {
    let info
    try {
      info = await lstat(candidate)
    } catch (error) {
      if (error?.code === 'ENOENT' && dirname(candidate) !== candidate) continue
      return { ...facts, code: error?.code === 'ENOTDIR' ? 'ROOT_INVALID' : 'ROOT_UNWRITABLE' }
    }
    facts.exists = candidate === target
    try {
      const directory = await realpath(candidate)
      if (info.isSymbolicLink()) info = await lstat(directory)
      if (!info.isDirectory()) return { ...facts, code: 'ROOT_INVALID' }
      facts.projectBase = directory
      facts.path = facts.exists ? directory : join(directory, relative(candidate, target))
      // Honor a deliberately read-only directory even for a privileged POSIX host.
      if (process.platform !== 'win32' && (!(info.mode & 0o222) || !(info.mode & 0o111))) {
        return { ...facts, code: 'ROOT_UNWRITABLE' }
      }
      await access(directory, FS_CONSTANTS.W_OK | FS_CONSTANTS.X_OK)
      return { ...facts, writable: true }
    } catch (error) {
      const invalid = ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error?.code)
      return { ...facts, code: invalid ? 'ROOT_INVALID' : 'ROOT_UNWRITABLE' }
    }
  }
}

/** Resolve a writable directory using the same filesystem checks as the settings probe. */
async function ensureRoot(config) {
  const target = configuredRoot(config)
  let facts = await inspectRoot(target)
  if (facts.writable && !facts.exists) {
    try {
      await mkdir(facts.path, { recursive: true })
    } catch {
      throw fail('ROOT_UNWRITABLE', 'The working directory could not be created')
    }
    facts = await inspectRoot(target)
  }
  if (facts.writable && facts.exists) return facts.path
  if (facts.code === 'ROOT_INVALID') throw fail('ROOT_INVALID', 'The working path must resolve to a directory')
  throw fail('ROOT_UNWRITABLE', 'The working directory is inaccessible or cannot be written')
}

/**
 * Nearest ancestor, including the path itself, that holds a `.git` entry. DSH
 * stops walking up for project instructions at `.git`, so a conversation created
 * below one inherits that tree's AGENTS.md.
 * @param path - resolved working path.
 * @returns the project root, or null when no ancestor has `.git`.
 */
async function detectProjectRoot(path) {
  let current = path
  for (let depth = 0; depth < 12; depth += 1) {
    try {
      await lstat(join(current, '.git'))
      return current
    } catch {
      // No .git here; keep walking up.
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

/** Stream a bounded directory walk. Count links themselves and expose partial measurements. */
async function measure(path) {
  const size = { bytes: 0, files: 0, complete: true }
  const directories = [{ path, depth: 0 }]
  const pending = []
  let entries = 0
  async function countFile(child) {
    try {
      const info = await lstat(child)
      if (info.isDirectory()) {
        size.complete = false
        return
      }
      size.bytes += info.size
      size.files += 1
    } catch {
      size.complete = false
    }
  }
  scan: for (const current of directories) {
    try {
      if (await realpath(current.path) !== current.path) {
        size.complete = false
        continue
      }
      for await (const entry of await opendir(current.path)) {
        if (++entries > MEASURE_ENTRY_LIMIT) {
          size.complete = false
          break scan
        }
        const child = join(current.path, entry.name)
        if (entry.isDirectory()) {
          if (current.depth < MEASURE_DEPTH_LIMIT) directories.push({ path: child, depth: current.depth + 1 })
          else size.complete = false
        } else {
          pending.push(countFile(child))
          if (pending.length === 16) {
            await Promise.all(pending)
            pending.length = 0
          }
        }
      }
    } catch {
      size.complete = false
    }
  }
  await Promise.all(pending)
  return size
}

/**
 * Whether a directory currently holds no entries at all.
 * @param path - directory path.
 * @returns true when it is readable and empty.
 */
async function isEmptyDir(path) {
  try {
    if (!(await lstat(path)).isDirectory()) return false
    const dir = await opendir(path)
    try {
      return await dir.read() === null
    } finally {
      await dir.close()
    }
  } catch {
    return false
  }
}

/** Determine which recoverable move this process can actually attempt. */
function trashBackend() {
  try {
    const shell = createRequire(import.meta.url)('electron')?.shell
    if (typeof shell?.trashItem === 'function') return { method: 'electron', shell }
  } catch {
    // Standalone hosts can still use a native helper.
  }
  let method
  let candidates
  if (process.platform === 'darwin') {
    method = 'osascript'
    candidates = ['/usr/bin/osascript']
  } else if (process.platform === 'linux') {
    method = 'gio'
    candidates = (process.env.PATH ?? '').split(':').filter(isAbsolute).map(dir => join(dir, 'gio'))
  } else {
    // The Windows VisualBasic helper may permanently delete in service sessions.
    return { method: 'none' }
  }
  for (const file of candidates) {
    try {
      accessSync(file, FS_CONSTANTS.X_OK)
      if (statSync(file).isFile()) return { method, file }
    } catch {
      // Try the next installed helper.
    }
  }
  return { method: 'none' }
}

/** Availability is best effort; a volume or OS permission can still refuse a move. */
export function trashMethod() {
  return trashBackend().method
}

const FINDER_TRASH = [
  'on run argv',
  '  set targetFile to POSIX file (item 1 of argv)',
  '  tell application "Finder" to delete targetFile',
  'end run',
].join('\n')

/** Pass the target as one literal argument to the selected OS helper. */
export async function trashPath(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) throw fail('ROOT_INVALID', 'Expected an absolute folder path')
  const { method, file, shell } = trashBackend()
  if (method === 'none') throw fail('TRASH_UNAVAILABLE', 'No system Trash helper is available')
  try {
    if (method === 'electron') {
      await shell.trashItem(path)
    } else {
      const args = method === 'osascript' ? ['-e', FINDER_TRASH, path] : ['trash', '--', path]
      await new Promise((resolve, reject) => {
        execFile(file, args, { timeout: 20_000 }, error => error ? reject(error) : resolve())
      })
    }
    return method
  } catch {
    throw fail('TRASH_UNAVAILABLE', 'The system Trash could not complete the move')
  }
}

/**
 * Register the Host half.
 * @param ctx - the plugin's Cordis context.
 * @param rawConfig - the row config from the bundle patch or the user's patch.
 * @param options - optional system Trash adapter for isolated hosts and tests.
 */
export function apply(ctx, rawConfig, options = {}) {
  const moveToTrash = options.trash ?? trashPath
  const config = normalizeConfig(rawConfig)
  const log = typeof ctx.logger === 'function' ? ctx.logger('session-autospace') : console
  const records = new Map()
  const staged = new Map()
  const inflightPrepares = new Map()
  let inventoryCache
  let sweepReport = null
  let disposed = false
  const journalFile = memoryFile('ownership')
  // One queue spans overlapping Cordis generations during reload.
  const queueKey = Symbol.for('dsh-session-autospace.ownership-queues')
  const queues = globalThis[queueKey] ??= new Map()
  const queue = queues.get(journalFile) ?? { tail: Promise.resolve(), users: 0, revision: 0 }
  queues.set(journalFile, queue)
  queue.users += 1
  let journalRevision = -1
  ctx.effect(() => () => {
    disposed = true
    queue.users -= 1
    void queue.tail.then(() => {
      if (!queue.users && queues.get(journalFile) === queue) queues.delete(journalFile)
    })
  })
  /** Last new-conversation choice: `'scratch'`, `'workspace'`, or null. */
  let lastPick = null

  /** Read once at activation; every route that touches the choice awaits it. */
  let memoryReady = Promise.resolve()
  /** One durable write chain for the remembered choice. */
  let lastPickWrite = Promise.resolve()

  /**
   * The plugin's own state file. It stays outside the profile and outside the
   * working path, so a root change or a profile rebuild keeps the preference.
   * @returns the absolute path.
   */
  function memoryFile(kind = 'last-pick') {
    const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== ''
      ? process.env.DSH_HOME.trim()
      : join(homedir(), '.dsh')
    const profile = typeof process.env.DSH_PROFILE === 'string' && process.env.DSH_PROFILE.trim() !== ''
      ? process.env.DSH_PROFILE.trim().replace(/[^A-Za-z0-9._-]+/g, '-')
      : 'default'
    return join(home, 'session-autospace', `${kind}-${profile}.json`)
  }

  /**
   * Read the saved choice. A missing or unreadable file simply means "no
   * memory", never an activation failure.
   * @returns resolution after `lastPick` reflects the file.
   */
  async function loadMemory() {
    try {
      const value = JSON.parse(await readFile(memoryFile(), 'utf8'))
      lastPick = PICK_KINDS.includes(value?.kind) ? value.kind : null
    } catch {
      lastPick = null
    }
  }

  /**
   * Remember one new-conversation choice. The in-memory value wins even when
   * the write fails, so this page's behavior stays consistent.
   * @param kind - `'scratch'` or `'workspace'`.
   * @returns the stored choice.
   */
  async function rememberPick(kind) {
    if (!PICK_KINDS.includes(kind)) throw fail('MEMORY_INVALID', 'expected "scratch" or "workspace"')
    await memoryReady.catch(() => {})
    const at = Date.now()
    lastPick = kind

    const file = memoryFile()
    lastPickWrite = lastPickWrite.then(async () => {
      await mkdir(dirname(file), { recursive: true })
      const temporary = `${file}.${randomUUID()}.tmp`
      await writeFile(temporary, `${JSON.stringify({ version: 1, kind, at })}\n`, { mode: 0o600 })
      await rename(temporary, file)
    }).catch((error) => {
      log.warn?.(`could not save the last choice: ${messageOf(error)}`)
    })
    await lastPickWrite
    journalRevision = ++queue.revision
    return { kind, at }
  }

  memoryReady = loadMemory()

  /**
   * Run a task after the previously queued one, keeping the chain alive on failure.
   * @param task - async task.
   * @returns the task's result.
   */
  function serial(task) {
    const run = queue.tail.then(async () => {
      if (disposed) throw fail('HOST_UNAVAILABLE', 'The plugin is reloading')
      if (journalRevision !== queue.revision) {
        await loadJournal()
        await loadMemory()
      }
      return task()
    })
    queue.tail = run.catch(() => {})
    return run
  }

  function indexRecords(items) {
    records.clear()
    staged.clear()
    for (const item of items) {
      const record = { ...item, path: join(item.root, item.sessionId) }
      records.set(record.sessionId, record)
      if (record.phase === 'staged' && record.workspaceId) staged.set(record.sessionId, record)
    }
  }

  async function loadJournal() {
    let items = []
    try {
      const saved = JSON.parse(await readFile(journalFile, 'utf8'))
      if (saved.version !== 1 || !Array.isArray(saved.records)) throw new Error('Invalid ownership journal')
      items = saved.records
      for (const item of items) {
        if (!item || !SESSION_ID_PATTERN.test(item.sessionId) || typeof item.root !== 'string' || !isAbsolute(item.root)
          || !['allocating', 'preparing', 'staged', 'settled'].includes(item.phase)
          || (item.allocation != null && !/^\.autospace-[0-9a-f-]{36}$/.test(item.allocation))
          || !Array.isArray(item.receipts)) throw new Error('Invalid ownership record')
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw fail('OWNERSHIP_UNAVAILABLE', 'The ownership journal cannot be read')
    }
    indexRecords(items)
    journalRevision = queue.revision
  }

  async function saveRecord(record) {
    const next = new Map(records)
    next.set(record.sessionId, record)
    const items = [...next.values()]
    const temporary = `${journalFile}.${randomUUID()}.tmp`
    try {
      await mkdir(dirname(journalFile), { recursive: true, mode: 0o700 })
      await writeFile(temporary, JSON.stringify({ version: 1, records: items }), { mode: 0o600, flag: 'wx', flush: true })
      await rename(temporary, journalFile)
    } catch {
      throw fail('OWNERSHIP_UNAVAILABLE', 'Could not save the ownership journal')
    }
    indexRecords(items)
    journalRevision = ++queue.revision
    inventoryCache = undefined
    return records.get(record.sessionId)
  }

  /**
   * Archive through the authoritative registry, preserving its activity refusal
   * as a stable Session-running error.
   * @param sessionId - Session to archive.
   * @param options - whether the user confirmed stopping current work.
   */
  async function archiveSession(sessionId, options = {}) {
    const wr = ctx.get('workspaceRegistry')
    if (wr === undefined) throw fail('HOST_UNAVAILABLE', 'The workspace registry is unavailable')

    try {
      await wr.archiveSession(sessionId, options.stopActivity === true ? { stopActivity: true } : {})
    } catch (error) {
      const activity = Array.isArray(error?.activity) ? error.activity : []
      if (activity.length > 0 || error?.name === 'WorkspaceActiveSessionError') {
        const refusal = fail('SESSION_RUNNING', 'This conversation still has running work')
        refusal.activity = activity
        throw refusal
      }
      throw fail('ARCHIVE_FAILED', 'The workspace registry could not archive this conversation')
    }
  }

  /**
   * Read every visible session summary once.
   * @returns a map keyed by session id.
   */
  async function summaries() {
    const sc = ctx.get('sessionController')
    if (sc === undefined) throw fail('HOST_UNAVAILABLE', 'The session controller is unavailable')
    const value = await sc.list({}, new AbortController().signal)
    if (!Array.isArray(value?.items)) throw fail('HOST_UNAVAILABLE', 'The session list is unavailable')
    const map = new Map()
    for (const item of value.items) {
      if (!item?.sessionId) throw fail('HOST_UNAVAILABLE', 'The session list is incomplete')
      map.set(String(item.sessionId), item)
    }
    return map
  }

  /**
   * Load one session that must live directly in the current working path.
   * Session and folder are bound here, before any management route acts, so a
   * browser-supplied id can never address another workspace's conversation.
   * @param sessionId - candidate id.
   * @returns the summary, root, and folder path.
   */
  function assertScratch(summary, root, sessionId) {
    if (summary === undefined) throw fail('SESSION_MISSING', 'The session no longer exists')
    if (typeof summary.cwd !== 'string' || summary.cwd !== join(root, sessionId)) {
      throw fail('NOT_SCRATCH', 'The session does not live in the working path')
    }
    return summary
  }

  async function scratchSession(sessionId) {
    const id = String(sessionId)
    if (!SESSION_ID_PATTERN.test(id)) throw fail('BAD_REQUEST', 'not a session id')
    const root = await ensureRoot(config)
    const map = await summaries()
    const summary = assertScratch(map.get(id), root, id)
    return { summary, root, path: join(root, id) }
  }

  /**
   * Read a canonical directory's filesystem identity. Replacement folders and
   * symlinks must not inherit the receipt recorded for the original directory.
   */
  async function directoryIdentity(path) {
    const info = await lstat(path, { bigint: true })
    if (!info.isDirectory() || await realpath(path) !== path) return null
    if (info.ino === 0n) return null
    return `${info.dev}:${info.ino}`
  }

  async function folderState(record) {
    if (!record?.identity) return 'unverified'
    try {
      return await directoryIdentity(record.path) === record.identity ? 'owned' : 'unverified'
    } catch (error) {
      return error?.code === 'ENOENT' ? 'missing' : 'unverified'
    }
  }

  function publicError(error, fallback = 'INTERNAL') {
    if (error?.autospace === true) return { code: error.code, message: error.message }
    return { code: fallback, message: 'The host could not complete this operation' }
  }

  function inside(parent, child) {
    const suffix = relative(parent, child)
    return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`)
  }

  async function canonicalClaim(path) {
    if (!isAbsolute(path)) throw fail('OWNERSHIP_UNAVAILABLE', 'A working directory cannot be verified')
    try {
      return await realpath(path)
    } catch (error) {
      const parent = dirname(path)
      if (error?.code !== 'ENOENT' || parent === path) throw error
      return join(await canonicalClaim(parent), basename(path))
    }
  }

  async function allClaims(known = undefined) {
    const wr = ctx.get('workspaceRegistry')
    if (!wr) throw fail('HOST_UNAVAILABLE', 'The workspace registry is unavailable')
    const claims = []
    const canonical = new Map()
    const add = async (path, claim) => {
      if (typeof path !== 'string' || !path) throw fail('OWNERSHIP_UNAVAILABLE', 'A working directory cannot be verified')
      if (!canonical.has(path)) canonical.set(path, await canonicalClaim(path))
      claims.push({ ...claim, path, canonical: canonical.get(path) })
    }
    const workingDirectory = ctx.get('workingDirectory')
    const sessions = ctx.get('sessions')
    const sc = ctx.get('sessionController')
    for (const session of (known ?? await summaries()).values()) {
      const claim = { sessionId: String(session.sessionId) }
      if (session.cwd !== undefined) await add(session.cwd, claim)
      const projected = session.projections?.values?.workingDirectory
      if (typeof projected === 'string') await add(projected, claim)
      if (!workingDirectory) continue
      const live = sessions?.get?.(session.sessionId)
      if (live) {
        await add(workingDirectory.get(live), claim)
      } else if (projected === undefined || session.projections?.kind === 'cached') {
        // A cold list hint may be partial. Read the authoritative projection
        // before deciding whether a folder is unclaimed.
        const exact = await sc.projections?.({ sessionId: session.sessionId }, new AbortController().signal)
        const current = exact?.values?.workingDirectory
        if (exact?.kind !== 'sequenced' || current === undefined) throw fail('OWNERSHIP_UNAVAILABLE', 'A session working directory cannot be verified')
        if (current !== null) await add(current, claim)
      }
    }
    for (const workspace of wr.list()) {
      await add(String(workspace.path), { workspaceId: String(workspace.id), members: (workspace.sessionIds ?? []).map(String) })
    }
    return claims
  }

  function sharedFolder(record, claims, exceptSession = record.sessionId) {
    return claims.some(claim => {
      if (!inside(record.path, claim.path) && !inside(record.path, claim.canonical)) return false
      if (claim.sessionId) return claim.sessionId !== exceptSession
      return !(record.ownsWorkspace && claim.workspaceId === record.workspaceId && claim.canonical === record.path
        && claim.members.every(id => id === exceptSession))
    })
  }

  async function retireRegistration(record) {
    const wr = ctx.get('workspaceRegistry')
    if (!wr) throw fail('HOST_UNAVAILABLE', 'The workspace registry is unavailable')
    if (record.ownsWorkspace && record.workspaceId && !record.settlePending) {
      record = await saveRecord({ ...record, settlePending: true })
    }
    if (record.ownsWorkspace && record.workspaceId) {
      for (let attempt = 0; attempt <= SETTLE_BACKOFF.length; attempt += 1) {
        const workspace = wr.list().find(item => String(item.id) === record.workspaceId)
        if (!workspace || workspace.path !== record.path) break
        const expectedTitle = record.workspaceTitle ?? (String(record.locale).toLowerCase().startsWith('zh') ? '不指定工作区' : 'No workspace')
        if (workspace.title !== expectedTitle) break
        let claims
        try { claims = await allClaims() } catch { throw fail('SETTLE_FAILED', 'Workspace ownership could not be verified') }
        if (sharedFolder(record, claims)) break
        if (disposed) throw fail('HOST_UNAVAILABLE', 'Cleanup will resume after reload')
        try {
          await wr.delete(record.workspaceId)
          break
        } catch {
          if (attempt === SETTLE_BACKOFF.length) throw fail('SETTLE_FAILED', 'The temporary workspace could not be removed')
          await delay(SETTLE_BACKOFF[attempt])
        }
      }
    }
    return saveRecord({ ...record, phase: 'settled', workspaceId: null, ownsWorkspace: false, requestId: null, receipts: [], settlePending: false })
  }

  async function moveFolder(record, { keepFolder = false, emptyOnly = false, orphan = false } = {}) {
    const kept = reason => ({ trashed: false, kept: true, reason })
    if (keepFolder) return kept('requested')
    if (!orphan && !config.trashOnDelete) return kept('disabled')
    const state = await folderState(record)
    if (state === 'missing') return { trashed: false, alreadyGone: true }
    if (state !== 'owned') return kept('unverified')
    const idle = await waitForSessionIdle(ctx, record.sessionId, { timeoutMs: 0 })
    if (!idle.idle || !idle.observed) return { ...kept('activity'), activityPending: true, activity: idle.activity }
    let claims
    try { claims = await allClaims() } catch { return kept('unverified') }
    if (sharedFolder(record, claims, orphan ? null : record.sessionId)) return kept('shared')
    if (disposed || await folderState(record) !== 'owned') return kept('unverified')
    if (emptyOnly && !await isEmptyDir(record.path)) return kept('nonempty')
    if (disposed) return kept('unverified')
    try {
      const method = await moveToTrash(record.path)
      inventoryCache = undefined
      return { trashed: true, method }
    } catch (error) {
      log.warn?.(`Trash move failed: ${messageOf(error)}`)
      return { ...kept('trashFailed'), trashError: 'The system Trash could not complete the move' }
    }
  }

  /**
   * Drop one staged entry's temporary workspace registration.
   * @param sessionId - staged session id.
   * @returns the settled flag; a no-op reports `noop: true`.
   */
  async function settle(sessionId) {
    const entry = staged.get(sessionId)
    if (!entry) return { settled: true, noop: true }
    await retireRegistration(entry)
    return { settled: true }
  }

  /**
   * Put one still-blank scratch conversation away: archive the session, remove
   * the temporary registration, and move an empty folder to the Trash.
   * @param sessionId - staged session id.
   * @param options - `trash: false` keeps the folder.
   * @returns what happened.
   */
  async function abandon(sessionId, options = {}) {
    let entry = records.get(sessionId)
    if (!entry || (!options.reclaim && entry.phase !== 'staged' && !entry.pendingAbandon)) return { abandoned: false, noop: true }
    const summary = (await summaries()).get(sessionId)
    if (!summary || summary.cwd !== entry.path) return { abandoned: false, reason: 'unverified' }
    if (summary.blank !== true) {
      const result = await settle(sessionId)
      return { abandoned: false, settled: !result.noop }
    }
    const wr = ctx.get('workspaceRegistry')
    const archived = wr?.archivedSessionIds?.map(String).includes(sessionId)
    if (archived && !entry.pendingAbandon) {
      await settle(sessionId)
      return { abandoned: false, reason: 'archived' }
    }
    if (options.reclaim && !entry.pendingAbandon) {
      const hours = config.autoReclaimHours || 24
      const touched = Math.max(Number(summary.updatedAt) || 0, entry.touchedAt ?? entry.createdAt)
      if (Date.now() - touched < hours * 3_600_000) return { abandoned: false, reason: 'recent' }
    }
    const idle = await waitForSessionIdle(ctx, sessionId, { timeoutMs: 0 })
    if (summary.running || !idle.idle || !idle.observed) return { abandoned: false, activityPending: true }

    const keepFolder = options.trash === false || entry.keepFolder === true
    entry = await saveRecord({ ...entry, pendingAbandon: true, keepFolder })
    const current = (await summaries()).get(sessionId)
    const cutoff = Date.now() - (config.autoReclaimHours || 24) * 3_600_000
    if (disposed || !current || current.running || !current.blank || current.cwd !== entry.path
      || (options.reclaim && !archived && Math.max(current.updatedAt || 0, entry.touchedAt) > cutoff)) {
      await saveRecord({ ...entry, pendingAbandon: false })
      return { abandoned: false }
    }
    await archiveSession(sessionId)
    entry = await retireRegistration(entry)
    const outcome = await moveFolder(entry, { keepFolder, emptyOnly: true })
    if (!outcome.trashError && !outcome.activityPending) await saveRecord({ ...entry, pendingAbandon: false })
    return { abandoned: true, ...outcome }
  }

  /**
   * Check the folder, session and workspace before reusing a staged conversation.
   */
  async function eligibleBlank(record, known, wr, root) {
    if (!record || record.root !== root || record.phase !== 'staged' || record.pendingAbandon || record.settlePending) return false
    const summary = known.get(record.sessionId)
    if (!summary || summary.blank !== true || summary.running || summary.cwd !== record.path) return false
    if ((wr.archivedSessionIds ?? []).map(String).includes(record.sessionId)) return false
    const workspace = wr.list().find(item => String(item.id) === record.workspaceId)
    if (!workspace || workspace.path !== record.path || !(workspace.sessionIds ?? []).map(String).includes(record.sessionId)) return false
    return await folderState(record) === 'owned'
  }

  async function prepare(requestId, locale) {
    const root = await ensureRoot(config)
    const wr = ctx.get('workspaceRegistry')
    if (!wr) throw fail('HOST_UNAVAILABLE', 'The workspace registry is unavailable')
    const pending = [...records.values()].find(item => item.root === root && ['preparing', 'allocating'].includes(item.phase)
      && (requestId ? item.requestId === requestId : !item.requestId))
    if (pending) return finishPrepare(pending)
    const known = await summaries()
    const now = Date.now()
    const stages = [...staged.values()].sort((a, b) => b.touchedAt - a.touchedAt)
    // A receipt belongs to its live stage. Old records may retain the original
    // allocation requestId even when a previous release pruned its receipt.
    const priorRequest = requestId && stages.find(item => item.requestId === requestId || item.receipts.some(receipt => receipt.id === requestId))
    const ordered = priorRequest ? [priorRequest, ...stages.filter(item => item !== priorRequest)] : stages
    for (const item of ordered) {
      const prior = requestId && (item.receipts.find(receipt => receipt.id === requestId)
        ?? (item.requestId === requestId ? { id: requestId, reused: false } : null))
      if (!prior && !config.reuseBlank) continue
      if (!await eligibleBlank(item, known, wr, root)) continue
      const receipts = requestId && !prior ? [...item.receipts, { id: requestId, reused: true }] : item.receipts
      await saveRecord({ ...item, receipts, touchedAt: now })
      return { sessionId: item.sessionId, workspaceId: item.workspaceId, path: item.path, reused: prior ? prior.reused : true }
    }
    return createScratch(root, locale, requestId)
  }

  /**
   * Mint a session id, its folder, and the temporary workspace registration, then
   * create the blank session inside it.
   * @param locale - the requesting UI locale, for the workspace title.
   * @returns the created identities.
   */
  async function createScratch(root, locale, requestId) {
    const sessionId = `session-${randomUUID()}`
    const now = Date.now()
    const entry = await saveRecord({
      sessionId, root, path: join(root, sessionId), phase: 'allocating', locale, requestId,
      workspaceId: null, ownsWorkspace: false, identity: null, receipts: [], createdAt: now, touchedAt: now,
    })
    return finishPrepare(entry)
  }

  async function finishPrepare(entry) {
    const sc = ctx.get('sessionController')
    const wr = ctx.get('workspaceRegistry')
    if (!sc || !wr || disposed) throw fail('HOST_UNAVAILABLE', 'Session or workspace service unavailable')
    const { sessionId, path } = entry
    if (entry.phase === 'allocating') {
      // Record a private sibling directory's identity before publishing it as
      // the Session cwd. Both sides of the rename remain recognizable on restart.
      if (!entry.allocation) entry = await saveRecord({ ...entry, allocation: `.autospace-${randomUUID()}` })
      const temporary = join(entry.root, entry.allocation)
      if (!entry.identity) {
        try {
          await mkdir(temporary, { mode: 0o700 })
        } catch (error) {
          if (error?.code !== 'EEXIST') throw fail('ROOT_UNWRITABLE', 'The reserved folder could not be created')
        }
        const identity = await directoryIdentity(temporary)
        if (!identity || !await isEmptyDir(temporary)) throw fail('PREPARE_PENDING', 'The reserved folder cannot be verified')
        entry = await saveRecord({ ...entry, identity })
      }
      const state = await folderState(entry)
      if (state === 'missing' && await directoryIdentity(temporary) === entry.identity) {
        await rename(temporary, path)
      }
      if (await folderState(entry) !== 'owned') throw fail('PREPARE_PENDING', 'The reserved folder cannot be verified')
      entry = await saveRecord({ ...entry, allocation: null, phase: 'preparing' })
    }
    if (await folderState(entry) !== 'owned') throw fail('PREPARE_PENDING', 'The reserved folder cannot be verified')
    let workspace = wr.list().find(item => item.path === path)
    if (!workspace || String(workspace.id) !== entry.workspaceId) {
      // A registration already present after a crash has no verified creation ID.
      // It can host this Session but is never removed by the plugin.
      const title = String(entry.locale).toLowerCase().startsWith('zh') ? '不指定工作区' : 'No workspace'
      const absent = !workspace
      if (absent) workspace = await wr.create(path, title)
      const ownsWorkspace = absent && workspace.title === title
      entry = await saveRecord({ ...entry, workspaceId: String(workspace.id), workspaceTitle: title, ownsWorkspace })
    }
    let summary = (await summaries()).get(sessionId)
    if (!summary) {
      try {
        const created = await sc.create({ sessionId, workspaceId: workspace.id })
        if (String(created.sessionId) !== sessionId) throw fail('SESSION_CONFLICT', 'The requested session identity was unavailable')
      } catch (error) {
        if (error?.code === 'SESSION_CONFLICT') throw error
        summary = (await summaries()).get(sessionId)
        if (!summary) throw fail('PREPARE_PENDING', 'Preparation is incomplete. Retry to resume this conversation')
      }
      summary ??= (await summaries()).get(sessionId)
    }
    if (!summary || summary.cwd !== path) throw fail('SESSION_CONFLICT', 'The session working directory could not be verified')
    if (summary.blank !== true || summary.running || (wr.archivedSessionIds ?? []).map(String).includes(sessionId)) {
      await retireRegistration(entry)
      throw fail('SESSION_CONFLICT', 'This conversation is no longer available as a blank session')
    }
    if (!(workspace.sessionIds ?? []).map(String).includes(sessionId)) {
      try {
        await workspace.attachSession(sessionId)
      } catch {
        throw fail('PREPARE_PENDING', 'The conversation exists and is waiting for workspace attachment')
      }
    }
    const receipts = entry.requestId ? [{ id: entry.requestId, reused: false }] : []
    await saveRecord({ ...entry, phase: 'staged', receipts })
    return { sessionId, workspaceId: String(workspace.id), path, reused: false }
  }

  /**
   * Rebuild the staged table from durable registrations after a restart, and
   * classify every known scratch conversation.
   */
  async function sweep() {
    const wr = ctx.get('workspaceRegistry')
    if (!wr || !ctx.get('sessionController')) return
    const root = await ensureRoot(config)
    const report = { at: Date.now(), settled: 0, abandoned: 0, kept: 0, pending: 0 }
    for (const item of [...records.values()]) {
      if (disposed) break
      if (item.phase === 'settled' && !item.pendingAbandon) continue
      try {
        if (item.root !== root) {
          // Retire only the old registration. Keep the conversation and its original cwd.
          await retireRegistration({ ...item, pendingAbandon: false, keepFolder: true })
          report.settled += 1
          continue
        }
        if (item.phase === 'allocating' || item.phase === 'preparing') {
          await finishPrepare(item)
          report.kept += 1
          continue
        }
        const summary = (await summaries()).get(item.sessionId)
        if (item.pendingAbandon) {
          const result = await abandon(item.sessionId, { reclaim: true })
          if (result.abandoned && !result.trashError && !result.activityPending) report.abandoned += 1
          else report.pending += 1
        } else if (!await eligibleBlank(item, new Map([[item.sessionId, summary]]), wr, root)) {
          await retireRegistration(item)
          report.settled += 1
        } else if (config.autoReclaimHours && Date.now() - Math.max(item.touchedAt, summary.updatedAt) >= config.autoReclaimHours * 3_600_000) {
          const result = await abandon(item.sessionId, { reclaim: true })
          if (result.abandoned && !result.trashError && !result.activityPending) report.abandoned += 1
          else report.kept += 1
        } else {
          report.kept += 1
        }
      } catch (error) {
        report.pending += 1
        log.warn?.(`recovery pending for ${item.sessionId}: ${messageOf(error)}`)
      }
    }
    sweepReport = report
  }

  /**
   * Read the folder facts for every scratch directory under the root.
   * Capture identities alongside the response so a later size scan can detect replacement.
   */
  async function inventoryFacts(fresh) {
    const root = await ensureRoot(config)
    if (!fresh && inventoryCache?.root === root && Date.now() - inventoryCache.at < INVENTORY_TTL_MS) return inventoryCache
    const known = await summaries()
    const managedSessionIds = [...known.values()]
      .filter(item => SESSION_ID_PATTERN.test(String(item.sessionId)) && item.cwd === join(root, String(item.sessionId)))
      .map(item => String(item.sessionId))
    const folders = []
    const identities = new Map()
    const listed = new Set()
    const orphans = []
    let claims
    for (const dirent of await readdir(root, { withFileTypes: true })) {
      const id = dirent.name
      if (!SESSION_ID_PATTERN.test(id)) continue
      const path = join(root, id)
      const item = records.get(id)
      let info
      try { info = await lstat(path, { bigint: true }) } catch { continue }
      const exists = info.isDirectory() && !info.isSymbolicLink()
      const mtimeMs = Number(info.mtimeMs)
      if (exists && info.ino !== 0n) identities.set(id, `${info.dev}:${info.ino}`)
      const owned = !!(item?.root === root && item.identity && identities.get(id) === item.identity)
      folders.push({ id, exists, owned, mtimeMs })
      listed.add(id)
      if (!owned || item.phase !== 'settled' || item.keepFolder || known.has(id) || Date.now() - mtimeMs < ORPHAN_GRACE_MS) continue
      if (claims === undefined) {
        try { claims = await allClaims(known) } catch { claims = null }
      }
      if (claims && !sharedFolder(item, claims, null)) orphans.push(id)
    }
    for (const id of managedSessionIds) {
      if (!listed.has(id)) folders.push({ id, exists: false, owned: false, mtimeMs: 0 })
    }
    folders.sort((left, right) => left.id.localeCompare(right.id))
    const value = { root, sizes: false, folders, orphans, managedSessionIds }
    inventoryCache = { at: Date.now(), root, identities, value }
    return inventoryCache
  }

  async function inventory(request) {
    const { value, identities } = await serial(() => inventoryFacts(request.fresh === true))
    if (request.sizes !== true) return value
    // This snapshot belongs to this response. A slow walk must neither hold the
    // mutation queue nor overwrite newer cached facts after a root or session change.
    const folders = []
    for (const folder of value.folders) {
      if (disposed) throw fail('HOST_UNAVAILABLE', 'The plugin is reloading')
      const expected = identities.get(folder.id)
      if (!expected) { folders.push(folder); continue }
      const path = join(value.root, folder.id)
      let measured
      try {
        if (await directoryIdentity(path) === expected) {
          const size = await measure(path)
          if (await directoryIdentity(path) === expected) measured = size
        }
      } catch {
        // The directory was moved or became inaccessible during the scan.
      }
      folders.push({ ...folder, ...(measured ?? { complete: false }) })
    }
    return { ...value, sizes: true, folders }
  }

  /**
   * Verify one scratch directory and return its resolved path.
   * @param sessionId - session id whose folder is addressed.
   * @returns the `fs.realpath` of the folder.
   */
  async function scratchPath(sessionId) {
    const id = String(sessionId)
    if (!SESSION_ID_PATTERN.test(id)) throw fail('BAD_REQUEST', 'not a session id')
    const root = await ensureRoot(config)
    const path = join(root, id)
    let info
    try {
      info = await lstat(path)
    } catch {
      throw fail('FOLDER_MISSING', 'The folder no longer exists')
    }
    if (info.isSymbolicLink()) throw fail('SYMLINK_REJECTED', 'The folder is a symbolic link')
    if (!info.isDirectory()) throw fail('SYMLINK_REJECTED', 'The path is not a directory')
    const real = await realpath(path)
    if (dirname(real) !== root) throw fail('OUT_OF_ROOT', 'The folder is outside the working path')
    return real
  }

  /**
   * Archive the session with the confirmed stop and keep-folder choices.
   * Report the folder outcome separately so callers can retry a failed move.
   */
  async function deleteScratch(sessionId, options = {}) {
    const { summary, root, path } = await scratchSession(sessionId)
    let entry = records.get(sessionId)
    if (entry?.root !== root) entry = undefined
    // Record an explicit retention choice even when archive admission requires a retry.
    if (entry && typeof options.keepFolder === 'boolean' && options.keepFolder !== entry.keepFolder) {
      entry = await saveRecord({ ...entry, keepFolder: options.keepFolder })
    }
    if (summary.running === true && !options.stop) throw fail('SESSION_RUNNING', 'This conversation is still running')
    if (!options.stop && config.trashOnDelete && !options.keepFolder && !entry?.keepFolder && entry) {
      const preflight = await waitForSessionIdle(ctx, sessionId, { timeoutMs: 0 })
      if (!preflight.observed) throw fail('ACTIVITY_UNKNOWN', 'Activity could not be verified. The folder has been kept')
      if (!preflight.idle) {
        const refusal = fail('SESSION_RUNNING', 'This conversation still has running work')
        refusal.activity = preflight.activity
        throw refusal
      }
    }
    await archiveSession(sessionId, { stopActivity: options.stop === true })
    inventoryCache = undefined
    if (entry && (entry.workspaceId || entry.receipts.length)) entry = await retireRegistration(entry)
    const keepFolder = options.keepFolder === true || entry?.keepFolder === true
    if (keepFolder) return { archived: true, kept: true, trashed: false, reason: 'requested' }
    const idle = await waitForSessionIdle(ctx, sessionId, { timeoutMs: options.stop ? ARCHIVE_SETTLE_TIMEOUT_MS : 0 })
    if (!idle.idle || !idle.observed) {
      if (!options.stop && idle.observed && idle.activity.length) {
        const refusal = fail('SESSION_RUNNING', 'This conversation still has running work')
        refusal.activity = idle.activity
        throw refusal
      }
      return { archived: true, trashed: false, kept: true, activityPending: true, activity: idle.activity, path }
    }
    try { await lstat(path) } catch (error) {
      if (error?.code === 'ENOENT') return { archived: true, trashed: false, alreadyGone: true }
      throw error
    }
    const result = await moveFolder(entry, { keepFolder })
    return { archived: true, ...result, ...(result.trashError ? { path } : {}) }
  }

  /**
   * Read the facts the working-path card needs about a candidate directory,
   * without creating it: whether it exists, whether it could be created, and
   * whether project instructions above it would apply.
   * @param request - `{path}`.
   * @returns existence, writability, and the nearest `.git` ancestor.
   */
  async function probePath(request) {
    const raw = String(request.path ?? '').trim()
    if (raw === '') return { path: '', exists: false, writable: false, projectRoot: null }
    const { path, exists, writable, projectBase } = await inspectRoot(configuredRoot({ workspaceRoot: raw }))
    return { path, exists, writable, projectRoot: projectBase === null ? null : await detectProjectRoot(projectBase) }
  }

  /**
   * Run one management operation on a session.
   * @param request - `{sessionId, op, title?, stop?}`.
   * @returns acknowledgement.
   */
  async function sessionOperation(request) {
    const sessionId = String(request.sessionId ?? '')
    const op = String(request.op ?? '')
    const sc = ctx.get('sessionController')
    const wr = ctx.get('workspaceRegistry')
    if (sc === undefined || wr === undefined) throw fail('HOST_UNAVAILABLE', 'Session services unavailable')
    const { summary } = await scratchSession(sessionId)
    const archived = (wr.archivedSessionIds ?? []).map(String).includes(sessionId)
    switch (op) {
      case 'rename': {
        const title = String(request.title ?? '').trim()
        if (title === '' || title.length > 200) throw fail('BAD_REQUEST', 'title must be 1-200 characters')
        await sc.rename({ sessionId, title })
        return { ok: true }
      }
      case 'pin':
        if (archived) throw fail('SESSION_ARCHIVED', 'Unarchive the conversation before pinning it')
        await wr.pinSession(sessionId)
        return { ok: true }
      case 'unpin':
        await wr.unpinSession(sessionId)
        return { ok: true }
      case 'archive': {
        // `stopActivity` is the documented stop-and-archive verb; the browser
        // asks before using it on a running turn.
        if (summary.running === true && request.stop !== true) {
          throw fail('SESSION_RUNNING', 'This conversation is still running')
        }
        await archiveSession(sessionId, { stopActivity: request.stop === true })
        await settle(sessionId)
        return { ok: true }
      }
      case 'unarchive':
        await wr.unarchiveSession(sessionId)
        return { ok: true }
      default:
        throw fail('BAD_OP', `unknown operation: ${op}`)
    }
  }

  /**
   * Apply `{op, ids, keepFolder?}` to the selected sessions or folders.
   * Return changed, skipped and partially completed IDs, with failure details.
   */
  async function maintenance(request) {
    const op = String(request.op ?? '')
    if (!['reclaimBlank', 'orphans', 'rebuildMissing'].includes(op)) throw fail('BAD_OP', 'Unknown maintenance operation')
    const raw = Array.isArray(request.ids) ? [...new Set(request.ids.map(String))] : []
    const changed = [], partial = [], details = [], skipped = raw.slice(100)
    const root = await ensureRoot(config)
    for (const id of raw.slice(0, 100)) {
      if (!SESSION_ID_PATTERN.test(id)) { skipped.push(id); continue }
      let item = records.get(id)
      if (item?.root !== root) item = undefined
      try {
        if (disposed) throw fail('HOST_UNAVAILABLE', 'Maintenance will resume after reload')
        if (op === 'reclaimBlank') {
          if (!item) { skipped.push(id); continue }
          const result = await abandon(id, { reclaim: true, trash: request.keepFolder !== true })
          if (result.trashError || result.activityPending && result.abandoned) {
            partial.push(id); details.push({ id, ...result })
          } else if (result.abandoned || result.settled) {
            changed.push(id)
          } else { skipped.push(id) }
          continue
        }
        if (op === 'orphans') {
          if (!item || item.phase !== 'settled' || item.keepFolder || request.keepFolder === true || await folderState(item) !== 'owned') {
            skipped.push(id); continue
          }
          const known = await summaries()
          const info = await lstat(item.path)
          if (known.has(id) || Date.now() - info.mtimeMs < ORPHAN_GRACE_MS || sharedFolder(item, await allClaims(known), null)) {
            skipped.push(id); continue
          }
          const result = await moveFolder(item, { orphan: true })
          if (result.trashed) changed.push(id)
          else if (result.trashError) { partial.push(id); details.push({ id, ...result }) }
          else skipped.push(id)
          continue
        }
        const summary = (await summaries()).get(id)
        const path = join(root, id)
        if (!summary || summary.cwd !== path) { skipped.push(id); continue }
        try { await mkdir(path, { mode: 0o700 }) } catch (error) {
          if (error?.code !== 'EEXIST') throw error
          skipped.push(id); continue
        }
        if (item) await saveRecord({ ...item, identity: await directoryIdentity(path) })
        changed.push(id)
      } catch (error) {
        partial.push(id)
        details.push({ id, ...publicError(error, 'MAINTENANCE_FAILED') })
        log.warn?.(`maintenance pending for ${id}: ${messageOf(error)}`)
      }
    }
    inventoryCache = undefined
    return { changed, skipped, partial, details }
  }



  /**
   * Write one config patch through the config editor.
   * @param request - `{patch}`.
   * @returns the effective config.
   */
  async function writeConfig(request) {
    const patch = validateConfigPatch(request.patch)
    const editor = ctx.get('configEditor')
    const entry = ctx.fiber?.entry
    if (editor === undefined || entry === undefined) throw fail('CONFIG_UNAVAILABLE', 'Configuration cannot be saved in this profile')
    const merged = { ...config, ...patch }
    if (patch.workspaceRoot !== undefined) await ensureRoot(merged)
    try {
      await editor.edit(entry, current => ({ ...current, ...patch }))
    } catch (error) {
      throw fail('CONFIG_WRITE_FAILED', 'The host could not save the configuration')
    }
    inventoryCache = undefined
    return { config: merged }
  }

  /**
   * Build the settings page's read model.
   * @returns root, config, capabilities, and staged facts.
   */
  async function status() {
    await memoryReady.catch(() => {})
    const method = trashMethod()
    let root
    let rootError
    try {
      root = await ensureRoot(config)
    } catch (error) {
      root = configuredRoot(config)
      rootError = publicError(error, 'ROOT_INVALID')
    }
    return {
      root,
      home: homedir(),
      defaultRoot: join(homedir(), 'DSH'),
      configured: config.workspaceRoot !== '',
      rootError,
      projectRoot: rootError === undefined ? await detectProjectRoot(root) : null,
      config,
      caps: {
        webServer: ctx.get('webServer') !== undefined,
        connection: ctx.get('connection') !== undefined,
        sessionController: ctx.get('sessionController') !== undefined,
        workspaceRegistry: ctx.get('workspaceRegistry') !== undefined,
        configEditor: ctx.get('configEditor') !== undefined,
        events: typeof ctx.on === 'function',
        trash: method !== 'none',
        trashMethod: method,
      },
      staged: [...staged.entries()].map(([sessionId, entry]) => ({
        sessionId,
        workspaceId: entry.workspaceId,
        path: entry.path,
        createdAt: entry.createdAt,
      })),
      pendingSettles: [...records.values()].filter(entry => entry.pendingAbandon || entry.settlePending || ['allocating', 'preparing'].includes(entry.phase)).length,
      lastSweep: sweepReport,
      lastPick,
      version: detectVersion(),
    }
  }

  /** Route table: every entry is a POST that answers `{ok, value}` or `{ok: false, code, message}`. */
  const routeTable = [
    { path: '/status', run: async () => serial(status) },
    { path: '/config', run: async (body) => writeConfig(body) },
    { path: '/memory', run: async body => serial(() => rememberPick(String(body.kind ?? ''))) },
    {
      path: '/prepare',
      run: async (body) => {
        const requestId = typeof body.requestId === 'string' ? body.requestId.slice(0, 120) : ''
        if (requestId && inflightPrepares.has(requestId)) return inflightPrepares.get(requestId)
        const task = serial(async () => {
          const result = await prepare(requestId, typeof body.locale === 'string' ? body.locale : 'en')
          if (config.rememberPick) await rememberPick('scratch')
          return result
        })
        if (!requestId) return task
        inflightPrepares.set(requestId, task)
        try { return await task } finally { inflightPrepares.delete(requestId) }
      },
    },
    {
      path: '/settle',
      run: async (body) => serial(() => settle(String(body.sessionId ?? ''))),
    },
    {
      path: '/abandon',
      run: async (body) => serial(() => abandon(String(body.sessionId ?? ''), { trash: body.trash !== false })),
    },
    { path: '/inventory', run: inventory },
    { path: '/session-op', run: async (body) => serial(() => sessionOperation(body)) },
    { path: '/probe', run: async (body) => probePath(body) },
    {
      path: '/trash',
      run: async body => serial(() => deleteScratch(String(body.sessionId ?? ''), {
        stop: body.stop === true, keepFolder: typeof body.keepFolder === 'boolean' ? body.keepFolder : undefined,
      })),
    },
    {
      path: '/reveal',
      run: async (body) => {
        const sc = ctx.get('sessionController')
        if (sc === undefined || typeof sc.openWorkspacePath !== 'function') throw fail('HOST_UNAVAILABLE', 'Reveal is unavailable')
        let target
        if (body.sessionId !== undefined) {
          target = await scratchPath(body.sessionId)
        } else {
          const raw = String(body.path ?? '')
          const expanded = raw.startsWith('~/') ? join(homedir(), raw.slice(2)) : raw
          if (!isAbsolute(expanded)) throw fail('ROOT_INVALID', 'The path must be absolute')
          let real
          try {
            real = await realpath(expanded)
          } catch {
            throw fail('FOLDER_MISSING', 'The folder no longer exists')
          }
          const root = await ensureRoot(config)
          const inside = relative(root, real)
          if (inside === '' ? false : (inside.startsWith('..') || isAbsolute(inside))) {
            throw fail('OUT_OF_ROOT', 'The folder is outside the working path')
          }
          target = real
        }
        await sc.openWorkspacePath({ path: target, action: 'reveal' }, new AbortController().signal)
        return { revealed: true }
      },
    },
    { path: '/maintenance', run: async body => serial(() => maintenance(body)) },
  ]

  // The browser half talks over same-origin POST routes. `auth: 'required'`
  // declares them to the WebServer, which applies its own browser-trust fence
  // and authentication before the handler runs and passes the admitted Peer as
  // the third argument; a Host without that contract still reaches the local
  // owner check through its own Connection admission. Registering needs only the HTTP
  // carrier: without it the browser half reports the Host offline.
  ctx.inject(['webServer'], (sctx) => {
    const server = sctx.get('webServer')
    for (const route of routeTable) {
      sctx.effect(() => server.register({
        kind: 'exact',
        path: ROUTE_PREFIX + route.path,
        auth: 'required',
        handler: async (req, res, peer) => {
          try {
            const rejection = peer === undefined ? fallbackRejection(ctx, req) : ownerRejection(peer)
            if (rejection !== undefined) {
              res.statusCode = rejection
              res.end()
              return
            }
            if (req.method !== 'POST') {
              res.statusCode = 405
              res.setHeader('allow', 'POST')
              res.end()
              return
            }
            const text = await readBoundedBody(req)
            if (text === null) {
              sendJson(res, 413, { ok: false, code: 'BODY_TOO_LARGE', message: 'request body too large' })
              return
            }
            let body = {}
            if (text.trim() !== '') {
              try {
                body = JSON.parse(text)
              } catch {
                sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', message: 'invalid JSON body' })
                return
              }
            }
            if (body === null || typeof body !== 'object' || Array.isArray(body)) {
              sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', message: 'expected a JSON object' })
              return
            }
            const value = await route.run(body)
            sendJson(res, 200, { ok: true, value })
          } catch (error) {
            log.warn?.(`${route.path} failed: ${messageOf(error)}`)
            sendJson(res, 200, {
              ok: false,
              ...publicError(error),
              ...(Array.isArray(error?.activity) ? { activity: error.activity } : {}),
            })
          }
        },
      }), `session-autospace: POST ${route.path}`)
    }
  })

  // Primary settle channel: the first turn of a staged conversation.
  if (typeof ctx.on === 'function') {
    const dispose = ctx.on('session/event', (session, event) => {
      if (event?.type !== 'turn/start') return
      const sessionId = String(session?.id ?? '')
      if (!SESSION_ID_PATTERN.test(sessionId)) return
      void serial(() => settle(sessionId)).catch((error) => {
        log.warn?.(`settle after turn/start failed for ${sessionId}: ${messageOf(error)}`)
      })
    })
    ctx.effect(() => dispose, 'session-autospace: settle on first turn')
  }

  // Restore only journaled reservations and finish interrupted transitions.
  ctx.inject(['workspaceRegistry', 'sessionController'], () => {
    void serial(sweep).catch((error) => {
      log.warn?.(`activation sweep failed: ${messageOf(error)}`)
    })
  })
}

/**
 * Best-effort DSH version for the settings page's status footer.
 * @returns the desktop app version, or null when unknown.
 */
function detectVersion() {
  try {
    const electron = createRequire(import.meta.url)('electron')
    if (electron !== null && typeof electron === 'object' && typeof electron.app?.getVersion === 'function') {
      return String(electron.app.getVersion())
    }
  } catch {
    // Not an Electron main process.
  }
  return null
}
