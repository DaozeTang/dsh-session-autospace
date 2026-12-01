/**
 * Render smoke test for client.js.
 *
 * The browser artifact is a `__ModuleLoader__.load({factory})` module, so it
 * cannot be imported directly. This harness loads the real file, injects an
 * export of the internal components, stubs `react` / `react-dom` with a tiny
 * recursive renderer, and renders every registered surface against fixtures.
 * It catches undefined identifiers, bad element trees, and hook-shape mistakes
 * without a browser. It is not a substitute for looking at the real GUI.
 */

import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import fs from 'node:fs'
import { checkClientActions } from './client-actions.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')

const INJECT_MARKER = '    return {\n      inject: [\'slots\', \'locale\', \'sessions\'],'
if (!source.includes(INJECT_MARKER)) throw new Error('injection marker not found')
const instrumented = source.replace(
  INJECT_MARKER,
  `    globalThis.__DSA__ = { WorkspaceMenu, SettingsSection, SettingsPage, RowMenu, Dialog, store, RUNTIME, rowLabel, rowMatchesQuery, matchesFilter, isSessionRunningError, reconcileArchive }\n${INJECT_MARKER}`,
)

// --------------------------------------------------------------- React stub ---

// Persist hook state across interactions, and release listeners and timers on unmount.
function createHookRuntime() {
  const slots = []
  const cleanups = new Map()
  let index = 0
  let pending = []
  const sameDeps = (a, b) => a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
  const runtime = {
    dirty: false,
    reset() { index = 0; runtime.dirty = false; pending = [] },
    useState(initial) {
      const i = index++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], next => {
        const value = typeof next === 'function' ? next(slots[i]) : next
        if (!Object.is(slots[i], value)) runtime.dirty = true
        slots[i] = value
      }]
    },
    useEffect(effect, deps) {
      const i = index++
      if (sameDeps(slots[i], deps)) return
      slots[i] = deps
      pending.push(() => {
        cleanups.get(i)?.()
        cleanups.set(i, effect())
      })
    },
    useMemo(factory, deps) {
      const i = index++
      if (!sameDeps(slots[i]?.deps, deps)) slots[i] = { deps, value: factory() }
      return slots[i].value
    },
    useRef(initial) {
      const i = index++
      return slots[i] ??= { current: initial }
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      runtime.useEffect(() => subscribe(() => { runtime.dirty = true }), [subscribe])
      return getSnapshot()
    },
    runEffects() { for (const run of pending) run() },
    dispose() { for (const cleanup of cleanups.values()) cleanup?.(); cleanups.clear() },
  }
  return runtime
}

let activeRuntime = createHookRuntime()

function createElement(type, props, ...children) {
  const merged = { ...(props ?? {}) }
  if (children.length === 1) merged.children = children[0]
  else if (children.length > 1) merged.children = children
  return { type, props: merged, key: merged.key }
}

const React = {
  createElement,
  Fragment: Symbol('Fragment'),
  useState: initial => activeRuntime.useState(initial),
  useEffect: (effect, deps) => activeRuntime.useEffect(effect, deps),
  useLayoutEffect: (effect, deps) => activeRuntime.useEffect(effect, deps),
  useMemo: (factory, deps) => activeRuntime.useMemo(factory, deps),
  useCallback: (fn, deps) => activeRuntime.useMemo(() => fn, deps),
  useRef: initial => activeRuntime.useRef(initial),
  useSyncExternalStore: (subscribe, getSnapshot) => activeRuntime.useSyncExternalStore(subscribe, getSnapshot),
}

const ReactDOM = {
  createPortal: node => node,
}

const moduleTable = {
  react: React,
  'react-dom': ReactDOM,
  'react/jsx-runtime': { jsx: createElement, jsxs: createElement, Fragment: React.Fragment },
}

// Node's EventTarget removal needs the options form for a capturing listener.
class BrowserEventTarget extends EventTarget {
  removeEventListener(type, listener, options) {
    super.removeEventListener(type, listener, typeof options === 'boolean' ? { capture: options } : options)
  }
}

let factory = null
globalThis.window = Object.assign(new BrowserEventTarget(), {
  __ModuleLoader__: {
    load: ({ id, factory: loaded }) => {
      if (id !== 'dsh-session-autospace') throw new Error(`unexpected module id ${id}`)
      factory = loaded
    },
  },
  innerWidth: 1440,
  innerHeight: 900,
  location: { href: 'http://127.0.0.1:49817/' },
  setTimeout,
  clearTimeout,
})
globalThis.document = Object.assign(new BrowserEventTarget(), {
  body: { appendChild: () => {} },
  visibilityState: 'visible',
  createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {} }),
})
Object.defineProperty(globalThis, 'navigator', {
  value: { clipboard: { writeText: async () => {} }, language: 'en' },
  configurable: true,
})
globalThis.fetch = async () => { throw new Error('network disabled in the harness') }

