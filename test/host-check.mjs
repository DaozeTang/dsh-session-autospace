/**
 * Host smoke test for index.js.
 *
 * Runs the real `apply(ctx, config)` against a stub Cordis context whose
 * session/workspace/storage services behave like the documented contracts, then
 * drives the plugin's HTTP routes through fake request/response objects. The
 * filesystem is real: every scratch folder, inventory read, and rebuild lands in
 * a unique directory under the repository's .tmp directory. A test Trash adapter
 * moves folders within that directory and can simulate a failed move.
 */

import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply, normalizeConfig, configuredRoot, waitForSessionIdle } from '../index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const tempRoot = path.join(here, '..', '.tmp')
await fsp.mkdir(tempRoot, { recursive: true })
const workdir = await fsp.mkdtemp(path.join(tempRoot, 'host-check-'))
const root = path.join(workdir, 'root')
const windows = process.platform === 'win32'
const directoryLinkType = windows ? 'junction' : 'dir'
// The plugin keeps its remembered choice under DSH_HOME; isolate it here so a
// test never touches the real one.
process.env.DSH_HOME = path.join(workdir, 'home')
process.env.DSH_PROFILE = 'check'
process.env.DSH_PROFILE_DIR = path.join(workdir, 'profile')
const mockTrash = path.join(workdir, 'trash')
await fsp.mkdir(mockTrash)
process.once('exit', () => { fs.rmSync(workdir, { recursive: true, force: true }) })
const ownerPeer = { id: 'test-browser', principal: { kind: 'owner' }, signal: new AbortController().signal }

// ────────────────────────────────────────────── fake DSH services ──

const trashCalls = []
const failingTrash = new Set()
const nativeCalls = []
assert.ok(!process.versions.electron, 'run host tests with Node so Electron Trash is unavailable')
childProcess.execFile = (command) => {
  nativeCalls.push(command)
  throw new Error(`Unexpected native command during host test: ${command}`)
}
syncBuiltinESMExports()

async function moveToTestTrash(dir) {
  const inside = path.relative(workdir, dir)
  assert.ok(inside && !inside.startsWith('..') && !path.isAbsolute(inside))
  trashCalls.push(dir)
  if (failingTrash.has(dir)) throw new Error('simulated Trash failure')
  await fsp.rename(dir, path.join(mockTrash, path.basename(dir)))
  return 'fixture'
}

let seq = 0
const sessions = new Map()
const workspaces = []
const archived = new Set()
const pinned = new Set()
let routeHandlers = new Map()
let sessionEventListener = null
let disposers = []
let configEditorCalls = []
const failingWorkspaceDeletes = new Set()
const activityBySession = new Map()
const activityChecks = new Map()
const stopRequests = []
let failWorkspaceAttach = false
let attachmentGate = null
let createCalls = 0
const attachCalls = []
const archiveGates = new Map()
const archiveStarted = new Map()

/** Hold one durable archive write open so a concurrent prepare can be tested. */
function gateArchive(sessionId) {
  let release
  let markStarted
  const gate = new Promise(resolve => { release = resolve })
  const entered = new Promise(resolve => { markStarted = resolve })
  archiveGates.set(sessionId, gate)
  archiveStarted.set(sessionId, { promise: entered, resolve: markStarted })
  return { entered, release: () => { archiveGates.delete(sessionId); release() } }
}

const currentActivity = (sessionId) => {
  if (activityBySession.has(sessionId)) return activityBySession.get(sessionId)
  return sessions.get(sessionId)?.running === true ? [{ kind: 'turn' }] : []
}

const sessionSummary = (session) => ({
  agentAvailable: true,
  sessionId: session.id,
  updatedAt: session.updatedAt,
  running: session.running,
  blank: session.blank,
  cwd: session.cwd,
  projections: session.projections,
})

const workspaceRegistry = {
  async create(dir, title) {
    const info = await fsp.lstat(dir)
    assert.ok(info.isDirectory(), 'workspace path must be an existing directory')
    const workspace = {
      id: `ws-${++seq}`,
      path: path.resolve(dir),
      title: title ?? path.basename(dir),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      sessionIds: [],
      async attachSession(sessionId) {
        attachCalls.push({ workspaceId: this.id, sessionId })
        if (attachmentGate) {
          attachmentGate.markStarted()
          await attachmentGate.released
        }
        if (failWorkspaceAttach) throw new Error('simulated registry persistence failure')
        if (!this.sessionIds.includes(sessionId)) this.sessionIds.unshift(sessionId)
      },
    }
    workspaces.unshift(workspace)
    return workspace
  },
  get(id) {
    return workspaces.find(workspace => workspace.id === id)
  },
  list() {
    return workspaces
  },
  get archivedSessionIds() {
    return [...archived]
  },
  async delete(id) {
    if (failingWorkspaceDeletes.has(id)) throw new Error('registry is busy')
    const index = workspaces.findIndex(workspace => workspace.id === id)
    if (index < 0) return false
    workspaces.splice(index, 1)
    return true
  },
  async archiveSession(sessionId, options = {}) {
    const session = sessions.get(sessionId)
    assert.ok(session !== undefined, 'archive target must exist')
    if (archived.has(sessionId)) return
    const activity = currentActivity(sessionId)
    if (activity.length > 0 && options.stopActivity !== true) {
      const error = new Error('session still has running work')
      error.name = 'WorkspaceActiveSessionError'
      error.activity = activity
      throw error
    }
    const started = archiveStarted.get(sessionId)
    started?.resolve()
    const gate = archiveGates.get(sessionId)
    if (gate !== undefined) await gate
    archiveStarted.delete(sessionId)
    archived.add(sessionId)
    stopRequests.push({ sessionId, stopActivity: options.stopActivity === true })
    // Model a normal turn cancelling immediately. Explicit activity doubles
    // remain until their test clears them so post-archive settling is observable.
    if (options.stopActivity === true && !activityBySession.has(sessionId)) session.running = false
  },
  async unarchiveSession(sessionId) {
    archived.delete(sessionId)
  },
  async pinSession(sessionId) {
    pinned.add(sessionId)
  },
  async unpinSession(sessionId) {
    pinned.delete(sessionId)
  },
}

const sessionController = {
  async list() {
    return { items: [...sessions.values()].map(sessionSummary) }
  },
  async create(request) {
    createCalls += 1
    const workspace = request.workspaceId === undefined ? undefined : workspaceRegistry.get(request.workspaceId)
    const cwd = workspace?.path ?? request.cwd ?? root
    const session = {
      id: request.sessionId ?? `session-${crypto.randomUUID()}`,
      cwd,
      blank: true,
      running: false,
      updatedAt: Date.now(),
      title: undefined,
    }
    sessions.set(session.id, session)
    if (workspace !== undefined) {
      try {
        await workspace.attachSession(session.id)
      } catch (cause) {
        const error = new Error('session created but attaching it failed', { cause })
        error.code = 'session/workspace-attach-failed'
        throw error
      }
    }
    return { sessionId: session.id }
  },
  async rename(request) {
    const session = sessions.get(request.sessionId)
    assert.ok(session !== undefined)
    session.title = request.title
    return { title: request.title, seq: 1 }
  },
  async openWorkspacePath() {
    return { opened: true }
  },
}

const webServer = {
  register(route) {
    routeHandlers.set(route.path, route)
    return () => { routeHandlers.delete(route.path) }
  },
}

const stubCtx = {
  fiber: { entry: { id: 'session-autospace' } },
  effect(fn) {
    const disposer = fn()
    if (typeof disposer === 'function') disposers.push(disposer)
    return typeof disposer === 'function' ? disposer : () => {}
  },
  inject(_deps, callback) {
    callback(stubCtx)
    return () => {}
  },
  on(event, listener) {
    if (event === 'session/event') sessionEventListener = listener
    return () => { sessionEventListener = null }
  },
  async waterfall(event, payload, next) {
    assert.equal(event, 'workspace/session-activity')
    const sessionId = payload.sessionId
    activityChecks.set(sessionId, (activityChecks.get(sessionId) ?? 0) + 1)
    const rest = await next()
    return [...currentActivity(sessionId), ...rest]
  },
  get(name) {
    switch (name) {
      case 'webServer': return webServer
      case 'connection': return { admit: () => ({ peer: ownerPeer }) }
      case 'sessionController': return sessionController
      case 'workspaceRegistry': return workspaceRegistry
      case 'configEditor':
        return {
          async edit(entry, change) {
            const next = change({ workspaceRoot: '', ...currentConfig })
            Object.assign(currentConfig, next)
            configEditorCalls.push(next)
          },
        }
      default: return undefined
    }
  },
  logger() {
    return { info: () => {}, warn: () => {} }
  },
}

