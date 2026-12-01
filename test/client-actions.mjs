import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

function nodes(tree, match, found = []) {
  if (tree == null || typeof tree !== 'object') return found
  if (Array.isArray(tree)) {
    for (const child of tree) nodes(child, match, found)
  } else {
    if (match(tree)) found.push(tree)
    nodes(tree.children, match, found)
  }
  return found
}

function find(tree, match, label) {
  const [result] = nodes(tree, match)
  assert.ok(result, `Missing ${label}`)
  return result
}

function keypress(key) {
  const event = Object.assign(new Event('keydown', { cancelable: true }), { key })
  document.dispatchEvent(event)
}

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

export async function checkClientActions({
  mountSlot, collectText, internal, statusFixture, inventoryFixture, sessionsFixture, workspacesFixture,
  directoryFlows, uiWorkspace, navigationCalls, opens, layout, sources, createdPaths, activationRequests,
  routeCalls, host, ok, turn, anchor, SESSION_A, SESSION_B, results, disposePlugin,
}) {
  const text = node => collectText(node).join(' ')
  const button = (tree, label) => find(tree, n => n.tag === 'button' && text(n) === label, `button ${label}`)
  const byLabel = (tree, label) => find(tree, n => n.props['aria-label'] === label, label)
  const dialog = tree => find(tree, n => n.props.role === 'dialog', 'confirmation dialog')
  const confirm = tree => find(dialog(tree), n => n.tag === 'button' && n.props['data-tone'] === 'danger', 'confirm')
  const calls = route => routeCalls.filter(c => c.route === route).map(c => c.body)
  function status(config = {}, patch = {}) {
    host.status = { ...statusFixture, ...patch, config: { ...statusFixture.config, ...config } }
    internal.store.set({ status: host.status, statusError: null, inventory: inventoryFixture, inventoryError: null, configError: null })
  }
  const settings = () => mountSlot('settings.section', { close() {} })
  const menu = (props = {}) => mountSlot('conversation.hero.workspace', {
    open: true, anchorRef: { current: anchor }, onPick() {}, onClose() {}, ...props,
  })
  const more = (view, id) => {
    const title = sessionsFixture.byId[id].displayTitle
    byLabel(view.draw(), `Actions for this conversation: ${title}`).props.onClick({ currentTarget: anchor })
  }

  // Start from the same keep-folder text the user confirms, mutate the Host config,
  // and make the Host discover running activity only after the first request.
  for (const scenario of [
    { bulk: false, trashOnDelete: false, trash: true },
    { bulk: true, trashOnDelete: false, trash: true },
    { bulk: false, trashOnDelete: true, trash: false },
    { bulk: true, trashOnDelete: true, trash: false },
  ]) {
    const { bulk, trashOnDelete, trash } = scenario
    status({ trashOnDelete }, { caps: { ...statusFixture.caps, trash } })
    const page = settings()
    const delayed = deferred()
    const refused = { ok: false, json: async () => ({ ok: false, code: 'SESSION_RUNNING', message: 'work is active' }) }
    host.respond = (route, body) => {
      if (route !== '/trash') return
      if (body.sessionId === SESSION_A && !body.stop) return delayed.promise
      return ok({ archived: true, kept: true, reason: 'requested' })
    }
    routeCalls.length = 0
    if (bulk) {
      byLabel(page.draw(), 'Select all').props.onChange()
      button(page.draw(), 'Archive and keep folders (2)').props.onClick()
    } else {
      more(page, SESSION_A)
      button(page.draw(), 'Archive and keep folder').props.onClick()
    }
    assert.match(text(dialog(page.draw())), /kept|keep/i)
    status({ trashOnDelete: true })
    confirm(page.draw()).props.onClick()
    const busy = page.draw()
    assert.equal(button(dialog(busy), 'Cancel').props.disabled, true)
    assert.equal(confirm(busy).props.disabled, true)
    const pendingCount = calls('/trash').length
    confirm(busy).props.onClick?.()
    assert.equal(calls('/trash').length, pendingCount, 'repeated confirmation is inert')
    keypress('Escape')
    const overlay = find(busy, n => n.props.className === 'dsa-overlay', 'confirmation backdrop')
    overlay.props.onPointerDown({ target: anchor, currentTarget: anchor })
    assert.ok(dialog(page.draw()), 'in-flight operation keeps its confirmation mounted')
    delayed.resolve(refused)
    await turn()
    const stop = confirm(page.draw())
    assert.match(text(stop), /stop.*archive/i)
    stop.props.onClick()
    await turn()
    const expectedIds = bulk ? [SESSION_A, SESSION_B] : [SESSION_A]
    const first = calls('/trash').filter(b => !b.stop)
    assert.deepEqual(first.map(b => b.sessionId).sort(), expectedIds.sort())
    assert.ok(first.every(b => b.keepFolder === true), 'initial request preserves confirmed keep-folder intent')
    assert.deepEqual(calls('/trash').filter(b => b.stop), [{ sessionId: SESSION_A, stop: true, keepFolder: true }])
    page.unmount()
    host.respond = null
  }
  results.push(['delete confirmations', 'single and bulk preserve keep-folder when cleanup is disabled or unavailable, including a config change and stop retry'])

  // Apply options to a writable draft first, then reload a read-only profile so
  // Enter and blur have a genuinely dirty value they might otherwise persist.
  status({ workspaceRoot: '/custom' })
  const readOnly = settings()
  const rootInput = () => byLabel(readOnly.draw(), 'Working path')
  const hoursInput = () => find(readOnly.draw(), n => n.tag === 'input' && n.props.type === 'number', 'reclaim hours')
  rootInput().props.onChange({ target: { value: '/changed' } })
  hoursInput().props.onChange({ target: { value: '72' } })
  status({ workspaceRoot: '/custom' }, { caps: { ...statusFixture.caps, configEditor: false } })
  routeCalls.length = 0
  const pathField = rootInput(), hours = hoursInput()
  assert.equal(pathField.props.disabled || pathField.props.readOnly, true)
  assert.equal(hours.props.disabled || hours.props.readOnly, true)
  for (const label of ['Save', 'Restore default']) {
    const control = button(readOnly.draw(), label)
    assert.equal(control.props.disabled, true)
    control.props.onClick?.()
  }
  const choose = nodes(readOnly.draw(), n => n.tag === 'button' && text(n) === 'Choose…')[0]
  if (choose) assert.equal(choose.props.disabled, true)
  pathField.props.onKeyDown?.({ key: 'Enter', preventDefault() {} })
  hours.props.onKeyDown?.({ key: 'Enter', preventDefault() {}, currentTarget: { blur: () => hours.props.onBlur?.() } })
  hours.props.onBlur?.()
  await delay(375)
  assert.deepEqual(calls('/config'), [], 'read-only settings cannot submit a write')
  assert.deepEqual(calls('/probe'), [], 'read-only path does not probe a draft')
  readOnly.unmount()
  results.push(['read-only settings', 'dirty path Enter, Save, reset and reclaim-hours blur cannot send writes'])

  // A manager which nobody is viewing must not scan the working directory.
  assert.equal(activationRequests.some(c => c.route === '/inventory'), false, 'closed manager scanned at activation')
  status()
  routeCalls.length = 0
  document.dispatchEvent(new Event('visibilitychange'))
  await turn()
  assert.deepEqual(calls('/inventory'), [], 'global visibility must not scan folders')
  status({ management: false })
  const disabledManager = settings()
  disabledManager.draw()
  await turn()
  assert.deepEqual(calls('/inventory'), [], 'disabled manager must not scan')
  disabledManager.unmount()
  status()
  const manager = settings()
  manager.draw()
  await turn()
  assert.ok(calls('/inventory').length > 0 && calls('/inventory').every(b => b.sizes === false), 'visible manager initially requests folder facts only')
  find(manager.draw(), n => n.tag === 'select', 'manager sort').props.onChange({ target: { value: 'size' } })
  manager.draw()
  await turn()
  assert.equal(calls('/inventory').at(-1)?.sizes, true, 'size sort requests folder measurements')
  manager.unmount()
  routeCalls.length = 0
  document.dispatchEvent(new Event('visibilitychange'))
  await turn()
  assert.deepEqual(calls('/inventory'), [], 'closing the manager releases its visibility refresh')
  results.push(['inventory visibility', 'activation, disabled and closed managers skip scanning; size sorting opts into measurements'])

  // The Host is the authority for spelling and normalization. Send the user's
  // literal path and verify that a matching Session is recoverable in the manager.
  for (const root of ["C:\\Work\\Scratch","\\\\server\\share\\Scratch"]) {
    const chosen = root + "\\New"
    const originalCwd = sessionsFixture.byId[SESSION_A].cwd
    const inventory = { ...inventoryFixture, root }
    status({ workspaceRoot: root }, { root })
    sessionsFixture.byId[SESSION_A].cwd = root.toLowerCase() + "\\" + SESSION_A
    internal.store.set({ inventory })
    host.respond = (route, body) => {
      if (route === '/inventory') return ok(inventory)
      if (route === '/config') {
        host.status = { ...host.status, root: chosen, config: { ...host.status.config, ...body.patch } }
        return ok({})
      }
      if (route === '/probe') return ok({ writable: true })
    }
    const page = settings()
    assert.ok(nodes(page.draw(), n => n.props.title === sessionsFixture.byId[SESSION_A].cwd).length, `matching row at ${root}`)
    routeCalls.length = 0
    byLabel(page.draw(), 'Working path').props.onChange({ target: { value: chosen } })
    byLabel(page.draw(), 'Working path').props.onKeyDown({ key: 'Enter', preventDefault() {} })
    assert.deepEqual(calls('/config'), [{ patch: { workspaceRoot: chosen } }], `path accepted at ${root}`)
    await delay(300)
    page.unmount()
    sessionsFixture.byId[SESSION_A].cwd = originalCwd
    host.respond = null
  }
  results.push(['Windows and UNC paths', 'both settings writes and legacy manager row comparison work'])

  status()
  workspacesFixture.archivedSessionIds.push(SESSION_A)
  const archivedPage = settings()
  button(archivedPage.draw(), 'Archived').props.onClick()
  more(archivedPage, SESSION_A)
  const archivedMenu = archivedPage.draw()
  const openArchived = nodes(archivedMenu, n => n.tag === 'button' && text(n) === 'Open conversation')[0]
  if (openArchived) assert.equal(openArchived.props.disabled, true)
  assert.equal(button(archivedMenu, 'Unarchive').props.disabled, false)
  archivedPage.unmount()
  workspacesFixture.archivedSessionIds.pop()
  await turn()
  results.push(['archived conversation', 'Open unavailable, Unarchive enabled'])

  const originalFlow = directoryFlows[0]
  directoryFlows.length = 0
  for (const view of [menu(), settings()]) {
    const tree = view.draw()
    assert.ok(!nodes(tree, n => n.tag === 'button' && /^(Add workspace|Choose…)/.test(text(n))).length, 'absent provider hides directory entry')
    view.unmount()
  }
  for (const kind of ['browse', 'native']) {
    let owner
    directoryFlows[0] = {
      component(props) { owner = props; return null },
      inject: () => ({ fixturePickerKind: kind }),
    }
    const picks = []
    const path = `/example/${kind}`
    const picker = menu({ onPick: id => picks.push(id) })
    button(picker.draw(), 'Add workspace…').props.onClick()
    picker.draw()
    assert.equal(owner?.fixturePickerKind, kind)
    assert.equal(owner.open, true)
    owner.onPicked(path)
    await turn()
    assert.deepEqual(picks, ['ws-new'])
    assert.equal(createdPaths.at(-1), path)
    picker.unmount()
    const page = settings()
    button(page.draw(), 'Choose…').props.onClick()
    page.draw()
    assert.equal(owner.open, true)
    owner.onPicked(path)
    await turn()
    assert.equal(byLabel(page.draw(), 'Working path').props.value, path)
    page.unmount()
  }
  directoryFlows[0] = originalFlow
  results.push(['directory picker', 'browse/native occupants receive callbacks in both surfaces; absent composition hides actions'])

  // Both paths look like scratch directories, but only one Workspace id is staged.
  const realLooking = { ...workspacesFixture.items[0], workspaceId: 'ws-personal', title: 'Café Engine', path: `/team/${SESSION_B}` }
  workspacesFixture.items.push(realLooking)
  const picked = []
  const searchable = menu({ onPick: id => picked.push(id) })
  assert.ok(nodes(searchable.draw(), n => n.props.title === realLooking.path).length)
  const search = find(searchable.draw(), n => n.tag === 'input' && n.props.type === 'search', 'workspace search')
  search.props.onChange({ target: { value: 'cafe TEAM' } })
  const matches = searchable.draw()
  assert.equal(nodes(matches, n => n.props.title === realLooking.path).length, 1)
  assert.equal(nodes(matches, n => n.props.title === workspacesFixture.items[0].path).length, 0)
  keypress('Enter')
  await turn()
  assert.deepEqual(picked, ['ws-personal'])
  searchable.unmount()
  uiWorkspace.startSession('ws-personal')
  assert.equal(navigationCalls.at(-1)?.[0], 'ws-personal', 'explicit non-staged workspace reaches DSH')
  workspacesFixture.items.pop()
  results.push(['workspace search and identity', 'name and path terms filter results; real session-shaped workspace remains selectable'])

  // With no enabled entries except a regular Workspace, End + Enter must never
  // schedule a scratch prepare while offline.
  directoryFlows.length = 0
  internal.store.set({ status: null, statusError: { message: 'offline' } })
  routeCalls.length = 0
  const offline = menu()
  offline.draw()
  keypress('End')
  offline.draw()
  keypress('Enter')
  await turn()
  assert.deepEqual(calls('/prepare'), [])
  offline.unmount()
  directoryFlows[0] = originalFlow
  results.push(['offline keyboard', 'End and Enter cannot start a scratch conversation'])

  // A lost response can hide a successful Host commit. Retry the same menu
  // invocation and verify its receipt through the actual wire envelope.
  status()
  routeCalls.length = 0
  opens.length = 0
  let closeCount = 0
  const lost = deferred()
  const prepared = { sessionId: SESSION_B, workspaceId: 'ws-scratch' }
  host.respond = route => route === '/prepare' ? (calls('/prepare').length === 1 ? lost.promise : ok(prepared)) : undefined
  const retryMenu = menu({ onClose: () => { closeCount++ } })
  const scratch = tree => find(tree, n => n.tag === 'button' && collectText(n).includes('No workspace') && !n.props.title, 'scratch entry')
  scratch(retryMenu.draw()).props.onClick()
  assert.equal(calls('/prepare').length, 1)
  assert.equal(closeCount, 0)
  assert.deepEqual(opens, [])
  lost.reject(new TypeError('lost prepare response'))
  await turn()
  button(retryMenu.draw(), 'Retry').props.onClick()
  await turn()
  const requests = calls('/prepare')
  assert.equal(requests.length, 2)
  assert.ok(requests[0].requestId)
  assert.equal(requests[1].requestId, requests[0].requestId)
  assert.deepEqual(opens, [SESSION_B])
  assert.equal(closeCount, 1)
  retryMenu.unmount()
  results.push(['lost prepare response', 'Retry reuses its first receipt and opens one conversation'])

  for (const lateResult of ['success', 'failure']) {
    status()
    const response = deferred()
    host.respond = route => route === '/prepare' ? response.promise : undefined
    routeCalls.length = 0
    opens.length = 0
    navigationCalls.length = 0
    uiWorkspace.startSession()
    assert.equal(calls('/prepare').length, 1)
    // The public layout navigation signal also covers actions outside the plugin.
    if (lateResult === 'success') layout.beginNavigation()
    else uiWorkspace.startSession('ws-real')
    if (lateResult === 'success') response.resolve(ok(prepared))
    else response.reject(new TypeError('delayed prepare failure'))
    await turn()
    assert.deepEqual(opens, [], 'late scratch cannot take focus')
    assert.deepEqual(navigationCalls.map(args => args[0]), lateResult === 'success' ? [] : ['ws-real'], 'superseded failure cannot start a fallback Session')
  }
  host.respond = null
  results.push(['superseded navigation', 'late success and failure preserve the newer DSH selection'])

  // Showing Settings can release mainView with no other conversation selected.
  // Only a subsequent switch to another conversation may settle a blank.
  status({ abandonOnSwitch: false })
  const current = sessionsFixture.byId[SESSION_B]
  const other = sessionsFixture.byId[SESSION_A]
  other.retainedBy = {}
  internal.RUNTIME.watchSession(SESSION_B)
  const retain = sources.get(SESSION_B)
  current.retainedBy = { mainView: 1 }; retain.publish()
  current.retainedBy = {}; retain.publish()
  routeCalls.length = 0
  await delay(510)
  assert.deepEqual(calls('/settle'), [], 'opening Settings does not settle a blank')
  assert.deepEqual(calls('/abandon'), [])
  current.retainedBy = { mainView: 1 }; retain.publish()
  other.retainedBy = { mainView: 1 }
  current.retainedBy = {}; retain.publish()
  await delay(510)
  assert.deepEqual(calls('/settle'), [{ sessionId: SESSION_B }])
  assert.deepEqual(calls('/abandon'), [])
  results.push(['switch-away retention', 'switching to another conversation settles a retained blank without abandoning it'])

  const personal = sessionsFixture.byId[SESSION_A]
  const savedCwd = personal.cwd
  for (const managedSessionIds of [[SESSION_B], undefined]) {
    status()
    if (!managedSessionIds) personal.cwd = sessionsFixture.byId[SESSION_B].cwd
    const facts = { ...inventoryFixture, managedSessionIds }
    internal.store.set({ inventory: facts })
    const page = settings()
    const visible = text(page.draw())
    assert.ok(!visible.includes(personal.displayTitle))
    assert.ok(visible.includes(sessionsFixture.byId[SESSION_B].displayTitle))
    page.unmount()
    await turn()
  }
  personal.cwd = savedCwd
  results.push(['manager ownership', 'Host membership controls rows; older Hosts require an exact cwd and Session id'])

  status()
  const staleFacts = deferred(), staleSizes = deferred()
  const facts = { ...inventoryFixture, sizes: false }
  const sizes = { ...inventoryFixture, sizes: true, folders: inventoryFixture.folders.map(f => ({ ...f, bytes: 300, complete: false })) }
  host.respond = (route, body) => {
    if (route !== '/inventory') return
    if (body.fresh) return ok(sizes)
    return body.sizes ? staleSizes.promise : staleFacts.promise
  }
  const sizing = settings()
  const sort = find(sizing.draw(), n => n.tag === 'select', 'manager sort')
  sort.props.onChange({ target: { value: 'size' } })
  button(sizing.draw(), 'Refresh').props.onClick()
  await turn()
  staleSizes.reject(new Error('stale size scan failed'))
  staleFacts.resolve(ok(facts))
  await turn()
  assert.equal(internal.store.get().inventory, sizes)
  assert.equal(internal.store.get().inventoryError, null)
  assert.ok(text(sizing.draw()).includes('≥'), 'partial size is reported as a lower bound')
  sizing.unmount()
  host.respond = null
  results.push(['inventory ordering', 'a fresh size scan survives a delayed facts response and older size error'])

  for (const reason of ['shared', 'unverified']) {
    status()
    routeCalls.length = 0
    host.respond = (route, body) => {
      if (route !== '/trash') return
      if (body.sessionId === SESSION_B) return { ok: false, json: async () => ({ ok: false, code: 'HOST_UNAVAILABLE' }) }
      return ok({ archived: true, kept: true, reason })
    }
    const page = settings()
    byLabel(page.draw(), 'Select all').props.onChange()
    const remove = find(page.draw(), n => n.tag === 'button' && text(n) === 'Move to Trash (2)', 'bulk delete')
    remove.props.onClick()
    status({ trashOnDelete: false })
    confirm(page.draw()).props.onClick()
    await turn()
    assert.equal(calls('/trash').length, 2)
    assert.ok(calls('/trash').every(b => b.keepFolder === false), 'Trash confirmation captures the opposite config transition')
    const feedback = internal.store.get().toast.message
    assert.match(feedback, reason === 'shared' ? /shared/i : /ownership.*verified/i)
    assert.match(feedback, /1 failed/i)
    assert.equal(byLabel(page.draw(), sessionsFixture.byId[SESSION_B].displayTitle).props.checked, true)
    assert.equal(byLabel(page.draw(), personal.displayTitle).props.checked, false)
    page.unmount()
  }
  host.respond = null
  results.push(['bulk outcome', 'shared and unverified folders are reported and only failed rows stay selected'])

  status()
  const staleDialog = settings()
  more(staleDialog, SESSION_A)
  const deleteAction = find(staleDialog.draw(), n => n.tag === 'button' && n.props['data-tone'] === 'danger' && n.props.role === 'menuitem', 'row delete')
  deleteAction.props.onClick()
  const previousConfirm = confirm(staleDialog.draw())
  const nextRoot = '/example/new-root'
  status({}, { root: nextRoot, staged: [] })
  routeCalls.length = 0
  previousConfirm.props.onClick()
  assert.deepEqual(calls('/trash'), [], 'root change invalidates a captured confirm callback')
  assert.equal(nodes(staleDialog.draw(), n => n.props.role === 'dialog').length, 0)
  staleDialog.unmount()
  await turn()

  // Arm the switch-away timer, then change the root before it fires.
  status()
  await internal.RUNTIME.refreshStatus(true)
  current.retainedBy = { mainView: 1 }; retain.publish()
  current.retainedBy = {}; retain.publish()
  host.status = { ...host.status, root: nextRoot, staged: [] }
  await internal.RUNTIME.refreshStatus(true)
  routeCalls.length = 0
  assert.equal(retain.listeners.size, 0)
  await delay(510)
  assert.deepEqual(calls('/abandon'), [])
  assert.deepEqual(calls('/settle'), [])
  results.push(['root change', 'stale confirmation and scheduled switch-away cannot operate on the new root'])

  status()
  await internal.RUNTIME.refreshStatus(true)
  const delayedStatus = deferred()
  const pendingSession = 'session-99999999-2222-3333-4444-555555555555'
  host.respond = route => {
    if (route === '/prepare') return ok({ sessionId: pendingSession, workspaceId: 'ws-pending' })
    if (route === '/status') return delayedStatus.promise
  }
  opens.length = 0
  uiWorkspace.startSession()
  await turn()
  assert.ok(sources.get('workspaces').listeners.size > 0, 'waiting for prepared workspace projection')
  current.retainedBy = { mainView: 1 }; retain.publish()
  current.retainedBy = {}; retain.publish()
  const pendingStatus = internal.RUNTIME.refreshStatus(true)
  disposePlugin()
  assert.equal(sources.get('workspaces').listeners.size, 0)
  const disposedSnapshot = internal.store.get()
  delayedStatus.resolve(ok({ ...statusFixture, root: '/late-status' }))
  await pendingStatus
  sources.get('workspaces').publish()
  assert.equal(internal.store.get(), disposedSnapshot, 'late status cannot publish into a disposed generation')
  routeCalls.length = 0
  await delay(510)
  assert.deepEqual(calls('/abandon'), [])
  assert.deepEqual(calls('/settle'), [])
  assert.deepEqual(opens, [])
  results.push(['plugin disposal', 'projection wait, pending status and switch-away timer are retired together'])
}