// The module is one expression statement; evaluate it after the loader hook.
// eslint-disable-next-line no-new-func
new Function(instrumented)()
if (factory === null) throw new Error('factory was not registered')

const plugin = factory((name) => {
  if (moduleTable[name] === undefined) throw new Error(`unexpected require(${name})`)
  return moduleTable[name]
})

// ------------------------------------------------------------------ render ---

const rendered = { host: 0, components: new Map(), passes: 0 }

function mountNode(element) {
  const instances = new Map()
  function render(node, position, seen) {
    if (node == null || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map((child, i) => render(child, `${position}/${child?.key ?? i}`, seen))
    const props = node.props ?? {}
    if (node.type === React.Fragment) return render(props.children, `${position}/fragment`, seen)
    if (typeof node.type === 'function') {
      const name = node.type.name || 'anonymous'
      const key = `${position}/${name}`
      seen.add(key)
      const runtime = instances.get(key) ?? createHookRuntime()
      instances.set(key, runtime)
      rendered.components.set(name, (rendered.components.get(name) ?? 0) + 1)
      let tree
      for (let pass = 0; ; pass++) {
        if (pass === 15) throw new Error(`Render loop in ${name}`)
        rendered.passes++
        runtime.reset()
        const previous = activeRuntime
        activeRuntime = runtime
        try { tree = node.type(props) } finally { activeRuntime = previous }
        runtime.runEffects()
        if (!runtime.dirty) break
      }
      return render(tree, key, seen)
    }
    rendered.host++
    return { tag: node.type, props, children: render(props.children, `${position}/${node.type}`, seen) }
  }
  return {
    draw() {
      const seen = new Set()
      const tree = render(element, 'root', seen)
      for (const [key, instance] of instances) {
        if (seen.has(key)) continue
        instance.dispose()
        instances.delete(key)
      }
      return tree
    },
    unmount() { for (const instance of instances.values()) instance.dispose(); instances.clear() },
  }
}

function renderNode(element) {
  const mount = mountNode(element)
  try { return mount.draw() } finally { mount.unmount() }
}

/**
 * Collect every text node below a rendered tree.
 * @param tree - rendered node.
 * @param out - collector.
 * @returns the collector.
 */
function collectText(tree, out = []) {
  if (tree === null || tree === undefined) return out
  if (typeof tree === 'string') { out.push(tree); return out }
  if (Array.isArray(tree)) { for (const child of tree) collectText(child, out); return out }
  collectText(tree.children, out)
  return out
}

// ---------------------------------------------------------------- fixtures ---

const now = Date.now()
const SESSION_A = 'session-11111111-2222-3333-4444-555555555555'
const SESSION_B = 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const ROOT = '/Users/example/DSH'

const sessionsFixture = {
  ids: [SESSION_A, SESSION_B],
  byId: {
    [SESSION_A]: {
      id: SESSION_A,
      displayTitle: 'How the sandbox boundary works',
      cwd: `${ROOT}/${SESSION_A}`,
      blank: false,
      running: false,
      updatedAt: now - 90_000,
      retainedBy: { mainView: 1 },
      projectionValues: {},
    },
    [SESSION_B]: {
      id: SESSION_B,
      displayTitle: 'New Session',
      cwd: `${ROOT}/${SESSION_B}`,
      blank: true,
      running: false,
      updatedAt: now - 3_600_000,
      retainedBy: {},
      projectionValues: {},
    },
  },
  phase: 'ready',
  projectionsBySession: {},
}

const workspacesFixture = {
  items: [
    { workspaceId: 'ws-real', path: '/Users/example/projects/demo', title: 'demo', sessionIds: [], createdAt: '', updatedAt: '' },
    { workspaceId: 'ws-other', path: '/Users/example/projects/demo-2', title: 'demo', sessionIds: [], createdAt: '', updatedAt: '' },
    { workspaceId: 'ws-scratch', path: `${ROOT}/${SESSION_B}`, title: 'No workspace', sessionIds: [SESSION_B], createdAt: '', updatedAt: '' },
  ],
  archivedSessionIds: [],
  pinnedSessionIds: [],
  state: 'ready',
  phase: 'ready',
  error: null,
}

const statusFixture = {
  root: ROOT,
  home: '/Users/example',
  defaultRoot: ROOT,
  configured: false,
  rootError: null,
  projectRoot: null,
  config: {
    workspaceRoot: '',
    pickerEntry: true,
    rememberPick: true,
    management: true,
    trashOnDelete: true,
    reuseBlank: true,
    abandonOnSwitch: true,
    autoReclaimHours: 24,
  },
  caps: {
    webServer: true,
    connection: true,
    sessionController: true,
    workspaceRegistry: true,
    configEditor: true,
    events: true,
    trash: true,
    trashMethod: 'electron',
  },
  staged: [{ sessionId: SESSION_B, workspaceId: 'ws-scratch', path: `${ROOT}/${SESSION_B}`, createdAt: now }],
  pendingSettles: 0,
  lastSweep: { at: now - 5_000, settled: 1, abandoned: 0, kept: 0 },
  lastPick: 'scratch',
  version: '0.2.3-alpha.2',
}

const inventoryFixture = {
  root: ROOT,
  folders: [
    { id: SESSION_A, exists: true, bytes: 12_345, files: 4, mtimeMs: now },
    { id: SESSION_B, exists: true, bytes: 0, files: 0, mtimeMs: now },
  ],
  orphans: [],
}

// ------------------------------------------------------------------- apply ---

const registered = []
const navigationCalls = []
const archiveNavigationCalls = []
const opens = []
const createdPaths = []
const directoryFlows = [{ component: () => null, inject: () => ({}) }]
const disposers = []
const sources = new Map()
function observable(name, getSnapshot) {
  const listeners = new Set()
  const source = {
    getSnapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    publish() { for (const listener of [...listeners]) listener() },
    listeners,
  }
  sources.set(name, source)
  return source
}
const workspaceService = {
  list: observable('workspaces', () => workspacesFixture),
  create: async ({ path }) => { createdPaths.push(path); return { workspaceId: 'ws-new' } },
}
let navigationController
const layout = {
  beginNavigation() {
    navigationController?.abort()
    navigationController = new AbortController()
    return navigationController.signal
  },
}
// The installed service exposes methods on its prototype.
const uiWorkspace = Object.create({
  openSession: id => { layout.beginNavigation(); opens.push(id) },
  archiveSession: async (...args) => { archiveNavigationCalls.push(args) },
  startSession: (...args) => { layout.beginNavigation(); navigationCalls.push(args) },
})
const stubCtx = {
  locale: {
    getSnapshot: () => ({ active: 'en', revision: 0 }),
    subscribe: () => () => {},
    register: () => () => {},
  },
  sessions: {
    retainInfo: id => sources.get(id) ?? observable(id, () => ({ retainedBy: sessionsFixture.byId[id]?.retainedBy ?? {} })),
    list: observable('sessions', () => sessionsFixture),
  },
  slots: {
    entriesOfSlot: name => name === 'workspace.picker.directoryFlow' ? directoryFlows : [],
    subscribe: () => () => {},
    inject: (_key, callback) => {
      const disposer = callback()
      return () => { if (typeof disposer === 'function') disposer() }
    },
    register: (options, component) => {
      registered.push({ key: options.name, keyed: options.key, id: options.id, order: options.order, label: options.label, component })
      const entry = registered.at(-1)
      return () => { const index = registered.indexOf(entry); if (index >= 0) registered.splice(index, 1) }
    },
  },
  inject: (_deps, callback) => {
    const disposer = callback(stubCtx)
    return () => { if (typeof disposer === 'function') disposer() }
  },
  effect: callback => {
    const dispose = callback()
    if (typeof dispose === 'function') disposers.push(dispose)
    return dispose
  },
  uiWorkspace,
  get: (name) => {
    if (name === 'workspaces') return workspaceService
    if (name === 'layout') return layout
    if (name === 'uiWorkspace') return uiWorkspace
    return undefined
  },
}

const turn = () => new Promise(resolve => setImmediate(resolve))
const routeCalls = []
const host = { status: statusFixture, respond: null }
const ok = value => ({ ok: true, json: async () => ({ ok: true, value }) })
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body)
  const route = url.slice('/api/session-autospace'.length)
  routeCalls.push({ route, body })
  const override = host.respond?.(route, body)
  if (override !== undefined) return override
  if (route === '/status') return ok(host.status)
  if (route === '/inventory') return ok(inventoryFixture)
  if (route === '/memory' || route === '/settle' || route === '/abandon') return ok({})
  throw new Error(`Unexpected test request ${route}`)
}
plugin.apply(stubCtx)
await turn()
const activationRequests = routeCalls.splice(0)
const internal = globalThis.__DSA__
if (internal === undefined) throw new Error('internal export was not installed')