let currentConfig = normalizeConfig({ workspaceRoot: root, trashOnDelete: false, autoReclaimHours: 0 })

// ─────────────────────────────────────────────── HTTP plumbing ──

function holdAttachment() {
  let markStarted
  let release
  const started = new Promise(resolve => { markStarted = resolve })
  const released = new Promise(resolve => { release = resolve })
  attachmentGate = { released, markStarted }
  return { started, release() { attachmentGate = null; release() } }
}

function testGate() {
  let signalEntry
  let release
  const entered = new Promise(resolve => { signalEntry = resolve })
  const open = new Promise(resolve => { release = resolve })
  return { entered, release, wait() { signalEntry(); return open } }
}

async function within(promise, message) {
  let timer
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), 3000)
    })
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function twoDaysLater(run) {
  const clock = Date.now
  Date.now = () => clock() + 48 * 3600_000
  try { return await run() } finally { Date.now = clock }
}

function mountHost() {
  for (const dispose of disposers.reverse()) dispose()
  disposers = []
  routeHandlers = new Map()
  apply(stubCtx, currentConfig, { trash: moveToTestTrash })
}

async function waitForSweep() {
  const deadline = Date.now() + 5000
  while ((await ok('/status')).lastSweep == null) {
    assert.ok(Date.now() < deadline, 'activation sweep did not finish')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

function makeRequest(body) {
  const text = body === undefined ? '' : JSON.stringify(body)
  return {
    method: 'POST',
    headers: { host: '127.0.0.1:49817', origin: 'http://127.0.0.1:49817' },
    resume() {},
    async *[Symbol.asyncIterator]() {
      if (text !== '') yield Buffer.from(text)
    },
  }
}

function makeResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(name, value) { this.headers[name] = value },
    end(text) { if (typeof text === 'string') this.body += text },
  }
}

async function call(route, body, peer) {
  const handler = routeHandlers.get(`/api/session-autospace${route}`)
  assert.ok(handler !== undefined, `route ${route} is not registered`)
  const res = makeResponse()
  await handler.handler(makeRequest(body), res, peer)
  const payload = res.body === '' ? null : JSON.parse(res.body)
  return { status: res.statusCode, payload }
}

async function ok(route, body) {
  const { status, payload } = await call(route, body)
  assert.equal(status, 200, `${route} http status`)
  assert.equal(payload.ok, true, `${route} failed: ${JSON.stringify(payload)}`)
  return payload.value
}

// ────────────────────────────────────────────────────── scenarios ──

const results = []
const step = (name, detail) => { results.push([name, detail]) }

assert.equal(path.basename(configuredRoot(normalizeConfig({}))), 'DSH', 'default root is ~/DSH')
assert.equal(normalizeConfig({ autoReclaimHours: 999 }).autoReclaimHours, 999)
assert.equal(normalizeConfig({ autoReclaimHours: -5 }).autoReclaimHours, 0)
assert.equal(normalizeConfig({ pickerEntry: 'yes' }).pickerEntry, true, 'non-boolean falls back to the default')
assert.equal('rowBadge' in normalizeConfig({ rowBadge: false }), false, 'a legacy rowBadge patch is ignored, not resurrected')
step('config normalization', 'defaults, clamping, type fallback')

mountHost()
assert.equal(routeHandlers.size, 12, `unexpected route count: ${[...routeHandlers.keys()].join(",")}`)
step('apply', '12 routes registered')

const initial = await ok('/status')
assert.equal(initial.root, await fsp.realpath(root))
assert.equal(initial.staged.length, 0)
assert.equal(initial.caps.trash, initial.caps.trashMethod !== 'none')
assert.equal(initial.lastPick, null, 'a fresh state has no remembered choice')
step('status', `root ${initial.root}`)

// the remembered choice round-trips through the Host
const remembered = await ok('/memory', { kind: 'workspace' })
assert.equal(remembered.kind, 'workspace')
assert.equal((await ok('/status')).lastPick, 'workspace')
const memoryFile = path.join(workdir, 'home', 'session-autospace', 'last-pick-check.json')
const storedMemory = JSON.parse(await fsp.readFile(memoryFile, 'utf8'))
assert.equal(storedMemory.kind, 'workspace')
const badMemory = await call('/memory', { kind: 'nonsense' })
assert.equal(badMemory.payload.ok, false)
assert.equal(badMemory.payload.code, 'MEMORY_INVALID')
step('memory', 'choice saved to DSH_HOME and reported by /status')

// prepare → folder, workspace, session
const prepared = await ok('/prepare', { requestId: 'r1', locale: 'en' })
assert.match(prepared.sessionId, /^session-[0-9a-f-]{36}$/)
assert.equal(prepared.path, path.join(root, prepared.sessionId))
assert.equal(prepared.reused, false)
const folderInfo = await fsp.lstat(prepared.path)
assert.ok(folderInfo.isDirectory())
if (!windows) assert.equal(folderInfo.mode & 0o777, 0o700)
assert.equal(workspaces.length, 1)
assert.equal(workspaces[0].title, 'No workspace')
assert.deepEqual(workspaces[0].sessionIds, [prepared.sessionId])
assert.equal(sessions.get(prepared.sessionId).cwd, prepared.path)
assert.equal((await ok('/status')).lastPick, 'scratch', 'a prepared scratch conversation is remembered')
step('prepare', 'private folder, temporary workspace, blank session and remembered choice')

// idempotent request id
const again = await ok('/prepare', { requestId: 'r1', locale: 'en' })
assert.equal(again.sessionId, prepared.sessionId)
assert.equal(again.reused, false)
step('prepare (same requestId)', 'returns the same session')

// reuseBlank on a second click
const reused = await ok('/prepare', { requestId: 'r2', locale: 'en' })
assert.equal(reused.sessionId, prepared.sessionId)
assert.equal(reused.reused, true)
step('prepare (reuseBlank)', 'reuses the blank scratch conversation')

// settle on the first turn (host channel)
const settled = await ok('/settle', { sessionId: prepared.sessionId })
assert.equal(settled.settled, true)
assert.equal(workspaces.length, 0)
assert.ok(fs.existsSync(prepared.path), 'settle keeps the folder')
let status = await ok('/status')
assert.equal(status.staged.length, 0)
step('settle', 'workspace registration gone, folder kept')

// a no-op settle is idempotent
const settledAgain = await ok('/settle', { sessionId: prepared.sessionId })
assert.equal(settledAgain.settled, true)
assert.equal(settledAgain.noop, true)
step('settle (idempotent)', 'no-op reported, not an error')

// turn event settles by itself
const eventPrepared = await ok('/prepare', { requestId: 'r3', locale: 'zh-CN' })
assert.equal(workspaces.length, 1)
assert.equal(workspaces[0].title, '不指定工作区')
assert.ok(sessionEventListener !== null, 'session/event listener installed')
sessionEventListener({ id: eventPrepared.sessionId }, { type: 'turn/start' })
await new Promise(resolve => setTimeout(resolve, 120))
assert.equal(workspaces.length, 0, 'turn/start settles through the event channel')
step('session/event settle', 'zh title, settled on turn/start')

// abandon keeps the folder when trash is off
const abandoned = await ok('/abandon', { sessionId: prepared.sessionId })
assert.equal(abandoned.abandoned, false, 'already settled, nothing left to abandon')
const abandonTarget = await ok('/prepare', { requestId: 'r4', locale: 'en' })
const abandoned2 = await ok('/abandon', { sessionId: abandonTarget.sessionId })
assert.equal(abandoned2.abandoned, true)
assert.equal(workspaces.length, 0, 'the temporary registration is gone')
assert.ok(fs.existsSync(abandonTarget.path), 'trashOnDelete=false keeps the folder')
assert.ok(archived.has(abandonTarget.sessionId), 'the blank conversation is archived')
step('abandon', 'archives the session, keeps the folder when trash is off')