internal.store.set({ status: statusFixture, inventory: inventoryFixture, inventoryAt: now })

const results = []

// --------------------------------------------- New Session default (memory) ---
const realFetch = globalThis.fetch
globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, value: { kind: 'workspace' } }) })
const scratchStarts = []
const realStartScratch = internal.RUNTIME.startScratch
internal.RUNTIME.startScratch = async () => { scratchStarts.push(1) }
const originalStatus = internal.store.get().status
// The fixture's main view is an ungrouped (settled scratch) conversation, so
// "no workspace" is current and the remembered scratch choice applies.
uiWorkspace.startSession()
if (scratchStarts.length !== 1 || navigationCalls.length !== 0) {
  throw new Error(`remembered scratch was not used: scratch=${scratchStarts.length} original=${navigationCalls.length}`)
}
await new Promise(resolve => setTimeout(resolve, 0))
uiWorkspace.startSession('ws-real')
if (navigationCalls.length !== 1 || navigationCalls[0][0] !== 'ws-real') {
  throw new Error('an explicit workspace choice must stay with DSH')
}
if (internal.store.get().status.lastPick !== 'workspace') throw new Error('picking a workspace did not clear the memory')
// The temporary group's own New Session button must not put a second
// conversation into the scratch folder.
uiWorkspace.startSession('ws-scratch')
if (scratchStarts.length !== 2 || navigationCalls.length !== 1) {
  throw new Error('an explicit scratch workspace must start a fresh scratch conversation')
}
await new Promise(resolve => setTimeout(resolve, 0))
uiWorkspace.startSession()
if (navigationCalls.length !== 2) throw new Error('a workspace memory must leave New Session to DSH')
internal.store.set({ status: { ...originalStatus, lastPick: 'scratch', config: { ...statusFixture.config, rememberPick: false } } })
uiWorkspace.startSession()
if (navigationCalls.length !== 3) throw new Error('the switch did not restore DSH behavior')
// A scratch workspace as the current one must never host a second conversation.
sessionsFixture.byId[SESSION_A].retainedBy = { mainView: 1 }
workspacesFixture.items.find(item => item.workspaceId === 'ws-scratch').sessionIds.push(SESSION_A)
internal.store.set({ status: { ...originalStatus, lastPick: 'workspace', config: { ...statusFixture.config } } })
await new Promise(resolve => setTimeout(resolve, 0))
uiWorkspace.startSession()
if (scratchStarts.length !== 3) throw new Error('New Session from a scratch workspace must start a scratch conversation')
workspacesFixture.items.find(item => item.workspaceId === 'ws-scratch').sessionIds.pop()
internal.store.set({ status: originalStatus })
internal.RUNTIME.startScratch = realStartScratch
globalThis.fetch = realFetch
results.push(['New Session default', 'scratch remembered, explicit pick clears it, switch restores DSH'])