// archive/pin/rename through the management route
const managed = await ok('/session-op', { sessionId: prepared.sessionId, op: 'rename', title: 'Renamed scratch' })
assert.equal(managed.ok, true)
assert.equal(sessions.get(prepared.sessionId).title, 'Renamed scratch')
await ok('/session-op', { sessionId: prepared.sessionId, op: 'pin' })
assert.ok(pinned.has(prepared.sessionId))
await ok('/session-op', { sessionId: prepared.sessionId, op: 'unpin' })
assert.ok(!pinned.has(prepared.sessionId))
await ok('/session-op', { sessionId: prepared.sessionId, op: 'archive' })
assert.ok(archived.has(prepared.sessionId))
await ok('/session-op', { sessionId: prepared.sessionId, op: 'unarchive' })
assert.ok(!archived.has(prepared.sessionId))
sessions.get(prepared.sessionId).running = true
const runningArchive = await call('/session-op', { sessionId: prepared.sessionId, op: 'archive' })
assert.equal(runningArchive.payload.ok, false, 'an unconfirmed archive must refuse a running turn')
assert.equal(runningArchive.payload.code, 'SESSION_RUNNING')
const forcedArchive = await call('/session-op', { sessionId: prepared.sessionId, op: 'archive', stop: true })
assert.equal(forcedArchive.payload.ok, true, 'the confirmed stop archives the running turn')
assert.ok(archived.has(prepared.sessionId))
sessions.get(prepared.sessionId).running = false
await ok('/session-op', { sessionId: prepared.sessionId, op: 'unarchive' })
step('session-op', 'rename, pin, refuse/confirm stop-and-archive, unarchive')

// delete = archive + Trash (archive only with the switch off)
const deleteTarget = await ok('/prepare', { requestId: 'r5', locale: 'en' })
const deleted = await ok('/trash', { sessionId: deleteTarget.sessionId })
assert.equal(deleted.archived, true, 'delete archives the conversation first')
assert.equal(deleted.trashed, false, 'trashOnDelete=false keeps the folder')
assert.equal(deleted.kept, true)
assert.ok(archived.has(deleteTarget.sessionId))
assert.ok(fs.existsSync(deleteTarget.path), 'folder kept when the switch is off')
sessions.get(deleteTarget.sessionId).running = true
const runningDelete = await call('/trash', { sessionId: deleteTarget.sessionId })
assert.equal(runningDelete.payload.ok, false)
assert.equal(runningDelete.payload.code, 'SESSION_RUNNING')
sessions.get(deleteTarget.sessionId).running = false
step('trash route', 'archives first, keeps the folder when the switch is off, refuses a running turn')

// Quiet archive uses authoritative activity admission and must not claim that
// work was stopped. Hidden jobs/subagents/schedules are not in summary.running.
stopRequests.length = 0
await ok('/session-op', { sessionId: prepared.sessionId, op: 'archive' })
assert.equal(stopRequests.at(-1)?.stopActivity, false, 'quiet archive must not request stopActivity')
await ok('/session-op', { sessionId: prepared.sessionId, op: 'unarchive' })
const hidden = await ok('/prepare', { requestId: 'hidden-activity' })
const { sessionId: hiddenId, path: hiddenDir } = hidden
await ok('/settle', { sessionId: hiddenId })
sessions.get(hiddenId).blank = false
activityBySession.set(hiddenId, [{ kind: 'job', items: [{ id: 'job-1', label: 'background work' }] }])
const hiddenArchive = await call('/session-op', { sessionId: hiddenId, op: 'archive' })
assert.equal(hiddenArchive.payload.ok, false)
assert.equal(hiddenArchive.payload.code, 'SESSION_RUNNING')
assert.equal(hiddenArchive.payload.activity[0].kind, 'job')
assert.ok(!archived.has(hiddenId), 'a refused archive must not mutate durable state')
const hiddenDelete = await call('/trash', { sessionId: hiddenId })
assert.equal(hiddenDelete.payload.code, 'SESSION_RUNNING')
assert.ok(fs.existsSync(hiddenDir), 'a refused delete must keep the folder')
activityBySession.delete(hiddenId)
// DSH short-circuits an already-archived id before its activity check. The
// plugin's post-archive barrier must still refuse to trash that cwd.
archived.add(hiddenId)
activityBySession.set(hiddenId, [{ kind: 'schedule' }])
const archivedActiveDelete = await call('/trash', { sessionId: hiddenId })
assert.equal(archivedActiveDelete.payload.code, 'SESSION_RUNNING')
assert.ok(fs.existsSync(hiddenDir), 'an already-archived active Session kept its folder')
activityBySession.delete(hiddenId)
archived.delete(hiddenId)
step('activity admission', 'quiet archive does not stop; hidden and already-archived activity is refused')

// Confirmed stop is asynchronous in DSH. The folder must stay until the
// activity waterfall becomes empty, and a timeout must fail safe.
activityBySession.set(hiddenId, [{ kind: 'job' }])
setTimeout(() => { activityBySession.delete(hiddenId) }, 15)
const waitedDelete = await ok('/trash', { sessionId: hiddenId, stop: true })
assert.equal(waitedDelete.archived, true)
assert.equal(waitedDelete.kept, true)
assert.ok((activityChecks.get(hiddenId) ?? 0) >= 2, 'delete did not wait for activity to settle')
const timeoutId = 'session-77777777-8888-4999-8aaa-cccccccccccc'
activityBySession.set(timeoutId, [{ kind: 'subagent' }])
const timeout = await waitForSessionIdle(stubCtx, timeoutId, { timeoutMs: 15, pollMs: 5 })
assert.equal(timeout.idle, false)
assert.equal(timeout.activity[0].kind, 'subagent')
activityBySession.delete(timeoutId)
const malformed = await waitForSessionIdle({ waterfall: async () => undefined }, timeoutId, { timeoutMs: 0 })
assert.equal(malformed.idle, false, 'a malformed activity response must not authorize folder removal')
step('archive settlement', 'Trash waits for activity; timeout or malformed state fails safe')

// A failed temporary Workspace cleanup must remain retryable instead of being
// forgotten after the Session has already been archived.
const deleteRetry = await ok('/prepare', { requestId: 'r7', locale: 'en' })
failingWorkspaceDeletes.add(deleteRetry.workspaceId)
const failedDelete = await call('/trash', { sessionId: deleteRetry.sessionId })
assert.equal(failedDelete.payload.ok, false)
assert.equal(failedDelete.payload.code, 'SETTLE_FAILED')
assert.ok(archived.has(deleteRetry.sessionId), 'archive is durable before cleanup')
assert.ok((await ok('/status')).staged.some(entry => entry.sessionId === deleteRetry.sessionId), 'failed cleanup lost its retry entry')
assert.ok(fs.existsSync(deleteRetry.path), 'failed cleanup must not trash the folder')
failingWorkspaceDeletes.delete(deleteRetry.workspaceId)
const retriedDelete = await ok('/trash', { sessionId: deleteRetry.sessionId })
assert.equal(retriedDelete.archived, true)
assert.ok(!(await ok('/status')).staged.some(entry => entry.sessionId === deleteRetry.sessionId), 'successful retry kept the staged entry')
step('trash cleanup retry', 'failed registration cleanup survives and succeeds on retry')

// inventory: sizes, orphans, missing detection
const orphanPath = path.join(root, `session-00000000-0000-4000-8000-000000000000`)
await fsp.mkdir(orphanPath, { recursive: true })
await fsp.writeFile(path.join(orphanPath, 'notes.md'), 'x'.repeat(2048))
const inventory = await ok('/inventory', { sizes: true })
assert.equal(inventory.root, await fsp.realpath(root))
const orphanId = path.basename(orphanPath)
assert.ok(!inventory.orphans.includes(orphanId), 'a UUID-shaped unowned folder is not a cleanup candidate')
assert.ok(inventory.managedSessionIds.includes(prepared.sessionId))
assert.ok(!inventory.managedSessionIds.includes(orphanId))
const orphanFolder = inventory.folders.find(folder => folder.id === orphanId)
assert.equal(orphanFolder.owned, false)
assert.equal(orphanFolder.bytes, 2048)
assert.equal(orphanFolder.files, 1)
assert.equal(orphanFolder.complete, true)
step('inventory', 'measured unknown folder is visible and excluded from cleanup')

// the working-path card probes a candidate directory without creating it
const probeRoot = await ok('/probe', { path: root })
assert.equal(probeRoot.exists, true)
assert.equal(probeRoot.writable, true)
const probeChild = await ok('/probe', { path: path.join(root, 'not-yet') })
assert.equal(probeChild.exists, false)
assert.equal(probeChild.writable, true, 'the parent is writable, so the directory can be created')
const probeRelative = await call('/probe', { path: 'relative/path' })
assert.equal(probeRelative.payload.ok, false)
assert.equal(probeRelative.payload.code, 'ROOT_INVALID')
step('probe', 'existence, writability, and absolute-path validation')