const slotsByName = new Map(registered.map(entry => [entry.key, entry]))
for (const name of ['conversation.hero.workspace', 'settings.section']) {
  if (!slotsByName.has(name)) throw new Error(`missing slot registration: ${name}`)
}
const sectionEntry = slotsByName.get('settings.section')
if (sectionEntry.id !== 'session-autospace') throw new Error(`unexpected settings section id: ${sectionEntry.id}`)
if (typeof sectionEntry.label !== 'function') throw new Error('the settings section label must follow the locale')
if (sectionEntry.label() !== 'Autospace') throw new Error(`unexpected section label: ${sectionEntry.label()}`)
if (registered.some(entry => entry.key === 'sidebar.session.row.trailing')) {
  throw new Error('the plugin must not register the row-trailing seat')
}

/**
 * Render one stored slot entry with the harness's standard hooks.
 * @param slotName - slot key.
 * @param props - owner props.
 * @returns the rendered tree.
 */
function slotElement(slotName, props) {
  const entry = slotsByName.get(slotName)
  return createElement(entry.component, {
    useSessions: selector => selector(sessionsFixture),
    useWorkspaces: selector => selector(workspacesFixture),
    ...props,
  })
}

function renderSlotEntry(slotName, props) {
  return renderNode(slotElement(slotName, props))
}