// a session outside the working path is not this plugin's conversation
const outsiderId = 'session-33333333-3333-4333-8333-333333333333'
const outsiderDir = path.join(workdir, 'outside')
await fsp.mkdir(outsiderDir, { recursive: true })
sessions.set(outsiderId, { id: outsiderId, cwd: outsiderDir, blank: true, running: false, updatedAt: Date.now() })
const outsiderRename = await call('/session-op', { sessionId: outsiderId, op: 'rename', title: 'x' })
assert.equal(outsiderRename.payload.ok, false, 'a foreign session must not be renamed')
assert.equal(outsiderRename.payload.code, 'NOT_SCRATCH')
const outsiderReclaim = await ok('/maintenance', { op: 'reclaimBlank', ids: [outsiderId] })
assert.deepEqual(outsiderReclaim.changed, [])
assert.ok(outsiderReclaim.skipped.includes(outsiderId), 'a foreign blank session is skipped by reclaim')
const outsiderRebuild = await ok('/maintenance', { op: 'rebuildMissing', ids: [outsiderId] })
assert.deepEqual(outsiderRebuild.changed, [])
assert.ok(outsiderRebuild.skipped.includes(outsiderId), 'a foreign session never gets a folder in this root')
const outsiderInventory = await ok('/inventory', { fresh: true })
assert.ok(!outsiderInventory.managedSessionIds.includes(outsiderId))
assert.ok(!outsiderInventory.folders.some(folder => folder.id === outsiderId), 'a foreign session has no folder row')
sessions.delete(outsiderId)
step('scratch binding', 'foreign sessions refused by management, inventory, and maintenance')

// an existing read-only directory is not reported writable
const readOnlyDir = path.join(workdir, 'readonly')
await fsp.mkdir(readOnlyDir)
const originalAccess = fsp.access
const testsPosixPermissions = !windows && process.getuid?.() !== 0
try {
  if (testsPosixPermissions) {
    await fsp.chmod(readOnlyDir, 0o500)
  } else {
    fsp.access = (dir, mode) => {
      if (dir === readOnlyDir) throw Object.assign(new Error('write denied'), { code: 'EACCES' })
      return originalAccess(dir, mode)
    }
    syncBuiltinESMExports()
  }
  const probeReadOnly = await ok('/probe', { path: readOnlyDir })
  assert.equal(probeReadOnly.exists, true)
  assert.equal(probeReadOnly.writable, false, 'a read-only directory must not inherit its parent permission')
} finally {
  if (testsPosixPermissions) await fsp.chmod(readOnlyDir, 0o700)
  fsp.access = originalAccess
  syncBuiltinESMExports()
}
step('probe (read-only)', 'existing directory judged on its own permissions')

const occupied = path.join(workdir, 'regular-file')
await fsp.writeFile(occupied, 'fixture')
const linkedDir = path.join(workdir, 'linked-dir')
const dangling = path.join(workdir, 'dangling')
const danglingTarget = path.join(workdir, 'absent-target')
await fsp.mkdir(danglingTarget)
await fsp.symlink(root, linkedDir, directoryLinkType)
await fsp.symlink(danglingTarget, dangling, directoryLinkType)
await fsp.rmdir(danglingTarget)
for (const candidate of [occupied, dangling]) {
  const probe = await ok('/probe', { path: candidate })
  assert.equal(probe.exists, true)
  assert.equal(probe.writable, false)
  assert.equal((await call('/config', { patch: { workspaceRoot: candidate } })).payload.ok, false)
}
const nestedProbe = await ok('/probe', { path: path.join(occupied, 'nested') })
assert.equal(nestedProbe.writable, false)
const linkedProbe = await ok('/probe', { path: linkedDir })
assert.equal(linkedProbe.exists, true)
assert.equal(linkedProbe.writable, true)
assert.equal(linkedProbe.path, await fsp.realpath(root))
assert.equal(fs.existsSync(danglingTarget), false)
step('probe (files and links)', 'regular files and dangling links cannot be saved as roots; directory links resolve')

// a deleted folder is still listed, marked missing
await fsp.rm(prepared.path, { recursive: true, force: true })
const inventoryAfter = await ok('/inventory', { fresh: true })
const missingEntry = inventoryAfter.folders.find(folder => folder.id === path.basename(prepared.path))
assert.ok(missingEntry !== undefined, 'a session whose folder vanished still has a row')
assert.equal(missingEntry.exists, false)
assert.ok(!inventoryAfter.orphans.includes(path.basename(prepared.path)), 'a missing folder is not an orphan')
step('inventory (missing folder)', 'known session reported with exists:false')

// rebuild a missing folder
await fsp.rm(prepared.path, { recursive: true, force: true })
const rebuilt = await ok('/maintenance', { op: 'rebuildMissing', ids: [prepared.sessionId] })
assert.deepEqual(rebuilt.changed, [prepared.sessionId])
assert.ok(fs.existsSync(prepared.path), 'folder recreated')
step('maintenance rebuildMissing', 'folder recreated')

// trash route validates before it touches anything
await fsp.rm(prepared.path, { recursive: true, force: true })
const missingTrash = await call('/trash', { sessionId: prepared.sessionId })
assert.equal(missingTrash.payload.ok, true, 'deleting an already-gone folder reaches the same end state')
assert.equal(missingTrash.payload.value.alreadyGone, true)
const badId = await call('/trash', { sessionId: '../../etc' })
assert.equal(badId.payload.ok, false)
assert.equal(badId.payload.code, 'BAD_REQUEST')
step('trash validation', 'already-gone folder is idempotent, traversal refused')

const revealedRoot = await ok('/reveal', { path: root })
assert.equal(revealedRoot.revealed, true)
const revealedSession = await ok('/reveal', { sessionId: deleteTarget.sessionId })
assert.equal(revealedSession.revealed, true)
const revealedOutside = await call('/reveal', { path: outsiderDir })
assert.equal(revealedOutside.payload.ok, false)
assert.equal(revealedOutside.payload.code, 'OUT_OF_ROOT')
step('reveal', 'root and folder revealed, outside path refused')

// a failed registration cleanup keeps the staged entry so the sweep can retry
const retryTarget = await ok('/prepare', { requestId: 'r6', locale: 'en' })
failingWorkspaceDeletes.add(retryTarget.workspaceId)
const failedAbandon = await call('/abandon', { sessionId: retryTarget.sessionId })
assert.equal(failedAbandon.payload.ok, false, 'a registration that could not be deleted is reported')
assert.equal(failedAbandon.payload.code, 'SETTLE_FAILED')
assert.equal((await ok('/status')).staged.length, 1, 'the staged entry survives the failed cleanup')
failingWorkspaceDeletes.delete(retryTarget.workspaceId)
const retriedAbandon = await ok('/abandon', { sessionId: retryTarget.sessionId })
assert.equal(retriedAbandon.abandoned, true)
assert.equal((await ok('/status')).staged.length, 0)
step('abandon (retry)', 'a failed registration cleanup is reported and retryable')

// config write goes through the config editor
const written = await ok('/config', { patch: { pickerEntry: false, autoReclaimHours: 6 } })
assert.equal(written.config.pickerEntry, false)
assert.equal(configEditorCalls.length, 1)
assert.equal(configEditorCalls[0].pickerEntry, false)
const badPatch = await call('/config', { patch: { nonsense: 1 } })
assert.equal(badPatch.payload.ok, false)
assert.equal(badPatch.payload.code, 'CONFIG_INVALID')
const relativeRoot = await call('/config', { patch: { workspaceRoot: 'relative/path' } })
assert.equal(relativeRoot.payload.ok, false)
assert.equal(relativeRoot.payload.code, 'ROOT_INVALID')
step('config write', 'patch persisted, unknown field and relative path refused')

// a rejected request never reaches a route
const trusted = makeRequest({})
const untrusted = makeResponse()
const adminHandler = routeHandlers.get('/api/session-autospace/status')
const originalGet = stubCtx.get
stubCtx.get = (name) => (name === 'connection' ? { admit: () => ({ rejection: 403 }) } : originalGet.call(stubCtx, name))
await adminHandler.handler(trusted, untrusted)
assert.equal(untrusted.statusCode, 403)
assert.equal(untrusted.body, '')
stubCtx.get = originalGet
step('trust fence', 'unadmitted request answered 403 with no body')

// DSH 0.2.2+ admits a registered route itself and hands the handler the Peer;
// the local fence must stay out of the way there, because connection.admit now
// re-enters this plugin's Context for connection.authentication.
assert.equal(adminHandler.auth, 'required', 'routes declare the Host auth policy')
const peerAdmitted = makeResponse()
stubCtx.get = (name) => (name === 'connection'
  ? { admit() { throw new Error('cannot get property "connection.authentication" without inject') } }
  : originalGet.call(stubCtx, name))
await adminHandler.handler(makeRequest({}), peerAdmitted, ownerPeer)
stubCtx.get = originalGet
assert.equal(peerAdmitted.statusCode, 200, 'a Host-admitted request needs no local fence')
assert.equal(JSON.parse(peerAdmitted.body).ok, true)
step('host admission', 'the admitted Peer replaces the local fence')

const restrictedPeer = { ...ownerPeer, principal: { kind: 'session', sessionId: prepared.sessionId } }
const refusedPeers = [restrictedPeer, {}, { ...ownerPeer, authenticated: false }, { ...ownerPeer, signal: AbortSignal.abort() }]
for (const peer of refusedPeers) {
  for (const route of ['/status', '/inventory', '/probe', '/config', '/prepare', '/trash', '/maintenance']) {
    const result = await call(route, { sessionId: prepared.sessionId, path: root }, peer)
    assert.ok([401, 403].includes(result.status), `${route} admitted an unauthorized peer`)
    assert.equal(result.payload, null)
  }
}
for (const connection of [
  { admit: () => ({ peer: restrictedPeer }) },
  { admit: () => ({ peer: {} }) },
  { requestRejection: () => undefined },
  undefined,
]) {
  stubCtx.get = name => name === 'connection' ? connection : originalGet.call(stubCtx, name)
  const denied = await call('/inventory')
  assert.ok([401, 403, 503].includes(denied.status))
  assert.equal(denied.payload, null)
}
stubCtx.get = originalGet
step('admission (restricted / no identity)', 'sensitive routes require owner identity through either Host contract')

// Matching names, titles and session ids predate receipts and do not prove ownership.
routeHandlers = new Map()
workspaces.length = 0
sessions.clear()
const staleDir = path.join(root, `session-11111111-1111-4111-8111-111111111111`)
await fsp.mkdir(staleDir, { recursive: true })
workspaces.push({
  id: 'ws-stale', path: staleDir, title: 'No workspace', createdAt: new Date(Date.now() - 72 * 3600_000).toISOString(), updatedAt: new Date().toISOString(), sessionIds: [],
})
const oldDir = path.join(root, `session-22222222-2222-4222-8222-222222222222`)
await fsp.mkdir(oldDir, { recursive: true })
const oldSessionId = path.basename(oldDir)
sessions.set(oldSessionId, { id: oldSessionId, cwd: oldDir, blank: true, running: false, updatedAt: Date.now() - 72 * 3600_000 })
workspaces.push({
  id: 'ws-old', path: oldDir, title: 'No workspace', createdAt: new Date(Date.now() - 72 * 3600_000).toISOString(), updatedAt: new Date().toISOString(), sessionIds: [oldSessionId],
})
currentConfig = normalizeConfig({ workspaceRoot: root, trashOnDelete: false, autoReclaimHours: 24 })
mountHost()
await waitForSweep()
assert.deepEqual(workspaces.map(w => w.id), ['ws-stale', 'ws-old'])
const legacyFacts = await ok('/inventory', { fresh: true, sizes: false })
assert.ok(legacyFacts.managedSessionIds.includes(oldSessionId))
assert.equal(legacyFacts.folders.find(row => row.id === oldSessionId).owned, false)
assert.ok(!archived.has(oldSessionId), 'the sweep must leave unproven legacy sessions alone')
assert.ok(fs.existsSync(oldDir) && fs.existsSync(staleDir))
step('legacy activation sweep', 'folders, sessions and registrations survive without proof of ownership')
assert.equal((await ok('/status')).lastPick, 'scratch', 'the remembered choice survives a restart')
step('memory (restart)', 'last choice reloaded from DSH_HOME')

// a fresh instance: reuse and request-id idempotency stay honest
routeHandlers = new Map()
workspaces.length = 0
sessions.clear()
archived.clear()
pinned.clear()
const reuseRoot = path.join(workdir, 'reuse-root')
await fsp.mkdir(reuseRoot, { recursive: true })
currentConfig = normalizeConfig({ workspaceRoot: reuseRoot, trashOnDelete: false, autoReclaimHours: 0 })
mountHost()
const archivedBlank = await ok('/prepare', { requestId: 'reuse-1', locale: 'en' })
await ok('/session-op', { sessionId: archivedBlank.sessionId, op: 'archive' })
const afterArchive = await ok('/prepare', { requestId: 'reuse-1', locale: 'en' })
assert.notEqual(afterArchive.sessionId, archivedBlank.sessionId, 'an archived blank conversation must not be returned by a cached prepare')
assert.equal(afterArchive.reused, false)
await ok('/trash', { sessionId: afterArchive.sessionId })
const afterDelete = await ok('/prepare', { requestId: 'reuse-1', locale: 'en' })
assert.notEqual(afterDelete.sessionId, afterArchive.sessionId, 'a deleted Session must not be returned by a cached prepare')
assert.equal(afterDelete.reused, false)
step('prepare (archived/deleted reuse)', 'archive and delete invalidate request-id receipts')

// A cached prepare must not bypass the management chain while the archive
// write is still in flight. The retry queues, then receives a fresh Session.
const raceTarget = await ok('/prepare', { requestId: 'delete-race', locale: 'en' })
const archiveGate = gateArchive(raceTarget.sessionId)
const deleting = call('/trash', { sessionId: raceTarget.sessionId })
await archiveGate.entered
let prepareSettled = false
const preparing = call('/prepare', { requestId: 'delete-race', locale: 'en' })
  .then(result => { prepareSettled = true; return result })
await new Promise(resolve => setTimeout(resolve, 25))
assert.equal(prepareSettled, false, 'prepare must queue while the archive is pending')
archiveGate.release()
const [deletedRace, preparedRace] = await Promise.all([deleting, preparing])
assert.equal(prepareSettled, true)
assert.equal(deletedRace.payload.ok, true)
assert.equal(preparedRace.payload.ok, true)
assert.notEqual(preparedRace.payload.value.sessionId, raceTarget.sessionId, 'prepare returned a Session while its delete was in flight')
step('prepare/delete race', 'cached prepare queues behind an in-flight archive')

routeHandlers = new Map()
workspaces.length = 0
sessions.clear()
archived.clear()
pinned.clear()
// Keep this group separate from state created under earlier roots.
const concurrentRoot = path.join(workdir, 'concurrent-root')
await fsp.mkdir(concurrentRoot, { recursive: true })
currentConfig = normalizeConfig({ workspaceRoot: concurrentRoot, trashOnDelete: false, autoReclaimHours: 0, reuseBlank: false })
mountHost()
const [dupOne, dupTwo] = await Promise.all([
  ok('/prepare', { requestId: 'double-click', locale: 'en' }),
  ok('/prepare', { requestId: 'double-click', locale: 'en' }),
])
assert.equal(dupOne.sessionId, dupTwo.sessionId, 'one requestId must produce one conversation')
assert.equal(workspaces.length, 1, 'one requestId must produce one registration')
step('prepare (concurrent)', 'one requestId maps to one conversation and one folder')

const trashRoot = path.join(workdir, 'trash-root')
currentConfig = normalizeConfig({ workspaceRoot: trashRoot, trashOnDelete: true, reuseBlank: false, autoReclaimHours: 0 })
mountHost()
await waitForSweep()
const prepare = requestId => ok('/prepare', { requestId })
const singleKeep = await prepare('keep-folder-single')
const singleResult = await ok('/trash', { sessionId: singleKeep.sessionId, keepFolder: true })
assert.equal(singleResult.archived, true)
assert.equal(singleResult.trashed, false)
assert.equal(singleResult.kept, true)
assert.ok(fs.existsSync(singleKeep.path))
assert.ok(!trashCalls.includes(singleKeep.path))
const keepRetry = await prepare('persistent-keep')
activityBySession.set(keepRetry.sessionId, [{ kind: 'job' }])
const refusedKeep = await call('/trash', { sessionId: keepRetry.sessionId, keepFolder: true })
assert.equal(refusedKeep.payload.code, 'SESSION_RUNNING')
activityBySession.delete(keepRetry.sessionId)
const keepAfterRetry = await ok('/trash', { sessionId: keepRetry.sessionId, stop: true })
assert.equal(keepAfterRetry.kept, true)
assert.ok(fs.existsSync(keepRetry.path))
assert.ok(!trashCalls.includes(keepRetry.path))
const bulkKeep = await prepare('keep-folder-bulk')
const reclaim = target => ok('/maintenance', { op: 'reclaimBlank', ids: [target.sessionId], keepFolder: true })
const tooNew = await reclaim(bulkKeep)
assert.deepEqual(tooNew.skipped, [bulkKeep.sessionId])
assert.ok(!archived.has(bulkKeep.sessionId))
const bulkResult = await twoDaysLater(() => reclaim(bulkKeep))
assert.deepEqual(bulkResult.changed, [bulkKeep.sessionId])
assert.ok(archived.has(bulkKeep.sessionId))
assert.ok(fs.existsSync(bulkKeep.path))
assert.ok(!trashCalls.includes(bulkKeep.path))
step('keepFolder (single and bulk)', 'the explicit choice preserves files even with Trash enabled; young blanks are ineligible')