/**
 * Collect every rendered button with a role, in document order.
 * @param tree - rendered tree.
 * @param role - aria role to keep.
 * @returns the matching nodes.
 */
function collectButtons(tree, role, out = []) {
  if (tree === null || tree === undefined || typeof tree === 'string') return out
  if (Array.isArray(tree)) { for (const child of tree) collectButtons(child, role, out); return out }
  if (tree.tag === 'button' && (role === undefined || tree.props?.role === role)) out.push(tree)
  const children = tree.children === undefined ? [] : (Array.isArray(tree.children) ? tree.children : [tree.children])
  for (const child of children) collectButtons(child, role, out)
  return out
}

const anchor = {
  getBoundingClientRect: () => ({ top: 200, bottom: 232, left: 600, right: 780, width: 180, height: 32 }),
  contains: () => false,
  focus: () => {},
}

const menuClosed = renderSlotEntry('conversation.hero.workspace', {
  open: false,
  anchorRef: { current: null },
  selectedId: undefined,
  onPick: () => {},
  onClose: () => {},
})
results.push(['menu (closed)', menuClosed === null ? 'nothing rendered' : 'unexpected render'])

const menuOpen = renderSlotEntry('conversation.hero.workspace', {
  open: true,
  anchorRef: { current: anchor },
  selectedId: undefined,
  onPick: () => {},
  onClose: () => {},
})
const menuText = collectText(menuOpen).join(' | ')
if (!menuText.includes('No workspace')) throw new Error(`menu is missing the scratch row: ${menuText}`)
if (!menuText.includes('Add workspace')) throw new Error(`menu is missing the add row: ${menuText}`)
assert.ok(!collectButtons(menuOpen).some(button => button.props.title === `${ROOT}/${SESSION_B}`), 'the staged workspace leaked into the list')
const workspaceRows = collectText(menuOpen).filter(text => text === 'demo').length
if (workspaceRows !== 2) throw new Error(`expected two workspace rows, saw ${workspaceRows}`)
results.push(['menu (open)', '2 workspaces + add + scratch'])

const section = renderSlotEntry('settings.section', { close: () => {} })
const sectionText = collectText(section).join(' | ')
for (const expected of ['Session Autospace', 'Working path', 'Features', 'Remember the last choice', 'Scratch conversations', 'How the sandbox boundary works', 'Recently updated', 'Select all']) {
  if (!sectionText.includes(expected)) throw new Error(`settings section is missing "${expected}": ${sectionText.slice(0, 600)}`)
}
if (sectionText.includes('Folder mark on conversation rows')) throw new Error('the removed row badge switch still renders')
results.push(['settings section', 'heading + path + features + manager rows'])

// A row whose session has no title must still render and search, not crash
// the whole section (the old page read row.title.toLowerCase() directly).
const untitledRow = { id: 'session-99999999-2222-3333-4444-555555555555', title: undefined, displayTitle: undefined, blank: true, cwd: `${ROOT}/session-99999999-2222-3333-4444-555555555555` }
if (internal.rowLabel(untitledRow, key => ({ 'row.new': 'New Session', 'row.untitled': 'Untitled conversation' })[key] ?? key) !== 'New Session') {
  throw new Error('a blank row without a title must fall back to New Session')
}
if (!internal.rowMatchesQuery(untitledRow, 'new session', key => ({ 'row.new': 'New Session', 'row.untitled': 'Untitled conversation' })[key] ?? key)) {
  throw new Error('search must match the fallback label of an untitled row')
}
const plainRow = { ...untitledRow, blank: false }
if (internal.rowLabel(plainRow, key => ({ 'row.untitled': 'Untitled conversation' })[key] ?? key) !== 'Untitled conversation') {
  throw new Error('an untitled settled row must fall back to Untitled conversation')
}
results.push(['untitled row', 'label + search fall back safely'])

// Deletion archives, so the default view must stop showing the deleted row
// while the explicit recovery filters still include it.
const filterRow = { archived: true, running: false, blank: false, exists: false }
if (internal.matchesFilter(filterRow, 'unarchived')) throw new Error('an archived row leaked into the default view')
if (!internal.matchesFilter(filterRow, 'archived')) throw new Error('the Archived filter lost an archived row')
if (!internal.matchesFilter(filterRow, 'missing')) throw new Error('the Folder missing filter lost an archived missing row')
if (internal.matchesFilter({ ...filterRow, running: true }, 'running')) throw new Error('an archived running row leaked into Running')
workspacesFixture.archivedSessionIds.push(SESSION_A)
const sectionArchived = renderSlotEntry('settings.section', { close: () => {} })
const archivedDefaultText = collectText(sectionArchived).join(' | ')
if (archivedDefaultText.includes('How the sandbox boundary works')) throw new Error('the default manager still shows a deleted/archived row')
if (!archivedDefaultText.includes('New Session')) throw new Error('the default manager hid an unarchived row')
workspacesFixture.archivedSessionIds.pop()
results.push(['manager default filter', 'archived rows hidden; Archived and Folder missing remain recovery views'])