const moved = await prepare('trash-success')
await fsp.writeFile(path.join(moved.path, 'notes'), 'kept by fixture')
const moveResult = await ok('/trash', { sessionId: moved.sessionId })
assert.equal(moveResult.trashed, true)
assert.ok(archived.has(moved.sessionId))
assert.ok(!fs.existsSync(moved.path))
assert.equal(await fsp.readFile(path.join(mockTrash, moved.sessionId, 'notes'), 'utf8'), 'kept by fixture')
assert.equal((await ok('/trash', { sessionId: moved.sessionId })).alreadyGone, true)
const orphan = await prepare('orphan-trash-failure')
await ok('/settle', { sessionId: orphan.sessionId })
sessions.delete(orphan.sessionId)
await fsp.utimes(orphan.path, new Date(0), new Date(0))
const eligible = await ok('/inventory', { sizes: false, fresh: true })
assert.ok(eligible.orphans.includes(orphan.sessionId))
failingTrash.add(orphan.path)
const cleanupOrphan = () => ok('/maintenance', { op: 'orphans', ids: [orphan.sessionId] })
const failedOrphan = await cleanupOrphan()
assert.deepEqual(failedOrphan.partial, [orphan.sessionId])
assert.ok(failedOrphan.details.some(d => d.id === orphan.sessionId && d.trashError))
assert.deepEqual(failedOrphan.changed, [])
assert.ok(trashCalls.includes(orphan.path))
assert.ok(fs.existsSync(orphan.path), 'failed Trash must never permanently remove even an empty directory')
failingTrash.delete(orphan.path)
assert.deepEqual((await cleanupOrphan()).changed, [orphan.sessionId])
assert.ok(fs.existsSync(path.join(mockTrash, orphan.sessionId)))
const failDelete = await prepare('trash-failure')
failingTrash.add(failDelete.path)
const trashFailure = await ok('/trash', { sessionId: failDelete.sessionId })
assert.equal(trashFailure.trashed, false)
assert.ok(trashFailure.trashError)
assert.ok(archived.has(failDelete.sessionId))
assert.ok(fs.existsSync(failDelete.path))
failingTrash.delete(failDelete.path)
step('Trash success and failure', 'confirmed move preserves contents and failed removal leaves an empty folder retryable')

for (const reference of ['same cwd', 'nested cwd', 'registered folder', 'registered subfolder', 'shared registration', 'projected cwd']) {
  const owned = await prepare(reference)
  const nested = path.join(owned.path, 'subdir')
  await fsp.mkdir(nested)
  const otherId = `session-${crypto.randomUUID()}`
  let registration
  if (reference === 'shared registration') {
    registration = workspaceRegistry.get(owned.workspaceId)
    await registration.attachSession(otherId)
  } else if (reference === 'projected cwd') {
    sessions.set(otherId, {
      id: otherId, cwd: workdir, blank: false, running: false,
      projections: { values: { workingDirectory: nested } },
    })
  } else if (reference.startsWith('registered')) {
    registration = await workspaceRegistry.create(reference === 'registered folder' ? owned.path : nested, 'User workspace')
  } else {
    sessions.set(otherId, { id: otherId, cwd: reference === 'same cwd' ? owned.path : nested, blank: false, running: false })
  }
  const result = await ok('/trash', { sessionId: owned.sessionId })
  assert.equal(result.archived, true, reference)
  assert.equal(result.trashed, false, reference)
  assert.ok(fs.existsSync(owned.path), reference)
  assert.ok(!trashCalls.includes(owned.path), reference)
  if (registration) assert.ok(workspaceRegistry.get(registration.id), reference)
  sessions.delete(otherId)
}
const legacyId = `session-${crypto.randomUUID()}`
const legacyPath = path.join(trashRoot, legacyId)
await fsp.mkdir(legacyPath)
sessions.set(legacyId, { id: legacyId, cwd: legacyPath, blank: true, running: false })
const legacy = await ok('/trash', { sessionId: legacyId })
assert.equal(legacy.trashed, false)
assert.ok(fs.existsSync(legacyPath))
assert.ok(!trashCalls.includes(legacyPath))
sessions.delete(legacyId)
await fsp.utimes(legacyPath, new Date(0), new Date(0))
const unknownCleanup = await ok('/maintenance', { ids: [legacyId], op: 'orphans' })
assert.deepEqual(unknownCleanup.skipped, [legacyId])
assert.ok(fs.existsSync(legacyPath))
step('ownership and references', 'preserves directories claimed by sessions or workspaces and unknown legacy folders')

const replaced = await prepare('replaced-path')
await ok('/settle', { sessionId: replaced.sessionId })
const originalCwd = path.join(workdir, 'original-cwd')
await fsp.rename(replaced.path, originalCwd)
await fsp.mkdir(replaced.path)
await fsp.writeFile(path.join(replaced.path, 'user.txt'), 'replacement')
const replacedFolder = await ok('/trash', { sessionId: replaced.sessionId })
assert.equal(replacedFolder.trashed, false)
assert.equal(await fsp.readFile(path.join(replaced.path, 'user.txt'), 'utf8'), 'replacement')
assert.ok(!trashCalls.includes(replaced.path))
const claimedOrphan = await prepare('claimed-orphan')
await ok('/settle', { sessionId: claimedOrphan.sessionId })
sessions.delete(claimedOrphan.sessionId)
await fsp.utimes(claimedOrphan.path, new Date(0), new Date(0))
const claimingId = `session-${crypto.randomUUID()}`
const alias = path.join(workdir, 'claimed-via-alias')
await fsp.symlink(claimedOrphan.path, alias, directoryLinkType)
sessions.set(claimingId, { id: claimingId, cwd: alias, blank: false, running: false })
const claimedFacts = await ok('/inventory', { fresh: true })
assert.ok(!claimedFacts.orphans.includes(claimedOrphan.sessionId))
const claimedCleanup = await ok('/maintenance', { op: 'orphans', ids: [claimedOrphan.sessionId] })
assert.ok(claimedCleanup.skipped.includes(claimedOrphan.sessionId))
assert.ok(fs.existsSync(claimedOrphan.path))
assert.ok(!trashCalls.includes(claimedOrphan.path))
sessions.delete(claimingId)
step('folder identity', 'a replacement directory and an orphan claimed by a symlinked cwd survive cleanup')