if (!internal.isSessionRunningError({ code: 'SESSION_RUNNING' })) throw new Error('activity refusal was not recognized')
if (internal.isSessionRunningError({ code: 'INTERNAL' })) throw new Error('an unrelated failure was treated as running activity')

// The custom Host route owns folder cleanup; the idempotent native archive echo
// owns releasing the current main view. Both delete and archive must use it.
const requestLog = []
globalThis.fetch = async (url, init) => {
  requestLog.push({ url, body: JSON.parse(init.body) })
  return { ok: true, json: async () => ({ ok: true, value: { ok: true, archived: true } }) }
}
await internal.RUNTIME.op(SESSION_A, 'archive', undefined, { stop: true })
await internal.RUNTIME.trash(SESSION_B, { stop: false })
const archiveEchoes = archiveNavigationCalls.filter(([id]) => id === SESSION_A || id === SESSION_B)
if (archiveEchoes.length !== 2) throw new Error(`archive navigation was not reconciled: ${archiveEchoes.length}`)
if (archiveEchoes[0][1]?.stopActivity !== true || archiveEchoes[1][1]?.stopActivity === true) {
  throw new Error('archive navigation lost the confirmed-stop distinction')
}
if (requestLog[0]?.url !== '/api/session-autospace/session-op' || requestLog[0]?.body?.stop !== true) {
  throw new Error('archive request payload changed unexpectedly')
}
if (requestLog[1]?.url !== '/api/session-autospace/trash' || 'stop' in (requestLog[1]?.body ?? {})) {
  throw new Error('quiet delete must not send stop=true')
}
globalThis.fetch = realFetch
results.push(['archive navigation', 'current Session released; quiet delete does not claim stop confirmation'])

const rowMenuKeep = renderNode(createElement(internal.RowMenu, {
  anchor,
  row: { id: SESSION_A, title: 'Keep folder', pinned: false, archived: false, exists: true, folder: { bytes: 0 }, cwd: `${ROOT}/${SESSION_A}` },
  t: key => key,
  trashAvailable: true,
  trashOnDelete: false,
  onClose: () => {},
  onSelect: () => {},
}))
if (!collectText(rowMenuKeep).includes('action.trashKeep')) throw new Error('trash-off mode still promises Move to Trash')
results.push(['trash-off copy', 'menu explains that delete archives and keeps the folder'])

internal.store.set({
  status: { ...statusFixture, caps: { ...statusFixture.caps, trash: false }, config: { ...statusFixture.config, trashOnDelete: true } },
  inventory: inventoryFixture,
})
const sectionNoTrash = renderSlotEntry('settings.section', { close: () => {} })
const cleanupSwitch = collectButtons(sectionNoTrash, 'switch')
  .find(node => node.props?.['aria-label'] === 'Move folders to the Trash')
if (cleanupSwitch?.props?.disabled === true) throw new Error('Trash unavailability prevents switching to archive-only mode')
internal.store.set({ status: statusFixture, inventory: inventoryFixture })
results.push(['Trash unavailable', 'cleanup can still be turned off for archive-only deletion'])

const missingRowMenu = renderNode(createElement(internal.RowMenu, {
  anchor,
  row: { id: SESSION_A, title: 'Missing folder', pinned: false, archived: false, exists: false, folder: undefined, cwd: `${ROOT}/${SESSION_A}` },
  t: key => key,
  trashAvailable: true,
  trashOnDelete: true,
  onClose: () => {},
  onSelect: () => {},
}))
const missingTrashItem = collectButtons(missingRowMenu, 'menuitem')
  .find(node => collectText(node).includes('action.trash'))
if (missingTrashItem?.props?.disabled === true) throw new Error('a missing folder still blocks the useful archive operation')
results.push(['missing-folder delete', 'archive remains available when the folder is already gone'])