const unobserved = await prepare('unobserved-activity')
const activityProvider = stubCtx.waterfall
for (const unobservable of [
  undefined,
  (_event, _payload, next) => next(),
  async () => { throw new Error('provider offline') },
  async () => undefined,
]) {
  stubCtx.waterfall = unobservable
  const result = await call('/trash', { sessionId: unobserved.sessionId, stop: true })
  assert.notEqual(result.payload.value?.trashed, true)
  assert.ok(fs.existsSync(unobserved.path))
  assert.ok(!trashCalls.includes(unobserved.path))
}
stubCtx.waterfall = activityProvider
const neverObserved = await waitForSessionIdle({ waterfall: () => new Promise(() => {}) }, unobserved.sessionId, { timeoutMs: 10 })
assert.equal(neverObserved.idle, false)
assert.equal(neverObserved.observed, false)
const hiddenBlank = await prepare('hidden-job-switch')
activityBySession.set(hiddenBlank.sessionId, [{ kind: 'job' }])
await call('/abandon', { sessionId: hiddenBlank.sessionId })
assert.ok(!archived.has(hiddenBlank.sessionId))
assert.ok(!stopRequests.some(req => req.sessionId === hiddenBlank.sessionId && req.stopActivity))
assert.ok(fs.existsSync(hiddenBlank.path))
await twoDaysLater(() => reclaim(hiddenBlank))
assert.ok(!archived.has(hiddenBlank.sessionId))
assert.ok(!trashCalls.includes(hiddenBlank.path))
activityBySession.delete(hiddenBlank.sessionId)
const lateClaim = await prepare('late-claim')
await ok('/settle', { sessionId: lateClaim.sessionId })
sessions.delete(lateClaim.sessionId)
await fsp.utimes(lateClaim.path, new Date(0), new Date(0))
let releaseObservation
let markObserving
const observation = new Promise(resolve => { markObserving = resolve })
const proceed = new Promise(resolve => { releaseObservation = resolve })
stubCtx.waterfall = async (event, payload, next) => {
  if (payload.sessionId === lateClaim.sessionId) {
    markObserving()
    await proceed
  }
  return activityProvider(event, payload, next)
}
const collecting = ok('/maintenance', { op: 'orphans', ids: [lateClaim.sessionId] })
await observation
const lateHolder = `session-${crypto.randomUUID()}`
sessions.set(lateHolder, { id: lateHolder, cwd: lateClaim.path, blank: true, running: false })
releaseObservation()
const newlyClaimed = await collecting
stubCtx.waterfall = activityProvider
assert.ok(newlyClaimed.skipped.includes(lateClaim.sessionId))
assert.ok(fs.existsSync(lateClaim.path))
assert.ok(!trashCalls.includes(lateClaim.path))
sessions.delete(lateHolder)

const slow = await prepare('slow-job-delete')
activityBySession.set(slow.sessionId, [{ kind: 'job' }])
const stopping = gateArchive(slow.sessionId)
const slowDelete = ok('/trash', { sessionId: slow.sessionId, stop: true })
await stopping.entered
stopping.release()
await new Promise(resolve => setTimeout(resolve, 90))
assert.ok(fs.existsSync(slow.path))
assert.ok(!trashCalls.includes(slow.path), 'confirmed stop does not imply completion')
activityBySession.delete(slow.sessionId)
assert.equal((await slowDelete).trashed, true)
step('activity gates', 'missing, malformed, failing and slow providers cannot authorize premature Trash')

const filling = await prepare('blank-gains-file')
const claimGate = testGate()
const listSessions = sessionController.list
let abandoning
try {
  sessionController.list = async function(...args) {
    if (archived.has(filling.sessionId) && !workspaceRegistry.get(filling.workspaceId)) await claimGate.wait()
    return listSessions.apply(this, args)
  }
  abandoning = ok('/abandon', { sessionId: filling.sessionId })
  await within(claimGate.entered, 'abandon did not check references before moving its folder')
  await fsp.writeFile(path.join(filling.path, 'new.txt'), 'arrived during cleanup')
  claimGate.release()
  const result = await abandoning
  assert.equal(result.trashed, false)
  assert.equal(await fsp.readFile(path.join(filling.path, 'new.txt'), 'utf8'), 'arrived during cleanup')
  assert.ok(!trashCalls.includes(filling.path))
} finally {
  claimGate.release()
  await Promise.allSettled([abandoning])
  sessionController.list = listSessions
}
step('abandon while folder changes', 'a new file saved during reference checks preserves the folder')

const scanner = await prepare('inventory-scans')
const unreadable = await prepare('unreadable-tree')
const wide = await prepare('wide-tree')
const deniedDir = path.join(unreadable.path, 'unreadable')
await fsp.mkdir(deniedDir)
await fsp.writeFile(path.join(scanner.path, 'known'), '12345')
const deep = path.join(scanner.path, ...Array(12).fill('level'))
await fsp.mkdir(deep, { recursive: true })
await fsp.writeFile(path.join(deep, 'leaf'), 'hidden by depth limit')
const reads = []
const savedDirectoryReaders = { readdir: fsp.readdir, opendir: fsp.opendir }
const originalLstat = fsp.lstat
let yielded = 0
let fileStats = 0
try {
  for (const [name, original] of Object.entries(savedDirectoryReaders)) {
    fsp[name] = async function(dir, ...args) {
      if ([scanner, unreadable, wide].some(item => dir === item.path || String(dir).startsWith(item.path + path.sep))) reads.push(dir)
      if (name === 'opendir' && dir === wide.path) {
        return (async function*() {
          for (let i = 0; i < 20_100; i += 1) {
            yielded += 1
            yield { name: `generated-${i}`, isDirectory: () => false }
          }
        })()
      }
      if (dir === deniedDir) throw Object.assign(new Error('unreadable directory'), { code: 'EACCES' })
      return original.call(this, dir, ...args)
    }
  }
  fsp.lstat = async (child, ...args) => {
    if (path.dirname(child) === wide.path) {
      fileStats += 1
      return { size: 1, isDirectory: () => false }
    }
    return originalLstat.call(fsp, child, ...args)
  }
  syncBuiltinESMExports()
  for (const request of [{ fresh: true }, { fresh: true, sizes: false }]) {
    const facts = await ok('/inventory', request)
    const row = facts.folders.find(folder => folder.id === scanner.sessionId)
    assert.equal(row.exists, true)
    assert.equal(row.owned, true)
    assert.equal('bytes' in row, false)
    assert.equal('files' in row, false)
    assert.deepEqual(reads, [], 'inventory without sizes must not visit scratch folder contents')
    assert.equal(fileStats, 0)
  }
  const sizes = await ok('/inventory', { sizes: true })
  const measured = sizes.folders.find(folder => folder.id === scanner.sessionId)
  assert.equal(measured.complete, false)
  assert.equal(measured.files, 1)
  assert.equal(measured.bytes, 5)
  assert.equal(sizes.folders.find(folder => folder.id === unreadable.sessionId).complete, false)
  const capped = sizes.folders.find(folder => folder.id === wide.sessionId)
  assert.equal(capped.complete, false)
  assert.equal(capped.files, 20_000)
  assert.equal(capped.bytes, 20_000)
  assert.equal(fileStats, 20_000)
  assert.ok(yielded < 20_100)
  assert.ok(reads.includes(deniedDir))
  assert.ok(!reads.includes(deep), 'scan must stop at its depth bound')
} finally {
  Object.assign(fsp, savedDirectoryReaders, { lstat: originalLstat })
  syncBuiltinESMExports()
}
step('inventory scan bounds', 'facts skip child reads; unreadable and depth-limited trees expose partial totals')

const gatedFolder = await prepare('measure-during-create')
await fsp.writeFile(path.join(gatedFolder.path, 'sample'), 'abcd')
const scanGate = testGate()
const originalOpendir = fsp.opendir
let measuredInventory
let duringScan
try {
  fsp.opendir = async function(dir, ...args) {
    if (dir === gatedFolder.path) await scanGate.wait()
    return originalOpendir.call(this, dir, ...args)
  }
  syncBuiltinESMExports()
  measuredInventory = ok('/inventory', { fresh: true, sizes: true })
  await within(scanGate.entered, 'measured inventory did not reach a scratch folder')
  duringScan = (async () => {
    const created = await prepare('create-during-measure')
    const facts = await ok('/inventory', { sizes: false })
    assert.ok(facts.managedSessionIds.includes(created.sessionId))
    assert.ok(facts.folders.every(folder => !('bytes' in folder)))
    return created
  })()
  const created = await within(duringScan, 'a measured directory walk blocked prepare or facts-only inventory')
  scanGate.release()
  const sizes = await measuredInventory
  assert.equal(sizes.folders.find(folder => folder.id === gatedFolder.sessionId).bytes, 4)
  const latestFacts = await ok('/inventory')
  assert.ok(latestFacts.folders.some(folder => folder.id === created.sessionId))
  assert.ok(latestFacts.folders.every(folder => !('bytes' in folder)))
} finally {
  scanGate.release()
  await Promise.allSettled([measuredInventory, duringScan])
  fsp.opendir = originalOpendir
  syncBuiltinESMExports()
}
step('prepare during inventory', 'prepare and cheap inventory complete while an earlier measured walk is blocked')

const cleanBlank = await prepare('maintenance-clean')
const retryBlank = await prepare('maintenance-retry')
failingTrash.add(retryBlank.path)
const runBulk = ids => ok('/maintenance', { op: 'reclaimBlank', ids })
const batch = await twoDaysLater(() => runBulk([cleanBlank.sessionId, retryBlank.sessionId]))
assert.deepEqual(batch.changed, [cleanBlank.sessionId])
assert.deepEqual(batch.partial, [retryBlank.sessionId])
assert.ok(batch.details.some(d => d.id === retryBlank.sessionId && d.trashError))
assert.ok(fs.existsSync(retryBlank.path))
assert.ok(archived.has(retryBlank.sessionId))
failingTrash.delete(retryBlank.path)
const retried = await runBulk([retryBlank.sessionId])
assert.deepEqual(retried.changed, [retryBlank.sessionId])
assert.ok(fs.existsSync(path.join(mockTrash, retryBlank.sessionId)))
step('bulk partial recovery', 'successful and retryable moves have distinct results')