internal.store.set({
  status: { ...statusFixture, config: { ...statusFixture.config, management: false } },
})
const sectionNoManager = renderSlotEntry('settings.section', { close: () => {} })
const noManagerText = collectText(sectionNoManager).join(' | ')
if (noManagerText.includes('Scratch conversations')) throw new Error('the management switch did not hide the manager')
results.push(['settings section (management off)', 'manager hidden'])

// Without the workspace registry the manager's actions could never succeed.
internal.store.set({
  status: { ...statusFixture, caps: { ...statusFixture.caps, workspaceRegistry: false } },
})
const sectionNoRegistry = renderSlotEntry('settings.section', { close: () => {} })
const noRegistryText = collectText(sectionNoRegistry).join(' | ')
if (noRegistryText.includes('Scratch conversations')) throw new Error('the manager must not render without a workspace registry')
results.push(['settings section (no registry)', 'manager hidden instead of dead buttons'])

// A conversation under another working path is not a scratch row here.
internal.store.set({ status: statusFixture, inventory: inventoryFixture })
const realRow = sessionsFixture.byId[SESSION_A]
realRow.cwd = '/Users/example/other-root/' + SESSION_A
const sectionOtherRoot = renderSlotEntry('settings.section', { close: () => {} })
const otherRootText = collectText(sectionOtherRoot).join(' | ')
if (otherRootText.includes('How the sandbox boundary works')) throw new Error('a conversation from another working path leaked into the manager')
realRow.cwd = `${ROOT}/${SESSION_A}`
results.push(['settings section (other root)', 'old-root conversations are not listed'])

internal.store.set({ status: null, statusError: { message: 'offline' } })
const pageOffline = renderSlotEntry('settings.section', { close: () => {} })
const offlineText = collectText(pageOffline).join(' | ')
if (!offlineText.includes('Retry')) throw new Error(`offline page has no retry: ${offlineText}`)
results.push(['settings section (host offline)', 'retry shown'])

// A missing folder must surface the "Folder missing" filter entry and badge.
internal.store.set({
  status: statusFixture,
  inventory: { root: ROOT, folders: [{ id: SESSION_B, exists: true, bytes: 0, files: 0, mtimeMs: now }], orphans: [] },
})
const sectionMissing = renderSlotEntry('settings.section', { close: () => {} })
const missingText = collectText(sectionMissing).join(' | ')
if (!missingText.includes('Folder missing')) throw new Error('missing-folder state did not render')
results.push(['settings section (folder missing)', 'missing badge shown'])

const rowMenu = renderNode(createElement(internal.RowMenu, {
  anchor,
  row: { id: SESSION_A, title: 'How the sandbox boundary works', pinned: false, archived: false, exists: true, folder: { bytes: 12 }, cwd: `${ROOT}/${SESSION_A}` },
  t: key => key,
  onClose: () => {},
  onSelect: () => {},
}))
const rowMenuText = collectText(rowMenu).join(' | ')
for (const expected of ['action.open', 'action.rename', 'action.pin', 'action.archive', 'action.reveal', 'action.copyPath', 'action.trash']) {
  if (!rowMenuText.includes(expected)) throw new Error(`row menu is missing ${expected}`)
}
results.push(['row menu', 'seven actions'])

const dialog = renderNode(createElement(internal.Dialog, {
  title: 'Move to Trash?',
  body: 'The conversation is archived.',
  confirmLabel: 'Move to Trash',
  tone: 'danger',
  busy: false,
  onCancel: () => {},
  onConfirm: () => {},
}, createElement('input', { key: 'i', className: 'dsa-input' })))
const dialogText = collectText(dialog).join(' | ')
if (!dialogText.includes('Move to Trash?')) throw new Error('dialog did not render its title')
results.push(['dialog', 'title + body + confirm'])

// The scratch entry is disabled while the Host channel is down, and the menu
// says so instead of failing after the click.
internal.store.set({ status: null, statusError: { message: 'offline' } })
const menuDown = renderSlotEntry('conversation.hero.workspace', {
  open: true,
  anchorRef: { current: anchor },
  selectedId: undefined,
  onPick: () => {},
  onClose: () => {},
})
const downText = collectText(menuDown).join(' | ')
if (!downText.includes('host channel is unavailable')) throw new Error(`menu did not report the dead host: ${downText}`)
const scratchButton = collectButtons(menuDown, 'menuitem')
  .find(node => collectText(node).includes('No workspace') && node.props.title?.includes('host channel'))
if (scratchButton === undefined || scratchButton.props?.disabled !== true) throw new Error('the scratch row is not disabled while the host is down')
results.push(['menu (host down)', 'scratch row disabled with an explicit reason'])

// A live Host shows where the new folder will live.
internal.store.set({ status: statusFixture, statusError: null, inventory: inventoryFixture, inventoryAt: now })
const menuLive = renderSlotEntry('conversation.hero.workspace', {
  open: true,
  anchorRef: { current: anchor },
  selectedId: undefined,
  onPick: () => {},
  onClose: () => {},
})
const liveText = collectText(menuLive).join(' | ')
if (!liveText.includes('~/DSH')) throw new Error(`menu did not show the working path: ${liveText}`)
results.push(['menu (live host)', 'working path shown on the scratch row'])

// A failed config write is reported, and a read-only profile disables the switches.
internal.store.set({
  status: { ...statusFixture, caps: { ...statusFixture.caps, configEditor: false } },
  configError: { message: 'entry is overridden' },
})
const pageReadOnly = renderSlotEntry('settings.section', { close: () => {} })
const readOnlyText = collectText(pageReadOnly).join(' | ')
if (!readOnlyText.includes('read-only')) throw new Error('read-only profile is not explained')
if (!readOnlyText.includes('entry is overridden')) throw new Error('the failed write is not reported')
const switches = []
const walk = (node) => {
  if (node === null || node === undefined || typeof node === 'string') return
  if (Array.isArray(node)) { node.forEach(walk); return }
  if (node.tag === 'button' && node.props?.role === 'switch') switches.push(node)
  const children = node.children === undefined ? [] : (Array.isArray(node.children) ? node.children : [node.children])
  children.forEach(walk)
}
walk(pageReadOnly)
if (switches.length !== 6) throw new Error(`expected 6 switches, saw ${switches.length}`)
if (switches.some(node => node.props.disabled !== true)) throw new Error('a switch stayed enabled on a read-only profile')
results.push(['settings section (read-only)', '6 switches disabled, write error shown'])

// A Host that predates the field hides the row rather than offering a switch
// whose write would be rejected.
internal.store.set({
  status: { ...statusFixture, config: { ...statusFixture.config, rememberPick: undefined } },
  configError: null,
})
const pageOldHost = renderSlotEntry('settings.section', { close: () => {} })
const oldHostSwitches = collectButtons(pageOldHost, 'switch')
if (oldHostSwitches.length !== 5) throw new Error(`an old Host must hide the new switch, saw ${oldHostSwitches.length}`)
results.push(['settings section (old Host)', 'new switch hidden, no failing write offered'])

// A long session list must scroll inside the card instead of stretching it.
// The stub renderer has no layout engine, so assert the shipped CSS contract.
const listRule = source.match(/\.dsa-list \{[^}]*\}/)?.[0] ?? ''
if (!listRule.includes('max-height') || !listRule.includes('overflow-y: auto')) {
  throw new Error(`the manager list is not a bounded scroll area: ${listRule}`)
}
const toolsRule = source.match(/\.dsa-list-tools \{[^}]*\}/)?.[0] ?? ''
if (!toolsRule.includes('position: sticky')) throw new Error('the select-all row does not stay visible while scrolling')
results.push(['manager list', 'height-capped scroll area with a sticky select-all row'])

await turn()
await checkClientActions({
  mountSlot: (name, props) => mountNode(slotElement(name, props)),
  collectText, internal, statusFixture, inventoryFixture, sessionsFixture, workspacesFixture,
  directoryFlows, uiWorkspace, navigationCalls, opens, layout, sources, createdPaths, activationRequests,
  routeCalls, host, ok, turn, anchor, SESSION_A, SESSION_B, results,
  disposePlugin() { for (const dispose of disposers.splice(0).reverse()) dispose() },
})
assert.equal(registered.length, 0, 'plugin disposal releases its slots')
for (const [target, events] of [[window, ['focus', 'scroll', 'resize']], [document, ['keydown', 'pointerdown', 'visibilitychange']]]) {
  for (const event of events) assert.equal(getEventListeners(target, event).length, 0, `disposal releases ${event}`)
}
for (const [name, source] of sources) assert.equal(source.listeners.size, 0, `disposal releases ${name} observers`)
assert.equal(Object.hasOwn(uiWorkspace, 'startSession'), false, 'disposal restores the inherited navigation method')

console.log(results.map(([name, detail]) => `${name}: ${detail}`).join('\n'))
console.log(`host elements rendered: ${rendered.host}`)
console.log(`components rendered: ${[...rendered.components.keys()].join(', ')}`)
console.log('OK')