const journalFile = path.join(process.env.DSH_HOME, 'session-autospace', 'ownership-check.json')
const journal = async () => JSON.parse(await fsp.readFile(journalFile, 'utf8'))
const beforeFailure = createCalls
const sessionsBeforeFailure = new Set(sessions.keys())
failWorkspaceAttach = true
const partialCreation = await call('/prepare', { requestId: 'pending-attach' })
assert.equal(partialCreation.payload.code, 'PREPARE_PENDING')
assert.equal(createCalls, beforeFailure + 1, 'post-commit failure must not allocate a second session')
const committed = [...sessions.values()].filter(session => !sessionsBeforeFailure.has(session.id))
assert.equal(committed.length, 1)
const [pending] = committed
const pendingWorkspace = workspaces.find(w => w.path === pending.cwd)
const record = (await journal()).records.find(r => r.sessionId === pending.id)
assert.ok(record)
assert.equal(record.root, await fsp.realpath(trashRoot))
assert.equal(record.workspaceId, pendingWorkspace.id)
assert.ok(fs.existsSync(pending.cwd))
mountHost()
await waitForSweep()
assert.ok(fs.existsSync(pending.cwd))
assert.ok(workspaceRegistry.get(pendingWorkspace.id))
failWorkspaceAttach = false
const repaired = await prepare('pending-attach')
assert.equal(repaired.sessionId, pending.id)
assert.equal(repaired.workspaceId, pendingWorkspace.id)
assert.deepEqual(pendingWorkspace.sessionIds, [pending.id])
assert.equal(createCalls, beforeFailure + 1)
assert.ok(attachCalls.filter(entry => entry.sessionId === pending.id).length >= 2)
step('post-create recovery', 'retry repairs durable Session membership after reload without creating another cwd or Session')

failWorkspaceAttach = true
const partialArchived = await call('/prepare', { requestId: 'archived-pending' })
assert.equal(partialArchived.payload.code, 'PREPARE_PENDING')
const archivedPending = [...sessions.values()].at(-1)
await workspaceRegistry.archiveSession(archivedPending.id)
failWorkspaceAttach = false
mountHost()
await waitForSweep()
const afterPendingArchive = await prepare('archived-pending')
assert.notEqual(afterPendingArchive.sessionId, archivedPending.id)
assert.ok(fs.existsSync(archivedPending.cwd))
assert.ok(archived.has(archivedPending.id))
assert.ok(!workspaces.some(w => w.path === archivedPending.cwd), 'a partial registration retired after external archive')

const beforeRace = createCalls
const attaching = holdAttachment()
const inFlight = prepare('attach-vs-reload')
await attaching.started
const duringAttach = [...sessions.values()].at(-1)
const attachingWorkspace = workspaces.find(w => w.path === duringAttach.cwd)
mountHost()
await new Promise(resolve => setImmediate(resolve))
assert.ok(fs.existsSync(duringAttach.cwd))
assert.ok(workspaceRegistry.get(attachingWorkspace.id))
attaching.release()
await inFlight
await waitForSweep()
const recoveredRace = await prepare('attach-vs-reload')
assert.equal(recoveredRace.sessionId, duringAttach.id)
assert.equal(createCalls, beforeRace + 1)
assert.deepEqual(attachingWorkspace.sessionIds, [duringAttach.id])
step('sweep vs attach', 'overlapping activations retain the pending Session and exactly one registration')

const switched = await prepare('switch-away')
await ok('/abandon', { sessionId: switched.sessionId, trash: false })
mountHost()
await waitForSweep()
assert.notEqual((await prepare('switch-away')).sessionId, switched.sessionId)
assert.ok(archived.has(switched.sessionId))
assert.ok(fs.existsSync(switched.path))
const notBlank = await prepare('nonblank-switch')
sessions.get(notBlank.sessionId).blank = false
const switchInUse = await ok('/abandon', { sessionId: notBlank.sessionId })
assert.equal(switchInUse.abandoned, false)
assert.ok(!archived.has(notBlank.sessionId))
assert.ok(fs.existsSync(notBlank.path))
const extArchive = await prepare('external-archive')
await workspaceRegistry.archiveSession(extArchive.sessionId)
mountHost()
await waitForSweep()
assert.notEqual((await prepare('external-archive')).sessionId, extArchive.sessionId)
assert.ok(archived.has(extArchive.sessionId))
const durableRequest = 'stage-lifetime-receipt'
const original = await prepare(durableRequest)
const originalCreates = createCalls
await twoDaysLater(async () => {
  const delayedRetry = await prepare(durableRequest)
  assert.deepEqual(delayedRetry, original)
  // Older journals can retain the allocation ID after pruning the short-lived receipt.
  const oldJournal = await journal()
  const oldStage = oldJournal.records.find(item => item.sessionId === original.sessionId)
  assert.equal(oldStage.requestId, durableRequest)
  oldStage.receipts = []
  await fsp.writeFile(journalFile, JSON.stringify(oldJournal), 'utf8')
  mountHost()
  await waitForSweep()
  assert.deepEqual(await prepare(durableRequest), original)
  assert.equal(createCalls, originalCreates)
  const independent = await prepare('new-action-after-reload')
  assert.notEqual(independent.sessionId, original.sessionId)
  sessions.get(original.sessionId).blank = false
  sessionEventListener({ id: original.sessionId }, { type: 'turn/start' })
  const afterTurn = await prepare(durableRequest)
  assert.notEqual(afterTurn.sessionId, original.sessionId)
  assert.equal(workspaceRegistry.get(original.workspaceId), undefined)
})
const displaced = await prepare('replaced-staged-cwd')
await fsp.rename(displaced.path, path.join(workdir, 'displaced-staged-cwd'))
await fsp.mkdir(displaced.path)
assert.notEqual((await prepare('replaced-staged-cwd')).sessionId, displaced.sessionId)
step('stage-lifetime replay', 'the same intent survives 48 hours and reload; first turn and folder replacement retire it')
const previousRoot = await prepare('changed-root')
const replacementRoot = path.join(workdir, 'replacement-root')
const writtenRoot = await ok('/config', { patch: { workspaceRoot: replacementRoot } })
currentConfig = normalizeConfig(writtenRoot.config)
mountHost()
await waitForSweep()
assert.ok(fs.existsSync(previousRoot.path))
assert.equal(sessions.get(previousRoot.sessionId).cwd, previousRoot.path)
assert.equal(workspaceRegistry.get(previousRoot.workspaceId), undefined)
assert.ok(!(await ok('/status')).staged.some(s => s.sessionId === previousRoot.sessionId))
const newRootSession = await prepare('changed-root')
assert.notEqual(newRootSession.sessionId, previousRoot.sessionId)
assert.equal(path.dirname(newRootSession.path), replacementRoot)
step('invalidated receipts', 'archive, switch, first turn and root changes do not resurrect old staged sessions')

const sweepRoot = path.join(workdir, 'sweep-root')
currentConfig = normalizeConfig({ workspaceRoot: sweepRoot, autoReclaimHours: 24, reuseBlank: false, trashOnDelete: true })
mountHost()
await waitForSweep()
const expired = await prepare('sweep-expired-owned')
const active = await prepare('sweep-active-owned')
activityBySession.set(active.sessionId, [{ kind: 'schedule' }])
await twoDaysLater(async () => {
  mountHost()
  await waitForSweep()
})
assert.ok(archived.has(expired.sessionId))
assert.ok(!fs.existsSync(expired.path))
assert.ok(fs.existsSync(path.join(mockTrash, expired.sessionId)))
assert.ok(!archived.has(active.sessionId))
assert.ok(fs.existsSync(active.path))
assert.ok(workspaceRegistry.get(active.workspaceId))
assert.ok(!trashCalls.includes(active.path))
step('activation reclaim', 'expired owned blanks move to mock Trash while hidden activity retains the session and cwd')

assert.deepEqual(nativeCalls, [], 'host tests must only use the injected Trash adapter')

console.log(results.map(([name, detail]) => `${name}: ${detail}`).join('\n'))
console.log('OK')
