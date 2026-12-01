/**
 * Session Autospace — browser half.
 * The new-conversation workspace menu offers scratch sessions alongside normal
 * workspaces. Settings → Autospace manages the working path and sessions.
 *
 * The client watches staged sessions for a first turn or a switch away. The
 * Host checks their current state before releasing the temporary workspace or
 * archiving an idle blank session.
 *
 * @module dsh-session-autospace/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-session-autospace',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement
    const {
      useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore,
    } = React

    const ROUTE_PREFIX = '/api/session-autospace'
    const SESSION_ID_PATTERN = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    const LOCALE_NS = 'sessionAutospace'
    const MAX_BULK = 100

    const EN = {
      'menu.section': 'Workspaces',
      'menu.search': 'Search workspaces',
      'menu.noResults': 'No matching workspaces',
      'menu.add': 'Add workspace…',
      'menu.scratch': 'No workspace',
      'menu.loading': 'Loading workspaces…',
      'menu.empty': 'No workspaces yet',
      'menu.retry': 'Retry',
      'menu.preparing': 'Creating folder…',
      'menu.failed': 'Could not start the conversation',
      'menu.hostUnavailable': 'Plugin host channel unavailable',
      'menu.reveal': "Show in file manager",
      'section.nav': 'Autospace',
      'section.title': 'Session Autospace',
      'section.intro': 'Working path, feature switches, and the scratch conversations this plugin created.',
      'path.title': 'Working path',
      'path.desc': 'Each scratch conversation starts in its own folder under this path. DSH controls its sandbox permissions.',
      'path.effective': 'In use',
      'path.default': 'Default',
      'path.placeholder': '~/DSH',
      'path.choose': 'Choose…',
      'path.save': 'Save',
      'path.reset': 'Restore default',
      'path.reveal': "Show in file manager",
      'path.saving': 'Saving…',
      'path.saved': 'Saved',
      'path.invalid': 'Enter an absolute path.',
      'path.inherit': 'This folder sits inside a project. Its AGENTS.md applies to every conversation created here.',
      'path.createFailed': 'Could not use this path',
      'features.title': 'Features',
      'features.note': 'Each switch takes effect immediately.',
      'toggle.pickerEntry': 'Workspace menu entry',
      'toggle.pickerEntry.desc': 'Adds "No workspace" to the workspace menu. Turned off, the DSH menu comes back unchanged.',
      'toggle.rememberPick': 'Remember the last choice',
      'toggle.rememberPick.desc': 'After you pick "No workspace", New Session keeps opening scratch conversations until you pick a real workspace. A conversation that already belongs to a real workspace still keeps New Session there.',
      'toggle.management': 'Conversation manager',
      'toggle.management.desc': 'Shows the scratch-conversation manager on this page.',
      'toggle.trashOnDelete': 'Move folders to the Trash',
      'toggle.trashOnDelete.desc': "On deletion, Autospace can move the conversation’s folder and its contents to the system Trash. Automatic cleanup moves only empty folders. Shared folders and folders with unverified ownership stay in place.",
      'toggle.reuseBlank': 'Reuse an untouched conversation',
      'toggle.reuseBlank.desc': 'Picking "No workspace" again reopens the blank scratch conversation instead of creating another folder.',
      'toggle.abandonOnSwitch': 'Discard on switching away',
      'toggle.abandonOnSwitch.desc': "When you leave an untouched scratch conversation, Autospace checks that its work has stopped before archiving it. With this switch off, the conversation stays available in Ungrouped.",
      'toggle.autoReclaim': 'Reclaim untouched conversations',
      'toggle.autoReclaim.desc': "At startup, archive eligible idle, untouched conversations after this many hours. Set to 0 to turn off automatic reclaim.",
      'toggle.hours': 'hours',
      'manage.title': 'Scratch conversations',
      'manage.rootChanged': 'The working path changed. Refresh to load its conversations.',
      'manage.refresh': 'Refresh',
      'manage.search': 'Search title, session ID, or path',
      'manage.empty': 'No scratch conversations yet. Choose "No workspace" on the new-conversation screen to create one.',
      'manage.emptyFilter': 'Nothing matches this filter.',
      'manage.count': '{total} total{size}{blank}{missing}',
      'manage.sizeIdle': 'Sizes not measured',
      'manage.sizeBusy': 'Measuring folder sizes…',
      'manage.sizeUnknown': 'Size unavailable',
      'manage.sizePartial': 'At least {size} (incomplete scan)',
      'manage.countBlank': ' · {n} new',
      'manage.countMissing': ' · missing: {n}',
      'filter.all': 'All',
      'filter.active': 'Active',
      'filter.unarchived': 'Unarchived',
      'filter.running': 'Running',
      'filter.blank': 'New',
      'filter.archived': 'Archived',
      'filter.missing': 'Folder missing',
      'filter.label': 'Filter conversations',
      'sort.updated': 'Recently updated',
      'sort.title': 'Title',
      'sort.size': 'Size',
      'sort.label': 'Sort by',
      'group.today': 'Today',
      'group.yesterday': 'Yesterday',
      'group.week': 'This week',
      'group.earlier': 'Earlier',
      'row.new': 'New Session',
      'row.path': 'Path',
      'badge.running': 'Active',
      'badge.blank': 'New',
      'badge.archived': 'Archived',
      'badge.missing': 'Folder missing',
      'action.open': 'Open conversation',
      'action.openArchived': 'Unarchive the conversation to open it.',
      'action.rename': 'Rename',
      'action.pin': 'Pin',
      'action.unpin': 'Unpin',
      'action.pinArchived': 'Unarchive the conversation before pinning it.',
      'action.archive': 'Archive',
      'action.unarchive': 'Unarchive',
      'action.reveal': "Show in file manager",
      'action.copyPath': 'Copy path',
      'action.trash': 'Move to Trash',
      'action.trashRunning': 'Stop and move to Trash',
      'action.trashKeep': 'Archive and keep folder',
      'action.trashKeepRunning': 'Stop and archive (keep folder)',
      'action.more': 'Actions for this conversation',
      'trash.unavailable': 'The system Trash is unavailable on this machine.',
      'bulk.selected': '{n} selected',
      'bulk.selectAll': 'Select all',
      'bulk.archive': 'Archive',
      'bulk.unarchive': 'Unarchive',
      'bulk.trash': 'Move to Trash',
      'bulk.trashKeep': 'Archive and keep folders',
      'bulk.clear': 'Clear selection',
      'bulk.limit': 'Bulk actions handle up to {n} conversations at a time.',
      'bulk.limitShort': 'limit {n}',
      'bulk.partial': '{failed} of {total} could not be updated.',
      'bulk.keptFolders': '{n} folders stayed: the system Trash is unavailable.',
      'bulk.countDone': '{n} trashed',
      'bulk.countKept': '{n} folders kept',
      'bulk.countShared': '{n} shared folders kept',
      'bulk.countUnverified': '{n} folders kept because ownership could not be verified',
      'bulk.countPending': '{n} waiting for work to stop',
      'bulk.countFailed': '{n} failed',
      'confirm.trash.title': 'Move to Trash?',
      'confirm.trash.body': "Archive this conversation and move its folder, including its contents, to the system Trash if Autospace verifies exclusive use. The conversation can be restored from the archive.",
      'confirm.trash.confirm': 'Move to Trash',
      'confirm.trash.named': "Archive “{name}” and move its folder, including its contents, to the system Trash if Autospace verifies exclusive use. The conversation can be restored from the archive.",
      'confirm.trashRunning.title': 'Stop and move to Trash?',
      'confirm.trashRunning.body': "Stop the remaining work and archive this conversation. Its folder and contents can move to the system Trash once Autospace verifies that work has stopped and the folder is exclusively used.",
      'confirm.trashRunning.confirm': 'Stop and move to Trash',
      'confirm.trashKeep.title': 'Archive conversation?',
      'confirm.trashKeep.named': "Archive “{name}” and keep its folder. You can restore the conversation from Archived.",
      'confirm.trashKeep.confirm': 'Archive',
      'confirm.trashKeepRunning.title': 'Stop and archive?',
      'confirm.trashKeepRunning.body': "Stop this conversation’s remaining work and archive it. Its folder stays in place.",
      'confirm.bulkTrash.title': 'Move {n} conversations to the Trash?',
      'confirm.bulkTrash.body': "Archive the selected conversations. Autospace can move their folders and contents to the system Trash. Shared folders and folders with unverified ownership are kept.",
      'confirm.bulkTrashKeep.title': 'Archive {n} conversations?',
      'confirm.bulkTrashKeep.body': "Archive these conversations and keep their folders. You can restore the conversations from Archived.",
      'confirm.bulkTrashKeepRunning.body': "Stop any remaining work and archive these conversations. Their folders stay in place.",
      'confirm.bulkTrashRunning.title': 'Stop running conversations and move to the Trash?',
      'confirm.bulkTrashRunning.body': "Stop any remaining work and archive the selected conversations. Autospace can move their folders and contents to the system Trash after work stops. Shared folders and folders with unverified ownership are kept.",
      'confirm.rename.title': 'Rename conversation',
      'confirm.rename.save': 'Rename',
      'confirm.reclaim.title': 'Reclaim untouched conversations?',
      'confirm.reclaim.body': "Archive eligible idle conversations that have remained untouched for at least {hours} hours. Only empty folders with verified ownership and exclusive use can move to the Trash.",
      'confirm.orphans.title': 'Clean orphan folders?',
      'confirm.orphans.body': "Move the listed Autospace folders and their contents to the system Trash. Autospace rechecks that each folder belongs to it and has no remaining session or workspace claims.",
      'confirm.continue': 'Continue',
      'dialog.cancel': 'Cancel',
      'dialog.close': 'Close',
      'maintain.title': 'Maintenance',
      'maintain.reclaim': 'Reclaim new conversations',
      'maintain.reclaim.desc': "Manual reclaim checks untouched conversations at least {hours} hours old.",
      'maintain.reclaim.empty': 'Nothing to reclaim.',
      'maintain.orphans': 'Clean orphan folders',
      'maintain.orphans.desc': "Verified Autospace folders that no conversation or workspace uses.",
      'maintain.orphans.empty': 'No orphan folders.',
      'maintain.rebuild': 'Rebuild missing folders',
      'maintain.rebuild.desc': 'Recreate the working folder of a conversation whose folder was deleted.',
      'maintain.rebuild.empty': 'Every folder is present.',
      'maintain.result': '{changed} changed · {skipped} skipped',
      'maintain.partial': '{n} incomplete',
      'confirm.reclaimKeep.body': 'Archive eligible idle conversations untouched for at least {hours} hours and keep their folders.',
      'status.title': 'Status',
      'status.version': 'DSH',
      'status.caps': 'Capabilities',
      'status.staged': 'Staged conversations',
      'status.pending': 'Pending cleanups',
      'status.sweep': 'Last sweep',
      'status.yes': 'available',
      'status.no': 'unavailable',
      'note.groups': "A staged scratch conversation appears under a temporary “No workspace” group. The group is removed when the conversation settles.",
      'note.workflow': "Archiving keeps the conversation history. Restore the conversation from Archived and restore a moved folder separately from the system Trash.",
      'error.load': 'Could not read the plugin state.',
      'error.host': 'The plugin host is unavailable. Reopen this page or check that the plugin is enabled.',
      'error.generic': 'Something went wrong.',
      'toast.copied': 'Path copied',
      'toast.revealed': "Shown in file manager",
      'toast.done': 'Done',
      'toast.trashUnavailable': "The system Trash is unavailable. The folder stays in place.",
      'chip.hint': 'for this conversation',
      'misc.newTitle': 'New Session',
      'misc.none': '—',
      'row.untitled': "Untitled conversation",
      'page.loading': "Loading plugin state…",
      'menu.hostDown': "The plugin host channel is unavailable. Reload the page or check that the plugin is enabled.",
      'confirm.reclaim.confirm': "Archive and clean up",
      'confirm.orphans.confirm': "Move folders to Trash",
      'confirm.archiveRunning.title': "Stop and archive?",
      'confirm.archiveRunning.body': "This conversation is still running. Archiving stops the current turn.",
      'confirm.archiveRunning.confirm': "Stop and archive",
      'confirm.bulkArchiveRunning.title': "Stop running conversations and archive?",
      'confirm.bulkArchiveRunning.body': "These conversations are archived. Any conversation still running stops its current turn first.",
      'toast.trashLeft': "Archived. The folder stayed: {reason}",
      'toast.trashSkipped': 'Archived. The folder was kept.',
      'toast.trashShared': 'Archived. Another conversation uses this folder, so it was kept.',
      'toast.trashUnverified': 'Archived. Autospace could not verify that it owns this folder, so it was kept.',
      'toast.stopPending': 'Archived. The folder was kept while work stops; open Archived and retry after it settles.',
      'path.checking': "Checking…",
      'path.notWritable': "This path cannot be created; pick a writable folder.",
      'path.readOnly': "Path and feature settings are read-only in this profile.",
      'manage.inventoryError': "Could not read the folders: {message}",
      'action.archiveRunning': "Archive (stops the running turn)",
      'time.now': 'just now',
      'time.minutes': '{n} min ago',
      'time.hours': '{n} h ago',
      'time.days': '{n} d ago',
    }

    const ZH = {
      'menu.section': '工作区',
      'menu.search': '搜索工作区',
      'menu.noResults': '没有匹配的工作区',
      'menu.add': '添加工作区…',
      'menu.scratch': '不指定工作区',
      'menu.loading': '正在载入工作区…',
      'menu.empty': '还没有工作区',
      'menu.retry': '重试',
      'menu.preparing': '正在创建文件夹…',
      'menu.failed': '无法开始这次对话',
      'menu.hostUnavailable': '插件宿主通道不可用',
      'menu.reveal': "在文件管理器中显示",
      'section.nav': 'Autospace',
      'section.title': 'Session Autospace',
      'section.intro': '工作路径、功能开关，以及插件创建的临时会话。',
      'path.title': '工作路径',
      'path.desc': '每个临时会话都从此路径下以会话 ID 命名的独立文件夹开始。沙盒权限由 DSH 控制。',
      'path.effective': '当前生效',
      'path.default': '默认',
      'path.placeholder': '~/DSH',
      'path.choose': '选择目录…',
      'path.save': '保存',
      'path.reset': '恢复默认',
      'path.reveal': "在文件管理器中显示",
      'path.saving': '正在保存…',
      'path.saved': '已保存',
      'path.invalid': '请输入绝对路径。',
      'path.inherit': '该目录位于项目内，项目自带的 AGENTS.md 会作用于在此创建的每个对话。',
      'path.createFailed': '无法使用该路径',
      'features.title': '功能开关',
      'features.note': '开关即时生效。',
      'toggle.pickerEntry': '工作区菜单入口',
      'toggle.pickerEntry.desc': '在工作区菜单里加入「不指定工作区」。关闭后 DSH 原菜单原样回来。',
      'toggle.rememberPick': '记住上次选择',
      'toggle.rememberPick.desc': '选过「不指定工作区」后，点「新建会话」会继续开一个临时会话，直到你重新选择普通工作区；当前对话本身属于某个工作区时，新建仍留在该工作区。',
      'toggle.management': '会话管理区',
      'toggle.management.desc': '在本页显示临时会话管理区。',
      'toggle.trashOnDelete': '删除时回收文件夹',
      'toggle.trashOnDelete.desc': "手动删除会话时，可将其文件夹连同内容移入系统废纸篓。自动清理只回收空文件夹。共用或无法确认归属的文件夹会保留。",
      'toggle.reuseBlank': '复用未开始的会话',
      'toggle.reuseBlank.desc': '再次选择「不指定工作区」时回到当前空白的临时会话，而不是新建一个文件夹。',
      'toggle.abandonOnSwitch': '切换走时自动消失',
      'toggle.abandonOnSwitch.desc': "离开未开始的临时会话时，Autospace 会先确认没有工作在运行，再将其归档。关闭后，会话会保留在「未分组」中。",
      'toggle.autoReclaim': '自动回收未开始的会话',
      'toggle.autoReclaim.desc': "启动时，归档超过此时长、尚未开始且已确认空闲的临时会话。设为 0 可关闭自动回收。",
      'toggle.hours': '小时',
      'manage.title': '临时会话',
      'manage.rootChanged': '工作路径已更改，请刷新以加载该路径下的会话。',
      'manage.refresh': '刷新',
      'manage.search': '搜索标题、session ID 或路径',
      'manage.empty': '还没有临时会话。在新建对话页选择「不指定工作区」即可创建。',
      'manage.emptyFilter': '没有符合当前筛选的会话。',
      'manage.count': '共 {total} 个{size}{blank}{missing}',
      'manage.sizeIdle': '尚未测量大小',
      'manage.sizeBusy': '正在测量文件夹大小…',
      'manage.sizeUnknown': '无法获取大小',
      'manage.sizePartial': '至少 {size}（扫描不完整）',
      'manage.countBlank': ' · 未开始 {n}',
      'manage.countMissing': ' · 缺失 {n}',
      'filter.all': '全部',
      'filter.active': '进行中',
      'filter.unarchived': '未归档',
      'filter.running': '运行中',
      'filter.blank': '未开始',
      'filter.archived': '已归档',
      'filter.missing': '文件夹缺失',
      'filter.label': '筛选会话',
      'sort.updated': '最近更新',
      'sort.title': '标题',
      'sort.size': '占用空间',
      'sort.label': '排序方式',
      'group.today': '今天',
      'group.yesterday': '昨天',
      'group.week': '本周',
      'group.earlier': '更早',
      'row.new': '新会话',
      'row.path': '路径',
      'badge.running': '进行中',
      'badge.blank': '未开始',
      'badge.archived': '已归档',
      'badge.missing': '文件夹缺失',
      'action.open': '打开会话',
      'action.openArchived': '请先取消归档，再打开会话。',
      'action.rename': '重命名',
      'action.pin': '置顶',
      'action.unpin': '取消置顶',
      'action.pinArchived': '请先取消归档，再置顶这个会话。',
      'action.archive': '归档',
      'action.unarchive': '取消归档',
      'action.reveal': "在文件管理器中显示",
      'action.copyPath': '复制路径',
      'action.trash': '移入废纸篓',
      'action.trashRunning': '停止并移入废纸篓',
      'action.trashKeep': '归档并保留文件夹',
      'action.trashKeepRunning': '停止并归档（保留文件夹）',
      'action.more': '此会话的操作',
      'trash.unavailable': '本机无法使用系统废纸篓。',
      'bulk.selected': '已选 {n} 项',
      'bulk.selectAll': '全选',
      'bulk.archive': '归档',
      'bulk.unarchive': '取消归档',
      'bulk.trash': '移入废纸篓',
      'bulk.trashKeep': '归档并保留文件夹',
      'bulk.clear': '取消选择',
      'bulk.limit': '批量操作一次最多处理 {n} 个会话。',
      'bulk.limitShort': '上限 {n}',
      'bulk.partial': '{total} 个中有 {failed} 个未能更新。',
      'bulk.keptFolders': '{n} 个文件夹未能回收：系统废纸篓不可用。',
      'bulk.countDone': '{n} 个已回收',
      'bulk.countKept': '{n} 个文件夹保留',
      'bulk.countShared': '保留了 {n} 个共用文件夹',
      'bulk.countUnverified': '保留了 {n} 个无法确认归属的文件夹',
      'bulk.countPending': '{n} 个正在等待工作停止',
      'bulk.countFailed': '{n} 个失败',
      'confirm.trash.title': '移入废纸篓？',
      'confirm.trash.body': "归档此会话。确认文件夹归 Autospace 管理且由该会话独占后，文件夹及其内容将移入系统废纸篓。会话可从归档区恢复。",
      'confirm.trash.confirm': '移入废纸篓',
      'confirm.trash.named': "归档「{name}」。确认文件夹归 Autospace 管理且由该会话独占后，文件夹及其内容将移入系统废纸篓。会话可从归档区恢复。",
      'confirm.trashRunning.title': '停止并移入废纸篓？',
      'confirm.trashRunning.body': "停止剩余工作并归档会话。确认工作已停止、文件夹归 Autospace 管理且由该会话独占后，文件夹及其内容可移入系统废纸篓。",
      'confirm.trashRunning.confirm': '停止并移入废纸篓',
      'confirm.trashKeep.title': '归档会话？',
      'confirm.trashKeep.named': "归档「{name}」并保留其文件夹。会话可从归档区恢复。",
      'confirm.trashKeep.confirm': '归档',
      'confirm.trashKeepRunning.title': '停止并归档？',
      'confirm.trashKeepRunning.body': "停止会话的剩余工作并归档，文件夹会保留在原处。",
      'confirm.bulkTrash.title': '将 {n} 个会话移入废纸篓？',
      'confirm.bulkTrash.body': "归档所选会话，并将符合条件的文件夹及其内容移入系统废纸篓。共用或无法确认归属的文件夹会保留。",
      'confirm.bulkTrashKeep.title': '归档 {n} 个会话？',
      'confirm.bulkTrashKeep.body': "归档这些会话并保留其文件夹。会话可从归档区恢复。",
      'confirm.bulkTrashKeepRunning.body': "停止剩余工作并归档这些会话，文件夹会保留在原处。",
      'confirm.bulkTrashRunning.title': '停止运行中的会话并移入废纸篓？',
      'confirm.bulkTrashRunning.body': "停止剩余工作并归档所选会话。确认工作停止后，将符合条件的文件夹及其内容移入系统废纸篓。共用或无法确认归属的文件夹会保留。",
      'confirm.rename.title': '重命名会话',
      'confirm.rename.save': '重命名',
      'confirm.reclaim.title': '回收未开始的会话？',
      'confirm.reclaim.body': "归档至少 {hours} 小时未开始且已确认空闲的临时会话。仅回收归属明确且由该会话独占的空文件夹。",
      'confirm.orphans.title': '清理孤立文件夹？',
      'confirm.orphans.body': "将列出的 Autospace 文件夹及其内容移入系统废纸篓。操作前会再次确认文件夹归属，以及是否仍有会话或工作区在使用。",
      'confirm.continue': '继续',
      'dialog.cancel': '取消',
      'dialog.close': '关闭',
      'maintain.title': '维护',
      'maintain.reclaim': '清理未开始',
      'maintain.reclaim.desc': "手动回收会检查至少 {hours} 小时未开始的临时会话。",
      'maintain.reclaim.empty': '没有可清理的会话。',
      'maintain.orphans': '清理孤立文件夹',
      'maintain.orphans.desc': "已确认属于 Autospace 且没有会话或工作区使用的文件夹。",
      'maintain.orphans.empty': '没有孤立文件夹。',
      'maintain.rebuild': '重建缺失文件夹',
      'maintain.rebuild.desc': '为目录已被删除的对话重新创建目录。',
      'maintain.rebuild.empty': '所有文件夹都在。',
      'maintain.result': '已处理 {changed} 项 · 跳过 {skipped} 项',
      'maintain.partial': '{n} 项未完成',
      'confirm.reclaimKeep.body': '归档至少 {hours} 小时未开始且已确认空闲的临时会话，并保留其文件夹。',
      'status.title': '状态',
      'status.version': 'DSH',
      'status.caps': '能力探测',
      'status.staged': '暂存表',
      'status.pending': '待重试收尾',
      'status.sweep': '上次清扫',
      'status.yes': '可用',
      'status.no': '不可用',
      'note.groups': "暂存的临时会话会出现在「不指定工作区」分组下，暂存结束后该临时分组会被移除。",
      'note.workflow': "归档后仍保留会话记录。会话可从归档区恢复，已回收的文件夹可从系统废纸篓单独恢复。",
      'error.load': '无法读取插件状态。',
      'error.host': '插件宿主不可用。请重新打开本页，或确认插件已启用。',
      'error.generic': '操作失败。',
      'toast.copied': '已复制路径',
      'toast.revealed': "已在文件管理器中显示",
      'toast.done': '已完成',
      'toast.trashUnavailable': "系统废纸篓不可用，文件夹会保留在原处。",
      'chip.hint': '本次对话',
      'misc.newTitle': '新会话',
      'misc.none': '—',
      'row.untitled': "未命名对话",
      'page.loading': "正在载入插件状态…",
      'menu.hostDown': "插件宿主通道不可用。请刷新页面，或确认插件已启用。",
      'confirm.reclaim.confirm': "归档并清理",
      'confirm.orphans.confirm': "移入废纸篓",
      'confirm.archiveRunning.title': "停止并归档？",
      'confirm.archiveRunning.body': "这个对话还在运行，归档会停止当前这一轮。",
      'confirm.archiveRunning.confirm': "停止并归档",
      'confirm.bulkArchiveRunning.title': "停止运行中的会话并归档？",
      'confirm.bulkArchiveRunning.body': "这些会话会被归档；仍在运行的会话会先停止当前回合。",
      'toast.trashLeft': "已归档。文件夹保留：{reason}",
      'toast.trashSkipped': '已归档，文件夹已保留。',
      'toast.trashShared': '已归档。另一个会话也在使用这个文件夹，因此已保留。',
      'toast.trashUnverified': '已归档。无法确认这个文件夹属于 Autospace，因此已保留。',
      'toast.stopPending': '已归档。工作停止期间文件夹暂时保留；停止完成后请到「已归档」重试。',
      'path.checking': "正在检查…",
      'path.notWritable': "该路径无法创建，请选一个可写的目录。",
      'path.readOnly': "当前配置仅允许查看工作路径和功能设置。",
      'manage.inventoryError': "无法读取文件夹：{message}",
      'action.archiveRunning': "归档（会停止运行中的这一轮）",
      'time.now': '刚刚',
      'time.minutes': '{n} 分钟前',
      'time.hours': '{n} 小时前',
      'time.days': '{n} 天前',
    }

    /** Mutable wiring installed by `apply`; components read it instead of props. */
    const RUNTIME = {
      ctx: null,
      t: key => key,
      refreshStatus: async () => {},
      refreshInventory: async () => {},
      saveConfig: async () => false,
      watchSession: () => {},
      syncSlots: () => {},
      notify: () => {},
      reveal: async () => {},
      op: async () => {},
      trash: async () => {},
      maintain: async () => {},
      rememberPick: async () => {},
      dispose: () => {},
    }

    // ---------------------------------------------------------------- store ---

    function createStore(initial) {
      let snapshot = initial
      const listeners = new Set()
      return {
        get: () => snapshot,
        set(patch) {
          const next = typeof patch === 'function' ? patch(snapshot) : patch
          snapshot = { ...snapshot, ...next }
          for (const listener of [...listeners]) listener()
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
    }

    const store = createStore({
      status: null,
      statusError: null,
      statusAt: 0,
      inventory: null,
      inventoryError: null,
      inventoryAt: 0,
      measuringRoot: null,
      saving: false,
      configError: null,
      toast: null,
    })

    const useStore = () => useSyncExternalStore(store.subscribe, store.get)

    let toastTimer

    /**
     * Show one short confirmation line, replacing any previous one.
     * @param message - already localized text.
     */
    function notify(message) {
      store.set({ toast: { message, at: Date.now() } })
      clearTimeout(toastTimer)
      toastTimer = setTimeout(() => { store.set({ toast: null }) }, 2600)
    }

    // ------------------------------------------------------------- requests ---

    let inflightStatus
    let inflightInventory

    /**
     * Call one Host route and unwrap its `{ok, value}` envelope.
     * @param route - path below the plugin prefix.
     * @param body - JSON body.
     * @returns the route's value.
     */
    async function request(route, body, signal) {
      const response = await fetch(ROUTE_PREFIX + route, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        signal,
        body: JSON.stringify(body ?? {}),
      })
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new Error(response.ok ? 'Empty response' : `HTTP ${response.status}`)
      }
      if (payload === null || typeof payload !== 'object') throw new Error('Malformed response')
      if (payload.ok !== true) {
        const error = new Error(String(payload.message ?? payload.code ?? 'Request failed'))
        error.code = payload.code
        error.activity = payload.activity
        throw error
      }
      return payload.value
    }

    /**
     * Re-read the Host read model.
     * @returns the status value, or undefined when the Host is unreachable.
     */
    async function refreshStatus(fresh = false) {
      const generation = RUNTIME.generation
      if (!RUNTIME.ctx) return undefined
      if (!fresh && inflightStatus && inflightStatus.generation === generation) return inflightStatus.task
      const read = { generation, pickRevision: RUNTIME.pickRevision }
      inflightStatus = read
      const current = () => inflightStatus === read && RUNTIME.generation === generation
      read.task = (async () => {
        try {
          let value = await request('/status')
          if (!current()) return undefined
          const previous = store.get().status
          if (RUNTIME.pickRevision !== read.pickRevision && previous?.lastPick !== undefined) {
            value = { ...value, lastPick: previous.lastPick }
          }
          const changedRoot = previous?.root !== value.root
          if (changedRoot) inflightInventory = undefined
          store.set({ status: value, statusError: null, statusAt: Date.now(),
            ...(changedRoot ? { inventory: null, inventoryError: null, inventoryAt: 0, measuringRoot: null } : {}),
          })
          RUNTIME.syncSlots()
          RUNTIME.reconcileStaged?.(value)
          return value
        } catch (error) {
          if (current()) {
            store.set({ statusError: { message: messageOf(error), code: error?.code } })
            RUNTIME.syncSlots()
          }
          return undefined
        } finally {
          if (inflightStatus === read) inflightStatus = undefined
        }
      })()
      return read.task
    }

    /**
     * Update this page's copy of the remembered choice without a request.
     * @param kind - `'scratch'` or `'workspace'`.
     */
    function setLastPick(kind) {
      RUNTIME.pickRevision = (RUNTIME.pickRevision ?? 0) + 1
      const status = store.get().status
      if (status === null || status === undefined) return
      if (status.lastPick === kind) return
      store.set({ status: { ...status, lastPick: kind } })
    }

    /**
     * Record which kind of conversation the user just started, so the next
     * New Session can repeat it after a restart as well.
     * @param kind - `'scratch'` or `'workspace'`.
     */
    async function rememberPick(kind) {
      const supportsMemory = store.get().status?.lastPick !== undefined
      setLastPick(kind)
      // A Host that predates the field answers `/status` without it; keep the
      // page coherent but skip a write that would only 404.
      if (!supportsMemory) return
      try {
        await request('/memory', { kind })
      } catch (error) {
        console.warn('session-autospace: could not save the last choice:', error)
      }
    }

    /**
     * Re-read the folder inventory (the Host caches it briefly).
     * @returns the inventory value, or undefined on failure.
     */
    async function refreshInventory(fresh = false, sizes = false) {
      const generation = RUNTIME.generation
      const state = store.get()
      const root = state.status?.root
      if (!RUNTIME.ctx || !root || state.statusError || state.status.config?.management === false
          || state.status.caps?.workspaceRegistry === false) return undefined
      if (!fresh && inflightInventory?.root === root && inflightInventory.generation === generation
          && inflightInventory.sizes === sizes) return inflightInventory.task
      const read = { root, generation, sizes }
      inflightInventory = read
      store.set({ measuringRoot: sizes ? root : null })
      const current = () => inflightInventory === read && RUNTIME.generation === generation && store.get().status?.root === root
      read.task = (async () => {
        try {
          const value = await request('/inventory', { sizes, ...(fresh ? { fresh: true } : {}) })
          if (!current()) return undefined
          if (value?.root !== root) throw new Error(RUNTIME.t('manage.rootChanged'))
          store.set({ inventory: value, inventoryError: null, inventoryAt: Date.now(), measuringRoot: null })
          return value
        } catch (error) {
          if (current()) store.set({ inventoryError: { message: messageOf(error), code: error?.code }, measuringRoot: null })
          return undefined
        } finally {
          if (inflightInventory === read) inflightInventory = undefined
        }
      })()
      return read.task
    }

    /**
     * Poll the Host until its config reflects a patch (the write restarts the
     * plugin, so the response may never arrive).
     * @param patch - the fields that were written.
     * @param timeoutMs - how long to keep asking.
     * @returns true when the Host reports the new values.
     */
    async function waitForConfig(patch, generation, timeoutMs = 5000) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline && RUNTIME.generation === generation) {
        await new Promise(resolve => setTimeout(resolve, 220))
        if (RUNTIME.generation !== generation) return false
        const value = await refreshStatus(true)
        if (value && Object.entries(patch).every(([key, expected]) => value.config?.[key] === expected)) return true
      }
      return false
    }

    function canEditConfig() {
      const { status, statusError, saving } = store.get()
      return Boolean(RUNTIME.ctx && status && !statusError && !saving && status.caps?.configEditor !== false)
    }

    /**
     * Persist one config patch and confirm it landed.
     * @param patch - known config fields.
     * @returns true when the Host reports the new values.
     */
    async function saveConfig(patch) {
      if (!canEditConfig()) return false
      const generation = RUNTIME.generation
      store.set({ saving: true, configError: null })
      const current = store.get().status
      if (current !== null && current !== undefined) {
        // Optimistic: the switch flips now; the confirmation below restores the
        // Host's values if the write did not land.
        store.set({ status: { ...current, config: { ...current.config, ...patch } } })
      }
      let failure
      try {
        await request('/config', { patch })
      } catch (error) {
        failure = error
      }
      if (generation !== RUNTIME.generation) return false
      const landed = !failure?.code && await waitForConfig(patch, generation)
      if (generation !== RUNTIME.generation) return false
      if (landed) {
        store.set({ saving: false, configError: null })
        return true
      }
      store.set({ saving: false, configError: { message: messageOf(failure ?? new Error('not applied')) } })
      await refreshStatus(true)
      return false
    }

    RUNTIME.refreshStatus = refreshStatus
    RUNTIME.refreshInventory = refreshInventory
    RUNTIME.saveConfig = saveConfig
    RUNTIME.notify = notify

    /**
     * Inert snapshots for a composition without the session or workspace
     * source; a settings section must render even when those services are
     * absent.
     */
    const EMPTY_SESSIONS = { ids: [], byId: {}, phase: "ready" }
    const EMPTY_WORKSPACES = { items: [], archivedSessionIds: [], pinnedSessionIds: [], phase: "ready" }
    const noopUnsubscribe = () => {}

    /**
     * Read one observable source without requiring the owner standard hooks.
     * @param source - observable source, or undefined.
     * @param fallback - snapshot used when the source is absent.
     * @returns the current snapshot.
     */
    function useSourceSnapshot(source, fallback) {
      const subscribe = useCallback(
        listener => (source?.subscribe ? source.subscribe(listener) : noopUnsubscribe),
        [source],
      )
      const getSnapshot = useCallback(
        () => (source?.getSnapshot ? source.getSnapshot() : fallback),
        [source, fallback],
      )
      return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    }

    // ----------------------------------------------------------------- i18n ---

    const DICTS = { en: EN, zh: ZH }

    /**
     * Resolve the active dictionary for one locale id.
     * @param active - DSH locale id.
     * @returns the dictionary (English when the language is unsupported).
     */
    function dictFor(active) {
      const language = String(active ?? 'en').toLowerCase().split(/[-_]/)[0]
      return DICTS[language] ?? EN
    }

    /**
     * Build the translator for one locale id.
     * @param active - DSH locale id.
     * @returns `t(key, params)`.
     */
    function makeT(active) {
      const dict = dictFor(active)
      return (key, params) => {
        const template = dict[key] ?? EN[key] ?? key
        if (params === undefined) return template
        return template.replace(/\{(\w+)\}/g, (match, name) => (params[name] === undefined ? match : String(params[name])))
      }
    }

    /**
     * Follow the Client locale without prop drilling.
     * @returns the active locale id.
     */
    function useLocaleId() {
      const ctx = RUNTIME.ctx
      const [active, setActive] = useState(() => (ctx === null ? 'en' : ctx.locale.getSnapshot().active))
      useEffect(() => {
        if (ctx === null) return undefined
        setActive(ctx.locale.getSnapshot().active)
        return ctx.locale.subscribe(() => setActive(ctx.locale.getSnapshot().active))
      }, [ctx])
      return active
    }

    /**
     * Translator plus the active id, re-rendering on a language switch.
     * @returns `[t, activeLocaleId]`.
     */
    function useT() {
      const active = useLocaleId()
      const t = useMemo(() => makeT(active), [active])
      return [t, active]
    }

    // --------------------------------------------------------------- helpers ---

    /**
     * Read a message from an unknown thrown value.
     * @param error - thrown value.
     * @returns a short message.
     */
    function messageOf(error) {
      if (error === null || error === undefined) return 'unknown error'
      if (typeof error === 'string') return error
      return String(error.message ?? error)
    }

    /**
     * Whether the Host refused an archive because DSH still sees work that the
     * Session summary's `running` bit does not cover (jobs, subagents, schedules).
     * @param error - request failure.
     * @returns whether a stop confirmation is required.
     */
    function isSessionRunningError(error) {
      return error?.code === 'SESSION_RUNNING' || error?.code === 'SESSION_ACTIVE'
    }

    /**
     * Echo a completed archive through DSH's navigation service. The custom Host
     * route owns scratch validation and folder cleanup; this idempotent call owns
     * the native side effect of releasing the current main-view Session.
     * @param sessionId - archived Session.
     * @param options - whether stop-and-archive was confirmed.
     * @returns whether the navigation service accepted the echo.
     */
    async function reconcileArchive(sessionId, options) {
      const ui = RUNTIME.ctx?.get?.('uiWorkspace')
      if (typeof ui?.archiveSession !== 'function') return false
      try {
        await ui.archiveSession(sessionId, options?.stop === true ? { stopActivity: true } : {})
        return true
      } catch (error) {
        console.warn('session-autospace: archive navigation reconciliation failed:', error)
        return false
      }
    }

    /**
     * Trim trailing slashes so path comparisons hold.
     * @param value - path.
     * @returns the trimmed path.
     */
    function trimPath(value) {
      const path = String(value ?? '')
      const windows = /^[a-z]:[\\/]|^\\\\/i.test(path)
      const normalized = windows ? path.replace(/\\/g, '/') : path
      if (normalized === '/' || /^[a-z]:\/+$/i.test(normalized)) return normalized.replace(/\/+$/, '/')
      return normalized.replace(/\/+$/, '')
    }

    /**
     * Final path segment.
     * @param value - path.
     * @returns the segment.
     */
    function baseName(value) {
      const trimmed = trimPath(value)
      return trimmed.slice(trimmed.lastIndexOf('/') + 1)
    }

    /**
     * Whether a cwd is the session's own directory immediately under the root.
     * @param cwd - session working directory.
     * @param root - effective working path.
     * @param sessionId - expected folder name when checking a session row.
     */
    function isScratchCwd(cwd, root, sessionId) {
      if (typeof root !== 'string' || !root || typeof cwd !== 'string') return false
      const id = baseName(cwd)
      if (!SESSION_ID_PATTERN.test(id) || (sessionId !== undefined && id !== sessionId)) return false
      const path = trimPath(cwd)
      const expected = trimPath(root).replace(/\/$/, '') + '/' + id
      if (/^[a-z]:\/|^\/\//i.test(expected)) return path.toLowerCase() === expected.toLowerCase()
      return path === expected
    }

    /**
     * The workspace the main view's conversation currently belongs to.
     * @returns `{workspaceId, scratch}`, or undefined when that conversation is
     *   ungrouped (a settled scratch conversation) or nothing is selected.
     */
    function currentWorkspace() {
      const ctx = RUNTIME.ctx
      const workspaces = ctx?.get?.('workspaces')
      const sessions = ctx?.sessions?.list?.getSnapshot?.()
      if (!workspaces?.list || sessions === undefined || sessions === null) return undefined
      const current = Object.values(sessions.byId ?? {})
        .find(row => (row?.retainedBy?.mainView ?? 0) > 0)
      if (current === undefined) return undefined
      const workspace = (workspaces.list.getSnapshot()?.items ?? [])
        .find(item => (item.sessionIds ?? []).includes(current.id))
      if (workspace === undefined) return undefined
      return { workspaceId: String(workspace.workspaceId), scratch: isScratchWorkspace(workspace.workspaceId) }
    }

    /**
     * Shorten one absolute path below the user's home to a `~/` form.
     * @param value - absolute path.
     * @param home - the user's home directory, when the Host reported it.
     * @returns the short form.
     */
    function shortPath(value, home) {
      const path = trimPath(value)
      const base = typeof home === 'string' ? trimPath(home) : ''
      if (base !== '' && path === base) return '~'
      if (base !== '' && path.startsWith(`${base}/`)) return `~${path.slice(base.length)}`
      return path
    }

    /**
     * Short, readable tail of a session id.
     * @param sessionId - full id.
     * @returns the first eight uuid characters.
     */
    function shortId(sessionId) {
      return String(sessionId).replace(/^session-/, '').slice(0, 8)
    }

    /**
     * Human byte size.
     * @param bytes - byte count.
     * @returns e.g. `1.2 MB`.
     */
    function formatBytes(bytes) {
      const value = Number(bytes) || 0
      if (value < 1024) return `${value} B`
      const units = ['KB', 'MB', 'GB', 'TB']
      let size = value / 1024
      let index = 0
      while (size >= 1024 && index < units.length - 1) {
        size /= 1024
        index += 1
      }
      return `${size >= 10 ? Math.round(size) : size.toFixed(1)} ${units[index]}`
    }

    /**
     * Relative time for a timestamp.
     * @param time - epoch milliseconds.
     * @param t - translator.
     * @returns e.g. `3 min ago`.
     */
    function relativeTime(time, t) {
      const value = Number(time)
      if (!Number.isFinite(value) || value <= 0) return t('misc.none')
      const seconds = Math.max(0, Math.round((Date.now() - value) / 1000))
      if (seconds < 60) return t('time.now')
      const minutes = Math.round(seconds / 60)
      if (minutes < 60) return t('time.minutes', { n: minutes })
      const hours = Math.round(minutes / 60)
      if (hours < 24) return t('time.hours', { n: hours })
      const days = Math.round(hours / 24)
      if (days < 30) return t('time.days', { n: days })
      return new Date(value).toLocaleDateString()
    }

    /**
     * Start of the day for a timestamp.
     * @param time - epoch milliseconds.
     * @returns midnight epoch milliseconds.
     */
    function startOfDay(time) {
      const date = new Date(time)
      date.setHours(0, 0, 0, 0)
      return date.getTime()
    }

    /**
     * Seed a stable id for one prepare request.
     * @returns a random id.
     */
    function requestId() {
      return `prep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    }

    // -------------------------------------------------------------- artwork ---

    function glyph(children, size = 16, extra) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
        style: { display: 'block', flex: 'none', ...(extra ?? {}) },
      }, ...children)
    }

    const IconFolder = ({ size = 16 }) => glyph([
      h('path', { key: 'a', d: 'M3.5 7.2c0-.9.7-1.6 1.6-1.6h3.6c.4 0 .8.2 1.1.5l1.3 1.3h7.9c.9 0 1.6.7 1.6 1.6v8.4c0 .9-.7 1.6-1.6 1.6H5.1c-.9 0-1.6-.7-1.6-1.6V7.2Z' }),
    ], size)

    const IconPlus = ({ size = 16 }) => glyph([
      h('path', { key: 'a', d: 'M12 5.5v13M5.5 12h13' }),
    ], size)

    const IconCheck = ({ size = 16 }) => glyph([
      h('path', { key: 'a', d: 'm5.5 12.5 4.2 4.2 8.8-9' }),
    ], size)

    const IconSpark = ({ size = 16 }) => glyph([
      h('path', { key: 'a', d: 'M4.5 12.5c0-.6.4-1 1-1h3.1l1.2-1.2c.2-.2.4-.3.7-.3h3.9c.6 0 1 .4 1 1v2.2' }),
      h('rect', { key: 'b', x: 4.5, y: 9.4, width: 15, height: 8.2, rx: 2.2 }),
      h('circle', { key: 'c', cx: 9.4, cy: 13.5, r: 0.9, fill: 'currentColor', stroke: 'none' }),
      h('circle', { key: 'd', cx: 12, cy: 13.5, r: 0.9, fill: 'currentColor', stroke: 'none' }),
      h('circle', { key: 'e', cx: 14.6, cy: 13.5, r: 0.9, fill: 'currentColor', stroke: 'none' }),
    ], size)

    const IconMore = ({ size = 16 }) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false',
      style: { display: 'block', flex: 'none' },
    }, ...[5.6, 12, 18.4].map((cx, index) => h('circle', {
      key: String(index), cx, cy: 12, r: 1.5, fill: 'currentColor',
    })))

    const IconSearch = ({ size = 16 }) => glyph([
      h('circle', { key: 'a', cx: 10.6, cy: 10.6, r: 5.6 }),
      h('path', { key: 'b', d: 'm15 15 4.2 4.2' }),
    ], size)

    const IconRefresh = ({ size = 16 }) => glyph([
      h('path', { key: 'a', d: 'M19.5 12a7.5 7.5 0 1 1-2.3-5.4' }),
      h('path', { key: 'b', d: 'M19.8 5.2v4.4h-4.4' }),
    ], size)

    const IconTrash = ({ size = 16 }) => glyph([
      h('path', { key: 'a', d: 'M4.8 6.8h14.4M9.6 4.6h4.8M6.8 6.8l.9 12.2c.05.7.6 1.2 1.3 1.2h6c.7 0 1.25-.5 1.3-1.2l.9-12.2' }),
      h('path', { key: 'b', d: 'M10.4 10.4v6M13.6 10.4v6' }),
    ], size)

    const IconArchive = ({ size = 16 }) => glyph([
      h('rect', { key: 'a', x: 3.6, y: 5.2, width: 16.8, height: 4.2, rx: 1.2 }),
      h('path', { key: 'b', d: 'M5.2 9.4v8.2c0 .9.7 1.6 1.6 1.6h10.4c.9 0 1.6-.7 1.6-1.6V9.4' }),
      h('path', { key: 'c', d: 'M9.8 13.2h4.4' }),
    ], size)

    const IconPin = ({ size = 16 }) => glyph([
      h('path', { key: 'a', d: 'M9.2 3.9h5.6l-.7 4.3 3 3.3v1.4H6.9v-1.4l3-3.3-.7-4.3Z' }),
      h('path', { key: 'b', d: 'M12 12.9v7' }),
    ], size)

    const IconPencil = ({ size = 16 }) => glyph([
      h('path', { key: 'a', d: 'm5 19 .9-3.6L15.6 5.7a1.8 1.8 0 0 1 2.6 0l.9.9a1.8 1.8 0 0 1 0 2.6L8.6 18.1 5 19Z' }),
    ], size)

    const IconReveal = ({ size = 16 }) => glyph([
      h('path', { key: 'a', d: 'M4.4 9.2h6l1.9 1.9h7.3v7.3c0 .8-.6 1.4-1.4 1.4H5.8c-.8 0-1.4-.6-1.4-1.4V9.2Z' }),
      h('path', { key: 'b', d: 'm13.4 4.4 3.6 0 0 3.6M17 4.6l-3.6 3.6' }),
    ], size)

    const IconExternal = ({ size = 16 }) => glyph([
      h('path', { key: 'a', d: 'M13.6 5.2h5.2v5.2M18.6 5.4l-7 7' }),
      h('path', { key: 'b', d: 'M18.4 13.6v4c0 .9-.7 1.6-1.6 1.6H6.4c-.9 0-1.6-.7-1.6-1.6V7.2c0-.9.7-1.6 1.6-1.6h4' }),
    ], size)

    const IconCopy = ({ size = 16 }) => glyph([
      h('rect', { key: 'a', x: 8.4, y: 8.4, width: 11.2, height: 11.2, rx: 2 }),
      h('path', { key: 'b', d: 'M15.6 8.4V5.6c0-.6-.5-1.2-1.2-1.2H5.6c-.6 0-1.2.5-1.2 1.2v8.8c0 .6.5 1.2 1.2 1.2h2.8' }),
    ], size)

    // ------------------------------------------------------------------ css ---

    const MENU_CSS = `
.dsa-menu-root { position: fixed; z-index: 2147483000; }
.dsa-menu {
  min-width: 244px; max-width: 360px;
  background: var(--dsw-alias-bg-overlay);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px; padding: 4px;
  box-shadow: var(--dsw-shadow-lv2, 0 8px 24px rgba(0, 0, 0, .12));
  display: flex; flex-direction: column; gap: 1px;
  animation: dsa-menu-in 120ms ease-out;
}
@keyframes dsa-menu-in { from { opacity: 0; transform: translateY(-4px) } to { opacity: 1; transform: none } }
.dsa-menu-search { margin: 4px; padding: 6px 8px; color: inherit; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; font: inherit; }
.dsa-menu-body { max-height: min(60vh, 198px); overflow-y: auto; display: flex; flex-direction: column; gap: 1px; }
.dsa-menu-label { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); padding: 4px 10px 2px; }
.dsa-menu-item {
  display: flex; align-items: center; gap: 8px; width: 100%;
  height: 32px; padding: 0 10px; border: 0; border-radius: 6px;
  background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; text-align: left; cursor: pointer;
}
.dsa-menu-item:hover, .dsa-menu-item[data-active="true"] { background: var(--dsw-alias-bg-layer-2) }
.dsa-menu-item:disabled { color: var(--dsw-alias-label-secondary); cursor: default }
.dsa-menu-item:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px }
.dsa-menu-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.dsa-menu-path { flex: 0 1 auto; max-width: 132px; font-size: 12px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.dsa-menu-check { flex: none; color: var(--dsw-alias-brand-primary); display: flex }
.dsa-menu-sep { height: 1px; background: var(--dsw-alias-border-l1); margin: 3px 6px }
.dsa-menu-error { display: flex; align-items: baseline; gap: 8px; padding: 3px 10px 5px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-error-primary) }
.dsa-menu-retry { border: 0; background: none; padding: 0; font: inherit; font-size: 12px; color: var(--dsw-alias-brand-primary); cursor: pointer }
`

    const PAGE_CSS = `
.dsa-section { display: flex; flex-direction: column; gap: 14px; max-width: 760px; color: var(--dsw-alias-label-primary) }
.dsa-section-title { margin: 0; font-size: 18px; line-height: 26px; font-weight: 600; color: var(--dsw-alias-label-primary) }
.dsa-section-intro { margin: -6px 0 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-tertiary) }
.dsa-page { display: flex; flex-direction: column; gap: 16px; padding: 2px 0 8px; max-width: 760px; }
.dsa-card {
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-xl, 12px); padding: 16px;
  display: flex; flex-direction: column; gap: 12px;
}
.dsa-card-head { display: flex; align-items: center; gap: 8px }
.dsa-card-title { font-size: 15px; font-weight: 600; color: var(--dsw-alias-label-primary) }
.dsa-card-desc { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary) }
.dsa-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap }
.dsa-grow { flex: 1 1 auto; min-width: 0 }
.dsa-input {
  height: 32px; padding: 0 10px; box-sizing: border-box; min-width: 0;
  border-radius: 6px; border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; outline: none;
}
.dsa-input::placeholder { color: var(--dsw-alias-label-secondary) }
.dsa-input:focus-visible { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, transparent) }
.dsa-input[data-invalid="true"] { border-color: var(--dsw-alias-state-error-primary) }
.dsa-input-num { width: 74px; text-align: right; font-variant-numeric: tabular-nums }
.dsa-btn {
  display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px;
  border-radius: 6px; border: 1px solid var(--dsw-alias-border-l1);
  background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; cursor: pointer; white-space: nowrap;
}
.dsa-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2) }
.dsa-btn:disabled { opacity: .45; cursor: default }
.dsa-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px }
.dsa-btn[data-tone="primary"] {
  color: var(--dsw-alias-brand-primary);
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 42%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent);
}
.dsa-btn[data-tone="danger"] {
  color: var(--dsw-alias-state-error-primary);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 38%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent);
}
.dsa-btn[data-size="sm"] { height: 24px; font-size: 12px; padding: 0 8px }
.dsa-icon-btn {
  display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px;
  border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; padding: 0;
}
.dsa-icon-btn:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary) }
.dsa-icon-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px }
.dsa-tag {
  display: inline-flex; align-items: center; gap: 4px; height: 18px; padding: 0 6px;
  border-radius: 4px; font-size: 11px; line-height: 18px; white-space: nowrap;
  background: color-mix(in srgb, var(--dsw-alias-state-idle-primary) 12%, transparent);
  color: var(--dsw-alias-state-idle-primary);
}
.dsa-tag[data-tone="success"] { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent); color: var(--dsw-alias-state-success-primary) }
.dsa-tag[data-tone="warn"] { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent); color: var(--dsw-alias-state-warn-primary) }
.dsa-tag[data-tone="muted"] { background: color-mix(in srgb, var(--dsw-alias-label-secondary) 12%, transparent); color: var(--dsw-alias-label-secondary) }
.dsa-switch {
  position: relative; flex: none; width: 36px; height: 20px; padding: 0; border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2);
  cursor: pointer; transition: background 120ms ease, border-color 120ms ease;
}
.dsa-switch::after {
  content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%;
  background: var(--dsw-alias-bg-overlay); box-shadow: var(--dsw-shadow-lv1, 0 1px 2px rgba(0, 0, 0, .28));
  transition: transform 120ms ease;
}
.dsa-switch[aria-checked="true"] { background: var(--dsw-alias-brand-primary); border-color: transparent }
.dsa-switch[aria-checked="true"]::after { transform: translateX(16px) }
.dsa-switch:disabled { opacity: .45; cursor: default }
.dsa-switch:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px }
.dsa-feature { display: flex; align-items: flex-start; gap: 12px; padding: 10px 0; border-top: 1px solid var(--dsw-alias-border-l1) }
.dsa-feature:first-of-type { border-top: 0; padding-top: 0 }
.dsa-feature-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px }
.dsa-feature-title { font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary) }
.dsa-feature-desc { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary) }
.dsa-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap }
.dsa-search { display: flex; align-items: center; gap: 6px; flex: 1 1 220px; min-width: 180px; height: 32px; padding: 0 10px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-secondary) }
.dsa-search input { flex: 1 1 auto; min-width: 0; border: 0; outline: none; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px }
.dsa-search:focus-within { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, transparent) }
.dsa-segment { display: inline-flex; padding: 2px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1) }
.dsa-segment button {
  height: 24px; padding: 0 8px; border: 0; border-radius: 6px; background: transparent;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; cursor: pointer; white-space: nowrap;
}
.dsa-segment button[data-on="true"] { background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-shadow-lv1, 0 1px 2px rgba(0, 0, 0, .12)) }
.dsa-segment button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -1px }
.dsa-select {
  height: 32px; padding: 0 8px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; cursor: pointer;
}
.dsa-list {
  display: flex; flex-direction: column; gap: 2px;
  max-height: min(46vh, 380px);
  overflow-y: auto;
  padding: 0;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 55%, transparent);
  scrollbar-width: thin;
  scrollbar-color: var(--dsw-alias-border-l2) transparent;
}
.dsa-list:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px }
.dsa-list::-webkit-scrollbar { width: 8px; height: 8px }
.dsa-list::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--dsw-alias-label-secondary) 28%, transparent);
  border: 2px solid transparent; border-radius: 999px; background-clip: padding-box;
}
.dsa-list::-webkit-scrollbar-track { background: transparent }
.dsa-list-tools {
  position: sticky; top: 0; z-index: 2;
  display: flex; align-items: center; gap: 10px;
  padding: 6px 10px;
  background: var(--dsw-alias-bg-layer-1);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px 10px 0 0;
  font-size: 12px; color: var(--dsw-alias-label-secondary);
}
.dsa-check-all { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; color: var(--dsw-alias-label-secondary); font-size: 12px }
.dsa-group-label { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); padding: 10px 10px 4px }
.dsa-item-row {
  display: flex; align-items: flex-start; gap: 8px; padding: 7px 10px;
  border-radius: 8px; color: var(--dsw-alias-label-primary);
}
.dsa-item-row:hover { background: var(--dsw-alias-bg-layer-2) }
.dsa-item-row[data-selected="true"] { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent) }
.dsa-check { width: 14px; height: 14px; margin: 3px 0 0; accent-color: var(--dsw-alias-brand-primary); flex: none; cursor: pointer }
.dsa-item-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px }
.dsa-item-top { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap }
.dsa-item-title { flex: 1 1 160px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 18px }
.dsa-item-pin { display: inline-flex; flex: none; color: var(--dsw-alias-label-secondary) }
.dsa-item-meta { display: flex; align-items: center; gap: 6px; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-secondary); min-width: 0 }
.dsa-item-id { font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace) }
.dsa-item-sep { opacity: .55 }
.dsa-item-actions { flex: none; display: flex; align-items: center; margin-top: -2px }
.dsa-empty { padding: 18px 8px; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); text-align: center }
.dsa-bulk {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 8px 10px; border-radius: 8px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 26%, transparent);
  font-size: 12px; color: var(--dsw-alias-label-primary);
}
.dsa-error { font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-error-primary) }
.dsa-note { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary) }
.dsa-notes { display: flex; flex-direction: column; gap: 2px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary) }
.dsa-details { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 10px }
.dsa-details summary { cursor: pointer; font-size: 12px; color: var(--dsw-alias-label-secondary); list-style: none }
.dsa-details summary::-webkit-details-marker { display: none }
.dsa-details[open] summary { margin-bottom: 8px }
.dsa-facts { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary) }
.dsa-facts b { color: var(--dsw-alias-label-primary); font-weight: 500 }
.dsa-toast {
  position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%);
  z-index: 2147483200; max-width: min(560px, calc(100vw - 48px));
  display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 8px;
  background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l1);
  font-size: 12px; color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-shadow-lv2, 0 6px 18px rgba(0, 0, 0, .18));
  animation: dsa-menu-in 120ms ease-out;
}
.dsa-overlay { position: fixed; inset: 0; z-index: 2147483100; background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, .28)); display: flex; align-items: center; justify-content: center; padding: 24px }
.dsa-dialog {
  width: min(420px, 100%); border-radius: 12px; padding: 18px;
  background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l1);
  box-shadow: var(--dsw-shadow-lv2, 0 24px 60px rgba(0, 0, 0, .28)); display: flex; flex-direction: column; gap: 10px;
}
.dsa-dialog-title { font-size: 15px; font-weight: 600; color: var(--dsw-alias-label-primary) }
.dsa-dialog-body { font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary) }
.dsa-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px }
.dsa-pop {
  position: fixed; z-index: 2147483000; min-width: 180px; padding: 4px;
  background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px; box-shadow: 0 8px 24px rgba(0, 0, 0, .12);
  display: flex; flex-direction: column; gap: 1px; animation: dsa-menu-in 120ms ease-out;
}
.dsa-pop-item {
  display: flex; align-items: center; gap: 8px; height: 30px; padding: 0 10px;
  border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; text-align: left; width: 100%; cursor: pointer;
}
.dsa-pop-item:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2) }
.dsa-pop-item:disabled { color: var(--dsw-alias-label-secondary); cursor: default }
.dsa-pop-item[data-tone="danger"] { color: var(--dsw-alias-state-error-primary) }
.dsa-pop-item:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px }
@media (max-width: 640px) {
  .dsa-item-id, .dsa-item-sep { display: none }
  .dsa-toolbar { align-items: stretch }
  .dsa-search { flex-basis: 100% }
}
`

    // ---------------------------------------------------------------- atoms ---

    /**
     * A short semantic label chip.
     * @param props - `tone` and children.
     * @returns the chip.
     */
    function Tag({ tone, children }) {
      return h('span', { className: 'dsa-tag', 'data-tone': tone ?? 'idle' }, children)
    }

    /**
     * One switch row, keyboard and screen-reader complete.
     * @param props - `checked`, `disabled`, `onChange`, `label`.
     * @returns the switch button.
     */
    function Switch({ checked, disabled, onChange, label }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked === true,
        'aria-label': label,
        className: 'dsa-switch',
        disabled: disabled === true,
        onClick: () => { if (!disabled) onChange(checked !== true) },
      })
    }

    /**
     * A modal confirmation/input dialog with Escape handling.
     * @param props - `title`, `body`, `confirmLabel`, `tone`, `onCancel`, `onConfirm`, `children`, `busy`.
     * @returns the dialog, or null.
     */
    function Dialog({ title, body, confirmLabel, tone, onCancel, onConfirm, children, busy, confirmDisabled }) {
      const dialogRef = useRef(null)
      const confirmRef = useRef(null)
      const cancelRef = useRef(null)
      const cancelLatest = useRef(onCancel)
      cancelLatest.current = () => { if (!busy) onCancel() }
      useEffect(() => {
        const previous = document.activeElement
        const element = dialogRef.current
        const focusables = () => [...(element?.querySelectorAll('button, input, textarea, select, [href], [tabindex]:not([tabindex="-1"])') ?? [])]
          .filter(node => node.disabled !== true)
        // A field to fill wins over the buttons; a destructive dialog never
        // starts on its own confirm button.
        const field = element?.querySelector('input, textarea')
        if (field !== undefined && field !== null) field.focus()
        else if (tone === 'danger') cancelRef.current?.focus()
        else confirmRef.current?.focus()
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            cancelLatest.current()
            return
          }
          if (event.key !== 'Tab') return
          const items = focusables()
          if (items.length === 0) return
          const index = items.indexOf(document.activeElement)
          const next = event.shiftKey
            ? (index <= 0 ? items.length - 1 : index - 1)
            : (index === items.length - 1 || index < 0 ? 0 : index + 1)
          event.preventDefault()
          items[next]?.focus()
        }
        document.addEventListener('keydown', onKey, true)
        return () => {
          document.removeEventListener('keydown', onKey, true)
          if (previous !== null && previous !== undefined && typeof previous.focus === 'function') previous.focus()
        }
        // Mount-only: the owner recreates its callbacks on every render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])
      return ReactDOM.createPortal(h(React.Fragment, null,
        h('style', { key: 'style' }, PAGE_CSS),
        h('div', {
          key: 'overlay',
          className: 'dsa-overlay',
          onPointerDown: (event) => { if (event.target === event.currentTarget) cancelLatest.current() },
        }, h('div', {
          ref: dialogRef,
          className: 'dsa-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': title,
        },
        h('div', { className: 'dsa-dialog-title' }, title),
        body === undefined ? null : h('div', { className: 'dsa-dialog-body' }, body),
        children ?? null,
        h('div', { className: 'dsa-dialog-actions' },
          h('button', { ref: cancelRef, type: 'button', className: 'dsa-btn', disabled: busy === true, onClick: () => cancelLatest.current() }, RUNTIME.t('dialog.cancel')),
          h('button', {
            ref: confirmRef,
            type: 'button',
            className: 'dsa-btn',
            'data-tone': tone ?? 'primary',
            disabled: busy === true || confirmDisabled === true,
            onClick: () => { if (!busy && !confirmDisabled) onConfirm() },
          }, confirmLabel),
        ),
        )),
      ), document.body)
    }

    /**
     * Position a popover against the chip, flipping above when the viewport is
     * short and clamping horizontally. Tracks scroll and resize.
     * @param anchor - anchor element (may be null).
     * @param open - whether the popover is open.
     * @param estimatedHeight - first-paint height estimate.
     * @param width - popover width.
     * @param onClose - called when the anchor leaves the viewport.
     * @returns `{top, left}` or null.
     */
    function useAnchoredBox(anchor, open, estimatedHeight, width, onClose) {
      const [box, setBox] = useState(null)
      useEffect(() => {
        if (!open || !anchor) {
          setBox(null)
          return undefined
        }
        const update = () => {
          const rect = anchor.getBoundingClientRect()
          if (rect.bottom < 4 || rect.top > window.innerHeight - 4 || rect.right < 4 || rect.left > window.innerWidth - 4) {
            setBox(null)
            onClose()
            return
          }
          const viewportWidth = window.innerWidth
          const viewportHeight = window.innerHeight
          const below = rect.bottom + 6
          const top = below + estimatedHeight > viewportHeight - 8
            ? Math.max(8, rect.top - 6 - estimatedHeight)
            : below
          const left = Math.max(8, Math.min(rect.left, viewportWidth - 8 - width))
          setBox({ top, left })
        }
        update()
        window.addEventListener('resize', update)
        window.addEventListener('scroll', update, true)
        return () => {
          window.removeEventListener('resize', update)
          window.removeEventListener('scroll', update, true)
        }
      }, [anchor, open, estimatedHeight, width, onClose])
      return box
    }

    /** Shortest trailing path that distinguishes workspace rows with matching labels. */
    function distinguishingSuffixes(rows) {
      const groups = new Map()
      for (const row of rows) {
        const key = String(row.title || baseName(row.path) || '').toLowerCase()
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(row)
      }
      const suffixes = new Map()
      for (const group of groups.values()) {
        if (group.length < 2) continue
        const segments = new Map(group.map(row => [row.id, trimPath(row.path).split('/').filter(Boolean)]))
        for (const row of group) {
          const parts = segments.get(row.id) ?? []
          const others = group.filter(other => other !== row)
          let depth = 1
          let suffix = parts.slice(-depth).join('/')
          while (depth < parts.length && others.some(other => (segments.get(other.id) ?? []).slice(-depth).join('/') === suffix)) {
            depth += 1
            suffix = parts.slice(-depth).join('/')
          }
          suffixes.set(row.id, `…/${suffix}`)
        }
      }
      return suffixes
    }

    // The directory-flow holes belong to DSH's picker. Both shipped occupants expose
    // the same root component and injected backend methods, including the desktop bridge.
    const DIRECTORY_FLOW = 'workspace.picker.directoryFlow'

    function useDirectoryChooser() {
      const slots = RUNTIME.ctx?.slots
      const subscribe = useCallback(listener => slots?.subscribe?.(DIRECTORY_FLOW, listener) ?? noopUnsubscribe, [slots])
      const snapshot = useCallback(() => (slots?.entriesOfSlot?.(DIRECTORY_FLOW) ?? slots?.entries?.(DIRECTORY_FLOW))?.[0] ?? null, [slots])
      const provider = useSyncExternalStore(subscribe, snapshot, snapshot)
      const injected = useMemo(() => provider?.inject?.() ?? {}, [provider])
      const [active, setActive] = useState(null)
      const pending = useRef(null)
      useEffect(() => () => {
        // A provider can unload independently while its native dialog is pending.
        pending.current?.finish(null, undefined, false)
      }, [provider])
      const choose = useCallback(signal => {
        if (!provider?.component || pending.current || signal?.aborted) return Promise.resolve(null)
        return new Promise((resolve, reject) => {
          const cancel = () => request.finish(null)
          const request = { provider, finish(path, error, render = true) {
            if (pending.current !== request) return
            pending.current = null
            signal?.removeEventListener('abort', cancel)
            if (render) setActive(null)
            if (error !== undefined) reject(new Error(String(error)))
            else resolve(path)
          } }
          pending.current = request
          signal?.addEventListener('abort', cancel, { once: true })
          setActive(request)
        })
      }, [provider])
      const element = active && active === pending.current && active.provider === provider ? h(provider.component, {
        ...injected, open: true, busy: false, onPicked: path => active.finish(path),
        onCancel: () => active.finish(null), onError: message => active.finish(null, message),
      }) : null
      return { available: Boolean(provider?.component), choose, element }
    }

    const SEARCH_FOLD = { ø: 'o', ł: 'l', đ: 'd', ð: 'd', ı: 'i', ħ: 'h', ŧ: 't' }
    function foldSearchText(text) {
      return String(text).normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFKC').toLowerCase()
        .replace(/[øłđðıħŧ]/gu, char => SEARCH_FOLD[char])
    }

    function fuzzyTitleScore(words, term) {
      let best = 0
      const letters = Array.from(term)
      for (let i = 0; i < words.length; i++) {
        if (!words[i].startsWith(letters[0])) continue
        const tail = Array.from(words.slice(i).join(''))
        let matched = 0
        for (let end = 0; end < tail.length; end++) {
          if (tail[end] !== letters[matched]) continue
          if (++matched === letters.length) {
            best = Math.max(best, 2 + Math.min(0.99, letters.length / (end + 1)))
            break
          }
        }
      }
      return best
    }

    // Match every term, summing DSH's prefix, substring, fuzzy-name and path tiers.
    function searchWorkspaces(rows, query) {
      const terms = foldSearchText(query).trim().split(/\s+/u).filter(Boolean)
      if (!terms.length) return rows
      const matches = []
      for (const row of rows) {
        const title = foldSearchText(row.title)
        const path = foldSearchText(row.path)
        const boundaries = row.title.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
          .replace(/([\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}])/gu, ' $1')
        const words = foldSearchText(boundaries).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
        let score = 0
        for (const term of terms) {
          let hit = title.startsWith(term) ? 4 : title.includes(term) ? 3 : fuzzyTitleScore(words, term)
          if (!hit && path.includes(term)) hit = 1
          if (!hit) { score = 0; break }
          score += hit
        }
        if (score) matches.push({ row, score })
      }
      return matches.sort((a, b) => b.score - a.score).map(match => match.row)
    }

    function WorkspaceMenu(props) {
      const { open, anchorRef, selectedId, onPick, onClose } = props
      const [t, locale] = useT()
      const workspaceT = useMemo(() => RUNTIME.ctx?.locale?.bind?.('workspace'), [locale])
      const { status, statusError } = useStore()
      const hostDown = statusError != null
      const directory = useDirectoryChooser()
      const items = props.useWorkspaces(state => state.items)
      const phase = props.useWorkspaces(state => state.phase)
      const [query, setQuery] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [activeIndex, setActiveIndex] = useState(0)
      const [anchorEl, setAnchorEl] = useState(null)
      const busyRef = useRef(false)
      const retry = useRef(null)
      const ownedIntent = useRef(null)
      const menuRef = useRef(null)
      const searchRef = useRef(null)
      const rows = useMemo(() => {
        const list = items.filter(workspace => !isScratchWorkspace(workspace.workspaceId)).map(workspace => ({
          kind: 'workspace', id: String(workspace.workspaceId), path: workspace.path,
          title: workspace.title === 'default-workspace' ? (workspaceT?.('workspace.defaultName') ?? workspace.title) : (workspace.title || baseName(workspace.path)),
        }))
        const suffixes = distinguishingSuffixes(list)
        return list.map(row => ({ ...row, suffix: suffixes.get(row.id) }))
      }, [items, status, workspaceT, locale])
      const searchable = rows.length > 1
      const matches = useMemo(() => searchWorkspaces(rows, searchable ? query : ''), [rows, searchable, query])
      const add = { kind: 'add', id: '::add' }
      const scratch = { kind: 'scratch', id: '::scratch' }
      const canAdd = directory.available && typeof RUNTIME.ctx?.get?.('workspaces')?.create === 'function'
      const canStart = !hostDown && !!status && typeof RUNTIME.ctx?.get?.('uiWorkspace')?.openSession === 'function'
      const filtering = searchable && query.trim() !== ''
      const enabled = [...matches, ...(canAdd ? [add] : []), ...(canStart ? [scratch] : [])]
      const activeRow = enabled[Math.min(activeIndex, enabled.length - 1)]
      useEffect(() => {
        if (open && activeRow) document.getElementById?.(`dsa-menu-item-${activeRow.id}`)?.scrollIntoView?.({ block: 'nearest' })
      }, [open, activeRow?.id])
      const estimatedHeight = 60 + (Math.min(matches.length, 6) + Number(canAdd) + Number(searchable)) * 33 + (error ? 28 : 0)
      const box = useAnchoredBox(anchorEl, open === true, estimatedHeight, 336, onClose)

      useEffect(() => {
        setAnchorEl(open ? (anchorRef?.current ?? null) : null)
        if (!open) return undefined
        setQuery('')
        setActiveIndex(0)
        setError(null)
        setBusy(false)
        busyRef.current = false
        retry.current = null
        return () => {
          ownedIntent.current?.cancel()
          ownedIntent.current = null
          busyRef.current = false
        }
      }, [open, anchorRef])
      useEffect(() => {
        if (!open || !anchorEl) return undefined
        const timer = setTimeout(() => {
          const touch = window.matchMedia?.('(pointer: coarse)')?.matches
          const target = searchable && !touch ? searchRef.current : menuRef.current
          target?.focus?.()
        }, 0)
        return () => clearTimeout(timer)
      }, [open, anchorEl, searchable])
      useEffect(() => {
        if (!open) return undefined
        const outside = event => {
          if (busyRef.current || menuRef.current?.contains(event.target) || anchorRef?.current?.contains?.(event.target)) return
          onClose()
        }
        document.addEventListener('pointerdown', outside, true)
        return () => document.removeEventListener('pointerdown', outside, true)
      }, [open, anchorRef, onClose])

      const choose = async (row, receipt) => {
        if (!row || busyRef.current) return
        if (row.kind === 'scratch' && (!canStart || store.get().statusError != null)) return
        if (row.kind === 'add' && !canAdd) return
        if (row.kind === 'workspace') {
          RUNTIME.cancelNavigation?.()
          void RUNTIME.rememberPick('workspace')
          onClose()
          onPick(row.id)
          return
        }
        const intent = RUNTIME.beginNavigation()
        ownedIntent.current = intent
        const requestKey = receipt ?? requestId()
        busyRef.current = true
        setBusy(true)
        setError(null)
        try {
          if (row.kind === 'add') {
            const path = await directory.choose(intent.signal)
            if (!path || intent.signal.aborted) return
            const view = await RUNTIME.ctx.get('workspaces').create({ path })
            if (intent.signal.aborted) return
            void RUNTIME.rememberPick('workspace')
            onClose()
            onPick(String(view.workspaceId))
          } else {
            const result = await RUNTIME.startScratch(locale, requestKey, intent)
            if (result && ownedIntent.current === intent) onClose()
          }
        } catch (cause) {
          if (!intent.signal.aborted && ownedIntent.current === intent) {
            retry.current = { row, receipt: requestKey }
            setError(messageOf(cause))
          }
        } finally {
          intent.finish()
          if (ownedIntent.current === intent) {
            ownedIntent.current = null
            busyRef.current = false
            setBusy(false)
          }
        }
      }
      useEffect(() => {
        if (!open) return undefined
        const onKey = event => {
          if (busyRef.current || event.isComposing) return
          if (event.target?.closest?.('.dsa-menu-retry')) return
          const inSearch = event.target === searchRef.current && !!searchRef.current
          if (event.key === 'Escape' || event.key === 'Tab') {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); anchorRef?.current?.focus?.() }
            onClose()
            return
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            // A query without matches cannot run a footer command by accident.
            if (!inSearch || !filtering || matches.length) void choose(activeRow)
            return
          }
          if (!enabled.length) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const step = event.key === 'ArrowDown' ? 1 : -1
            setActiveIndex(index => (Math.min(index, enabled.length - 1) + step + enabled.length) % enabled.length)
          } else if (!inSearch && (event.key === 'Home' || event.key === 'End')) {
            event.preventDefault()
            setActiveIndex(event.key === 'Home' ? 0 : enabled.length - 1)
          }
        }
        document.addEventListener('keydown', onKey, true)
        return () => document.removeEventListener('keydown', onKey, true)
      }, [open, activeRow, enabled.length, filtering, matches.length, choose, onClose, anchorRef])

      if (!open || !box) return directory.element
      const button = (row, label, icon, trailing, disabled = false) => {
        const index = enabled.findIndex(item => item.id === row.id)
        return h('button', {
          key: row.id, id: `dsa-menu-item-${row.id}`, type: 'button', role: 'menuitem', className: 'dsa-menu-item',
          title: row.path ?? (disabled && hostDown ? t('menu.hostDown') : undefined), disabled: busy || disabled,
          'data-active': activeRow?.id === row.id ? 'true' : undefined,
          onPointerEnter: () => { if (index >= 0) setActiveIndex(index) }, onClick: () => { void choose(row) },
        }, h(icon, { size: 16 }), h('span', { className: 'dsa-menu-title' }, label), trailing)
      }
      const searchLabel = workspaceT?.('picker.search') ?? t('menu.search')
      const popup = h('div', { className: 'dsa-menu-root', style: { top: box.top, left: box.left } },
        h('div', { ref: menuRef, tabIndex: -1, className: 'dsa-menu', role: 'menu', 'aria-label': t('menu.section'),
          'aria-activedescendant': activeRow ? `dsa-menu-item-${activeRow.id}` : undefined, style: { width: 'min(336px, calc(100vw - 16px))' } },
          h('div', { className: 'dsa-menu-label' }, t('menu.section')),
          searchable ? h('input', { ref: searchRef, type: 'search', className: 'dsa-menu-search', value: query,
            placeholder: searchLabel, 'aria-label': searchLabel, onChange: event => { setQuery(event.target.value); setActiveIndex(0) } }) : null,
          h('div', { className: 'dsa-menu-body' }, ...matches.map(row => button(row, row.title, IconFolder, h(React.Fragment, null,
            row.suffix ? h('span', { className: 'dsa-menu-path' }, row.suffix) : null,
            String(selectedId) === row.id ? h(IconCheck, { size: 16 }) : null)))),
            !matches.length ? h('div', { className: 'dsa-menu-label' }, phase !== 'ready' ? t('menu.loading') : filtering ? (workspaceT?.('picker.noResults') ?? t('menu.noResults')) : t('menu.empty')) : null,
          h('div', { className: 'dsa-menu-sep' }),
          canAdd ? button(add, t('menu.add'), IconPlus) : null,
          button(scratch, busy && !directory.element ? t('menu.preparing') : t('menu.scratch'), IconSpark,
            canStart && status.root ? h('span', { className: 'dsa-menu-path' }, shortPath(status.root, status.home)) : null, !canStart),
          hostDown ? h('div', { className: 'dsa-menu-error' }, t('menu.hostDown')) : null,
          error ? h('div', { className: 'dsa-menu-error' }, error, h('button', { type: 'button', className: 'dsa-menu-retry',
            disabled: busy || (retry.current?.row.kind === 'scratch' && !canStart), onClick: () => void choose(retry.current?.row, retry.current?.receipt) }, t('menu.retry'))) : null,
        ))
      return h(React.Fragment, null, directory.element, directory.element ? null : ReactDOM.createPortal(
        h(React.Fragment, null, h('style', null, MENU_CSS), popup), document.body))
    }

    /**
     * Wait until the client workspace list shows the given session, so the hero
     * chip resolves its title on the first render after navigation.
     * @param sessionId - session that must appear in a workspace account.
     * @param timeoutMs - upper bound.
     * @returns resolution once seen or timed out.
     */
    function waitForWorkspace(sessionId, signal, timeoutMs = 2500) {
      const list = RUNTIME.ctx?.get?.('workspaces')?.list
      if (!list || signal.aborted) return Promise.resolve()
      return new Promise(resolve => {
        let unsubscribe
        let timer
        let done = false
        const finish = () => {
          if (done) return
          done = true
          clearTimeout(timer)
          unsubscribe?.()
          signal.removeEventListener('abort', finish)
          resolve()
        }
        const check = () => {
          if (list.getSnapshot()?.items?.some(item => item.sessionIds?.includes(sessionId))) finish()
        }
        signal.addEventListener('abort', finish, { once: true })
        timer = setTimeout(finish, timeoutMs)
        unsubscribe = list.subscribe(check)
        if (done) unsubscribe?.()
        else check()
      })
    }

    // ------------------------------------------------- remember last choice ---

    /**
     * Whether one workspace id is a temporary scratch registration.
     * @param workspaceId - workspace id passed to New Session.
     * @returns true when that workspace's folder is a scratch folder.
     */
    function isScratchWorkspace(workspaceId) {
      return (store.get().status?.staged ?? []).some(entry => String(entry.workspaceId) === String(workspaceId))
        || RUNTIME.preparedWorkspaces?.has(String(workspaceId)) === true
    }

    /**
     * Wrap the shared New Session action (sidebar button, titlebar button, ⌘N)
     * so the last choice survives into the next conversation. Only a plain
     * request — no draft options — is intercepted, and an explicit real
     * workspace always keeps DSH's "current workspace" order; a scratch
     * workspace id becomes a fresh conversation so two conversations never
     * share one folder. Any failure falls back to DSH's own order.
     * @param navigation - the `uiWorkspace` service.
     * @returns a disposer restoring the original method.
     */
    function installNewSessionDefault(navigation) {
      const original = navigation?.startSession
      if (typeof original !== 'function') return noopUnsubscribe
      const descriptor = Object.getOwnPropertyDescriptor(navigation, 'startSession')
      let starting = null
      const wrapped = function startSession(workspaceId, options) {
        const { status, statusError } = store.get()
        const explicit = workspaceId != null
        const scratch = explicit && isScratchWorkspace(workspaceId)
        const native = () => {
          RUNTIME.cancelNavigation?.()
          if (explicit && !scratch && !statusError) void RUNTIME.rememberPick('workspace')
          return original.call(this, workspaceId, options)
        }
        if (!status || statusError || options !== undefined || status.config?.pickerEntry === false
          || status.config?.rememberPick === false || (explicit && !scratch)) return native()
        const current = currentWorkspace()
        if (!explicit && (current ? !current.scratch : status.lastPick !== 'scratch')) return native()
        if (starting && !starting.signal.aborted) return
        const intent = RUNTIME.beginNavigation()
        starting = intent
        const locale = RUNTIME.ctx?.locale?.getSnapshot?.()?.active ?? 'en'
        void RUNTIME.startScratch(locale, requestId(), intent).catch(error => {
          if (!intent.signal.aborted) {
            console.warn('session-autospace: scratch start failed, using the normal New Session:', error)
            original.call(navigation)
          }
        }).finally(() => {
          intent.finish()
          if (starting === intent) starting = null
        })
      }
      try { navigation.startSession = wrapped } catch { return noopUnsubscribe }
      return () => {
        starting?.cancel()
        if (Object.getOwnPropertyDescriptor(navigation, 'startSession')?.value !== wrapped) return
        if (descriptor) Object.defineProperty(navigation, 'startSession', descriptor)
        else delete navigation.startSession
      }
    }

    // ------------------------------------------------------------ page atoms ---

    /**
     * One settings card.
     * @param props - `title`, `description`, `actions`, children.
     * @returns the card.
     */
    function Card({ title, description, actions, children }) {
      return h('section', { className: 'dsa-card' },
        h('div', { className: 'dsa-card-head' },
          h('div', { className: 'dsa-card-title dsa-grow' }, title),
          actions ?? null,
        ),
        description === undefined ? null : h('div', { className: 'dsa-card-desc' }, description),
        children,
      )
    }

    /**
     * One switch row inside the Features card.
     * @param props - `title`, `description`, `checked`, `disabled`, `onChange`.
     * @returns the row.
     */
    function FeatureRow({ title, description, checked, disabled, onChange }) {
      return h('div', { className: 'dsa-feature' },
        h('div', { className: 'dsa-feature-main' },
          h('div', { className: 'dsa-feature-title' }, title),
          h('div', { className: 'dsa-feature-desc' }, description),
        ),
        h(Switch, { checked, disabled, onChange, label: title }),
      )
    }

    // -------------------------------------------------------- scratch manager ---

    /**
     * Join the client session list with the Host folder inventory.
     * @param sessions - client session list state.
     * @param workspacesState - client workspace snapshot.
     * @param inventory - Host folder facts.
     * @returns rows sorted by updated time.
     */
    function buildRows(sessions, workspacesState, inventory, root) {
      const archived = new Set((workspacesState?.archivedSessionIds ?? []).map(String))
      const pinned = new Set((workspacesState?.pinnedSessionIds ?? []).map(String))
      if (!inventory || !root || trimPath(inventory.root) !== trimPath(root)) return []
      const managed = Array.isArray(inventory.managedSessionIds) ? new Set(inventory.managedSessionIds) : null
      const folders = new Map((inventory.folders ?? []).map(folder => [String(folder.id), folder]))
      const byId = sessions?.byId ?? {}
      const ids = Array.isArray(sessions?.ids) ? sessions.ids : Object.keys(byId)
      const rows = []
      for (const id of ids) {
        const summary = byId[id]
        if (summary === undefined) continue
        if (managed ? !managed.has(id) : !isScratchCwd(summary.cwd, root, id)) continue
        const folder = folders.get(String(id))
        rows.push({
          id: String(id),
          title: typeof summary.title === 'string' && summary.title.trim() !== '' ? summary.title : undefined,
          displayTitle: typeof summary.displayTitle === 'string' ? summary.displayTitle : undefined,
          blank: summary.blank === true,
          running: summary.running === true,
          updatedAt: Number(summary.updatedAt) || 0,
          cwd: typeof summary.cwd === 'string' ? summary.cwd : '',
          archived: archived.has(String(id)),
          pinned: pinned.has(String(id)),
          folder,
          exists: folder === undefined ? undefined : folder.exists !== false,
        })
      }
      return rows
    }

    /**
     * Display label for one row, always a string even when the Host has no
     * title yet (a blank conversation, or a session whose title was cleared).
     * @param row - row model.
     * @param t - translator.
     * @returns the label.
     */
    function rowLabel(row, t) {
      if (typeof row.title === 'string' && row.title.trim() !== '') return row.title
      if (row.blank === true) return t('row.new')
      if (typeof row.displayTitle === 'string' && row.displayTitle.trim() !== '') return row.displayTitle
      return t('row.untitled')
    }

    /**
     * Whether one row matches a lower-cased search term.
     * @param row - row model with its label.
     * @param term - lower-cased query.
     * @param t - translator.
     * @returns true when the row matches.
     */
    function rowMatchesQuery(row, term, t) {
      if (term === '') return true
      const haystack = rowLabel(row, t) + '\n' + row.id + '\n' + row.cwd
      return haystack.toLowerCase().includes(term)
    }

    /**
     * Apply one manager filter. Deleted Sessions are archived, so the default
     * Unarchived view must hide them; Archived and Folder missing remain
     * explicit recovery/maintenance views.
     * @param row - manager row.
     * @param filter - selected filter id.
     * @returns whether the row belongs in the filtered list.
     */
    function matchesFilter(row, filter) {
      if (filter === 'unarchived') return row.archived !== true
      if (filter === 'running') return row.running === true && row.archived !== true
      if (filter === 'blank') return row.blank === true && row.archived !== true
      if (filter === 'archived') return row.archived === true
      if (filter === 'missing') return row.exists === false
      return true
    }

    /**
     * One row's action popover.
     * @param props - `anchor`, `row`, `t`, `trashAvailable`, `trashOnDelete`, `onClose`, `onSelect`.
     * @returns the popover.
     */
    function RowMenu({ anchor, row, t, trashAvailable, trashOnDelete, onClose, onSelect }) {
      const popRef = useRef(null)
      const firstRef = useRef(null)
      const closeLatest = useRef(onClose)
      closeLatest.current = onClose
      const box = useAnchoredBox(anchor, true, 236, 204, onClose)
      useEffect(() => {
        const timer = setTimeout(() => { firstRef.current?.focus?.() }, 0)
        const onDown = (event) => {
          if (popRef.current?.contains(event.target)) return
          if (anchor?.contains?.(event.target) === true) return
          closeLatest.current()
        }
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            closeLatest.current()
            anchor?.focus?.()
            return
          }
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          const items = [...(popRef.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') ?? [])]
          if (items.length === 0) return
          event.preventDefault()
          const index = items.indexOf(document.activeElement)
          const next = event.key === 'ArrowDown'
            ? (index === items.length - 1 || index < 0 ? 0 : index + 1)
            : (index <= 0 ? items.length - 1 : index - 1)
          items[next]?.focus()
        }
        document.addEventListener('pointerdown', onDown, true)
        document.addEventListener('keydown', onKey, true)
        return () => {
          clearTimeout(timer)
          document.removeEventListener('pointerdown', onDown, true)
          document.removeEventListener('keydown', onKey, true)
        }
        // Mount-only: the owning page recreates its callbacks on every render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])
      if (box === null) return null
      const missingFolder = row.exists === false
      const keepFolder = trashOnDelete === false || trashAvailable === false
      const trashTitle = trashAvailable === false ? t('trash.unavailable') : undefined
      const items = [
        { id: 'open', label: t('action.open'), icon: IconExternal, disabled: row.archived, title: row.archived ? t('action.openArchived') : undefined },
        { id: 'rename', label: t('action.rename'), icon: IconPencil },
        {
          id: row.pinned ? 'unpin' : 'pin',
          label: row.pinned ? t('action.unpin') : t('action.pin'),
          icon: IconPin,
          disabled: row.archived && !row.pinned,
          title: row.archived && !row.pinned ? t('action.pinArchived') : undefined,
        },
        {
          id: 'archive',
          label: row.archived
            ? t('action.unarchive')
            : row.running ? t('action.archiveRunning') : t('action.archive'),
          icon: IconArchive,
        },
        { id: 'reveal', label: t('action.reveal'), icon: IconReveal, disabled: missingFolder, title: missingFolder ? t('badge.missing') : undefined },
        { id: 'copy', label: t('action.copyPath'), icon: IconCopy },
        {
          id: 'trash',
          label: row.running && !row.archived
            ? t(keepFolder ? 'action.trashKeepRunning' : 'action.trashRunning')
            : t(keepFolder ? 'action.trashKeep' : 'action.trash'),
          icon: IconTrash,
          tone: 'danger',
          title: trashTitle,
        },
      ]
      return ReactDOM.createPortal(h(React.Fragment, null,
        h('style', { key: 'style' }, PAGE_CSS),
        h('div', {
          key: 'pop',
          ref: popRef,
          className: 'dsa-pop',
          role: 'menu',
          style: { top: `${box.top}px`, left: `${box.left}px` },
        }, ...items.map((item, index) => h('button', {
          key: item.id,
          ref: index === 0 ? firstRef : undefined,
          type: 'button',
          role: 'menuitem',
          className: 'dsa-pop-item',
          'data-tone': item.tone,
          disabled: item.disabled === true,
          title: item.title,
          onClick: () => { if (!item.disabled) onSelect(item.id) },
        }, h(item.icon, { size: 16, key: 'i' }), h('span', { key: 'l' }, item.label)))),
      ), document.body)
    }

    /**
     * The Settings section: its own heading plus the page cards. The shell
     * supplies the nav row and the padded scroll column, nothing else.
     * @param props - section owner props (`close`).
     * @returns the section.
     */
    function SettingsSection(props) {
      const [t] = useT()
      return h('div', { className: 'dsa-section' },
        h('h2', { key: 'title', className: 'dsa-section-title' }, t('section.title')),
        h('p', { key: 'intro', className: 'dsa-section-intro' }, t('section.intro')),
        h(SettingsPage, { key: 'page', close: props.close }),
      )
    }

    /**
     * The settings content: working path, feature switches, and the manager.
     * @param props - `close` from the settings shell.
     * @returns the page.
     */
    function SettingsPage({ close }) {
      const [t] = useT()
      const state = useStore()
      const status = state.status
      const inventory = state.inventory
      const ctx = RUNTIME.ctx
      const sessions = useSourceSnapshot(ctx?.sessions?.list, EMPTY_SESSIONS)
      const workspacesState = useSourceSnapshot(ctx?.get?.('workspaces')?.list, EMPTY_WORKSPACES)
      const root = status?.root
      const config = status?.config
      const hostDown = state.statusError !== null
      const trashAvailable = status?.caps?.trash !== false
      const keepFolder = config?.trashOnDelete === false || !trashAvailable
      // Without the workspace registry the manager could not archive, pin, or
      // trash anything; show the rest of the section instead of dead buttons.
      const managerAvailable = status?.caps?.workspaceRegistry !== false
      const managerVisible = Boolean(root && managerAvailable && config?.management !== false)
      const directory = useDirectoryChooser()
      const mounted = useRef(true)
      const generation = RUNTIME.generation
      const editable = useCallback(() => mounted.current && generation === RUNTIME.generation
        && root === store.get().status?.root && canEditConfig(), [generation, root])
      const configDisabled = !editable()

      const [draftRoot, setDraftRoot] = useState(null)
      const pathEditVersion = useRef(0)
      const [pathMessage, setPathMessage] = useState(null)
      const [draftProbe, setDraftProbe] = useState(null)
      const [pathError, setPathError] = useState(null)
      const [hoursDraft, setHoursDraft] = useState(null)
      const [query, setQuery] = useState('')
      const [filter, setFilter] = useState('unarchived')
      const [sort, setSort] = useState('updated')
      const [selected, setSelected] = useState(() => new Set())
      const [currentDialog, setDialog] = useState(null)
      const dialog = currentDialog?.root === root ? currentDialog : null
      const [dialogBusy, setDialogBusy] = useState(false)
      const dialogInFlight = useRef(false)
      const [menuFor, setMenuFor] = useState(null)
      const [maintenanceNote, setMaintenanceNote] = useState(null)
      const [busyAction, setBusyAction] = useState(false)

      useEffect(() => {
        mounted.current = true
        void refreshStatus()
        return () => { mounted.current = false }
      }, [])

      const sizes = sort === 'size'
      const reloadInventory = useCallback((fresh = false) => {
        if (mounted.current && generation === RUNTIME.generation && root === store.get().status?.root
            && managerVisible && document.visibilityState !== 'hidden') {
          void refreshInventory(fresh, sizes)
        }
      }, [generation, managerVisible, root, sizes])

      useEffect(() => {
        if (!managerVisible || hostDown) return undefined
        reloadInventory()
        const visible = () => reloadInventory()
        document.addEventListener('visibilitychange', visible)
        return () => document.removeEventListener('visibilitychange', visible)
      }, [managerVisible, hostDown, root, reloadInventory])

      // The label lives on the row model so search, sorting, and the dialog
      // title all agree, and no path is left undefined for a blank session.
      const rows = useMemo(
        () => buildRows(sessions, workspacesState, inventory, status?.root).map(row => ({ ...row, label: rowLabel(row, t) })),
        [sessions, workspacesState, inventory, status?.root, t],
      )

      // Recheck the latest snapshots at dispatch, including between bulk requests.
      const canManage = useCallback((id, orphan = false) => {
        const live = store.get()
        if (!mounted.current || generation !== RUNTIME.generation || !root || live.status?.root !== root
            || live.statusError || live.inventoryError || live.saving || live.inventory?.root !== root
            || live.status.config?.management === false || live.status.caps?.workspaceRegistry === false) return false
        if (id === undefined) return true
        if (orphan) return live.inventory.orphans?.includes(id) === true
        const summary = ctx?.sessions?.list?.getSnapshot?.()?.byId?.[id]
        if (!summary) return false
        const managed = live.inventory.managedSessionIds
        return Array.isArray(managed) ? managed.includes(id) : isScratchCwd(summary.cwd, root, id)
      }, [ctx, generation, root])
      const managerDisabled = !canManage()
      const menuRow = menuFor?.root === root && !managerDisabled ? rows.find(row => row.id === menuFor.id) : null
      const searchTerm = useDebounced(query.trim().toLowerCase(), 220)

      const visible = useMemo(() => {
        let list = rows
        if (searchTerm !== '') list = list.filter(row => rowMatchesQuery(row, searchTerm, t))
        if (filter !== 'all') list = list.filter(row => matchesFilter(row, filter))
        const sorted = [...list]
        if (sort === 'title') sorted.sort((a, b) => a.label.localeCompare(b.label))
        else if (sort === 'size') sorted.sort((a, b) => (b.folder?.bytes ?? 0) - (a.folder?.bytes ?? 0))
        else sorted.sort((a, b) => b.updatedAt - a.updatedAt)
        return sorted
      }, [rows, searchTerm, filter, sort, t])

      const groups = useMemo(() => groupRows(visible, t), [visible, t])

      const measured = rows.filter(row => Number.isFinite(row.folder?.bytes))
      const totalBytes = measured.reduce((sum, row) => sum + row.folder.bytes, 0)
      const partialSize = rows.some(row => row.exists !== false && (!Number.isFinite(row.folder?.bytes) || row.folder.complete === false))
      const blankCount = useMemo(() => rows.filter(row => row.blank && !row.archived).length, [rows])
      const missingCount = useMemo(() => rows.filter(row => row.exists === false).length, [rows])

      const reclaimHours = config?.autoReclaimHours ?? 24
      const manualHours = reclaimHours > 0 ? reclaimHours : 24
      const thresholdMs = manualHours * 3_600_000
      const reclaimIds = useMemo(
        () => rows.filter(row => row.blank && !row.archived && Date.now() - row.updatedAt > thresholdMs).map(row => row.id).slice(0, MAX_BULK),
        [rows, thresholdMs],
      )
      const orphans = useMemo(() => (inventory?.orphans ?? []).map(String).slice(0, MAX_BULK), [inventory])
      const missingIds = useMemo(() => rows.filter(row => row.exists === false).map(row => row.id).slice(0, MAX_BULK), [rows])

      /**
       * Write one config patch, confirming it landed before reporting success.
       * @param patch - fields to write.
       * @returns true when the Host reports the new values.
       */
      const applyPatch = useCallback(async (patch) => {
        if (!editable()) return false
        const ok = await saveConfig(patch)
        if (ok && editable()) notify(t('toast.done'))
        return ok
      }, [editable, t])

      /** Commit the working-path input. */
      const commitPath = useCallback(async (input = draftRoot ?? config?.workspaceRoot ?? '') => {
        if (!editable()) return
        pathEditVersion.current += 1
        const value = input.trim()
        const absolute = value.startsWith('/') || value.startsWith('~/')
          || /^[a-z]:[\\/]/i.test(value) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(value)
        if (value !== '' && !absolute) {
          setPathError(t('path.invalid'))
          return
        }
        setPathError(null)
        if (value === (config?.workspaceRoot ?? '')) {
          setPathMessage(t('path.saved'))
          return
        }
        setPathMessage(t('path.saving'))
        const landed = await saveConfig({ workspaceRoot: value })
        if (!mounted.current || generation !== RUNTIME.generation) return
        if (landed) {
          setDraftRoot(null)
          setPathMessage(t('path.saved'))
          notify(t('path.saved'))
        } else {
          setPathMessage(null)
          const reason = store.get().configError?.message ?? ''
          setPathError(`${t('path.createFailed')}. ${reason}`.trim())
        }
      }, [config?.workspaceRoot, draftRoot, editable, generation, t])

      /** Pick a directory for the working path. */
      const choosePath = useCallback(async () => {
        if (!editable() || !directory.available) return
        const version = ++pathEditVersion.current
        try {
          const picked = await directory.choose()
          if (picked != null && editable() && version === pathEditVersion.current) {
            setDraftRoot(picked)
            setPathError(null)
            setPathMessage(null)
          }
        } catch (error) {
          if (editable() && version === pathEditVersion.current) setPathError(messageOf(error))
        }
      }, [directory, editable])

      // Probe a candidate the user typed: existence, writability, and whether
      // project instructions above it would apply to every conversation.
      useEffect(() => {
        const value = (draftRoot ?? '').trim()
        if (configDisabled || value === '' || value === (config?.workspaceRoot ?? '')) {
          setDraftProbe(null)
          return undefined
        }
        let cancelled = false
        const timer = setTimeout(() => {
          if (!editable()) return
          void request('/probe', { path: value })
            .then((value) => { if (!cancelled) setDraftProbe(value) })
            .catch((error) => { if (!cancelled) setDraftProbe({ error: messageOf(error) }) })
        }, 350)
        return () => {
          cancelled = true
          clearTimeout(timer)
        }
      }, [draftRoot, config?.workspaceRoot, configDisabled, editable])

      /** Reveal the effective working path in the desktop file manager. */
      const revealRoot = useCallback(async () => {
        try {
          await request('/reveal', { path: status?.root ?? '' })
          notify(t('toast.revealed'))
        } catch (error) {
          notify(messageOf(error))
        }
      }, [status?.root, t])

      /**
       * Flip one feature switch.
       * @param key - config field.
       * @param next - requested value.
       */
      const toggleFeature = useCallback(async (key, next) => {
        if (!editable()) return
        setBusyAction(true)
        await applyPatch({ [key]: next })
        setBusyAction(false)
      }, [applyPatch, editable])

      /** Commit the reclaim threshold. */
      const commitHours = useCallback(async () => {
        if (!editable() || hoursDraft === null) return
        const raw = String(hoursDraft).trim()
        const parsed = raw === '' ? NaN : Number(raw)
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 8760) {
          setHoursDraft(String(config?.autoReclaimHours ?? 24))
          return
        }
        if (Math.round(parsed) === config?.autoReclaimHours) return
        setBusyAction(true)
        if (await applyPatch({ autoReclaimHours: Math.round(parsed) })) setHoursDraft(null)
        setBusyAction(false)
      }, [applyPatch, config?.autoReclaimHours, editable, hoursDraft])

      /** Report what a delete did: archived, folder moved, or folder kept. */
      const reportDelete = useCallback((result) => {
        if (result === undefined) return
        if (result.trashed === true || result.alreadyGone === true) { notify(t('toast.done')); return }
        if (result.activityPending === true) { notify(t('toast.stopPending')); return }
        if (typeof result.trashError === 'string') { notify(t('toast.trashLeft', { reason: result.trashError })); return }
        if (result.kept === true) {
          const message = { shared: 'toast.trashShared', unverified: 'toast.trashUnverified' }[result.reason]
          notify(t(message ?? 'toast.trashSkipped'))
          return
        }
      }, [t])

      const reportMaintenance = useCallback((result) => {
        if (!canManage()) return
        const summary = [t('maintain.result', { changed: result.changed.length, skipped: result.skipped.length })]
        if (result.partial?.length) summary.push(t('maintain.partial', { n: result.partial.length }))
        const first = result.details?.[0]
        if (first?.trashError || first?.message) summary.push(first.trashError || first.message)
        else if (first?.activityPending) summary.push(t('toast.stopPending'))
        setMaintenanceNote(summary.join(' · '))
      }, [canManage, t])

      /** Run one bulk session operation, reporting partial failures. */
      const runBulk = useCallback(async (ids, op, options) => {
        if (!canManage() || ids.length === 0) return
        setBusyAction(true)
        let failed = 0
        const completed = new Set()
        const active = []
        try {
          for (const id of ids) {
            if (!canManage()) return
            if (!canManage(id)) { failed += 1; continue }
            try {
              await RUNTIME.op(id, op, undefined, options)
              completed.add(id)
            } catch (error) {
              if (op === 'archive' && !options?.stop && isSessionRunningError(error)) active.push(id)
              else failed += 1
            }
          }
          if (!canManage()) return
          setSelected(current => new Set([...current].filter(id => !completed.has(id))))
          if (active.length > 0) setDialog({ root, kind: 'bulkArchiveRunning', ids: active })
          if (failed > 0) notify(t('bulk.partial', { failed, total: ids.length }))
          else if (active.length === 0) notify(t('toast.done'))
          void refreshStatus()
        } finally {
          setBusyAction(false)
        }
      }, [canManage, root, t])

      /** Run the open confirmation dialog. */
      const runDialog = useCallback(async () => {
        if (dialog === null || dialogInFlight.current || !canManage(dialog.row?.id)) return
        if (dialog.kind === 'orphans' && store.get().status?.caps?.trash === false) return
        if (dialog.ids && !dialog.ids.every(id => canManage(id, dialog.kind === 'orphans'))) {
          setDialog(null)
          return
        }
        dialogInFlight.current = true
        setDialogBusy(true)
        try {
          if (dialog.kind === 'rename') {
            const title = String(dialog.value ?? '').trim()
            if (title !== '' && title !== dialog.row.title) await RUNTIME.op(dialog.row.id, 'rename', title)
          } else if (dialog.kind === 'trash' || dialog.kind === 'trashRunning') {
            const result = await RUNTIME.trash(dialog.row.id, {
              stop: dialog.kind === 'trashRunning',
              keepFolder: dialog.keepFolder === true,
            })
            if (!canManage()) return
            reportDelete(result)
            if (!result?.trashError && !result?.activityPending) setSelected(current => without(current, dialog.row.id))
          } else if (dialog.kind === 'bulkTrash' || dialog.kind === 'bulkTrashRunning') {
            const stop = dialog.kind === 'bulkTrashRunning'
            const results = []
            const active = []
            for (const id of dialog.ids) {
              if (!canManage()) return
              if (!canManage(id)) { results.push({ id, failed: true }); continue }
              try {
                results.push({ id, value: await RUNTIME.trash(id, { stop, keepFolder: dialog.keepFolder === true }) })
              } catch (error) {
                if (!stop && isSessionRunningError(error)) active.push(id)
                else results.push({ id, failed: true })
              }
            }
            if (!canManage()) return
            const completed = new Set(results.filter(entry => !entry.failed && !entry.value?.trashError && !entry.value?.activityPending).map(entry => entry.id))
            setSelected(current => new Set([...current].filter(id => !completed.has(id))))
            const failed = results.filter(entry => entry.failed || entry.value?.trashError).length
            const keptFolders = results.filter(entry => entry.value?.kept === true && !entry.value.activityPending && !entry.value.trashError)
            const shared = keptFolders.filter(entry => entry.value.reason === 'shared').length
            const unverified = keptFolders.filter(entry => entry.value.reason === 'unverified').length
            const kept = keptFolders.length - shared - unverified
            const pending = results.filter(entry => entry.value?.activityPending === true).length
            const left = results.filter(entry => entry.value
              && entry.value.trashed !== true
              && entry.value.kept !== true
              && entry.value.alreadyGone !== true
              && entry.value.activityPending !== true).length
            const done = results.filter(entry => entry.value?.trashed === true || entry.value?.alreadyGone === true).length
            const summary = [
              done > 0 ? t('bulk.countDone', { n: done }) : '',
              shared > 0 ? t('bulk.countShared', { n: shared }) : '',
              unverified > 0 ? t('bulk.countUnverified', { n: unverified }) : '',
              kept + left > 0 ? t('bulk.countKept', { n: kept + left }) : '',
              pending > 0 ? t('bulk.countPending', { n: pending }) : '',
              failed > 0 ? t('bulk.countFailed', { n: failed }) : '',
            ].filter(Boolean).join(' · ')
            if (summary) notify(summary)
            if (active.length > 0) {
              setDialog({ ...dialog, kind: 'bulkTrashRunning', ids: active })
              return
            }
          } else if (dialog.kind === 'archiveRunning') {
            await RUNTIME.op(dialog.row.id, 'archive', undefined, { stop: true })
          } else if (dialog.kind === 'bulkArchiveRunning') {
            await runBulk(dialog.ids, 'archive', { stop: true })
          } else if (dialog.kind === 'reclaim') {
            const result = await RUNTIME.maintain('reclaimBlank', dialog.ids, { keepFolder: dialog.keepFolder })
            reportMaintenance(result)
          } else if (dialog.kind === 'orphans') {
            const result = await RUNTIME.maintain('orphans', dialog.ids)
            reportMaintenance(result)
          }
          if (canManage()) setDialog(null)
        } catch (error) {
          if (!canManage()) return
          if (dialog.kind === 'trash' && isSessionRunningError(error)) {
            setDialog({ ...dialog, kind: 'trashRunning' })
            return
          }
          notify(messageOf(error))
        } finally {
          dialogInFlight.current = false
          setDialogBusy(false)
          void refreshStatus()
          reloadInventory(true)
        }
      }, [canManage, dialog, reloadInventory, reportDelete, reportMaintenance, runBulk, t])

      /** Run one row action. */
      const runRowAction = useCallback(async (row, action) => {
        setMenuFor(null)
        if (!canManage(row.id)) return
        if (action === 'open') {
          const archive = ctx?.get?.('workspaces')?.list?.getSnapshot?.()?.archivedSessionIds ?? []
          if (row.archived || archive.includes(row.id)) return
          const ui = RUNTIME.ctx?.get?.('uiWorkspace')
          if (!ui || typeof ui.openSession !== 'function') {
            notify(t('menu.hostUnavailable'))
            return
          }
          try {
            await ui.openSession(row.id)
            if (canManage() && typeof close === 'function') close()
          } catch (error) {
            notify(messageOf(error))
          }
          return
        }
        if (action === 'rename') {
          setDialog({ root, kind: 'rename', row, value: row.label })
          return
        }
        try {
          if (action === 'reveal') {
            await RUNTIME.reveal(row.id)
            notify(t('toast.revealed'))
            return
          }
          if (action === 'copy') {
            try {
              await navigator.clipboard.writeText(String(row.cwd ?? ''))
              notify(t('toast.copied'))
            } catch {
              notify(String(row.cwd ?? ''))
            }
            return
          }
          if (action === 'trash') {
            setDialog({
              root,
              kind: row.running && !row.archived ? 'trashRunning' : 'trash',
              row,
              keepFolder,
            })
            return
          }
          if (action === 'archive') {
            if (row.archived) {
              await RUNTIME.op(row.id, 'unarchive')
              void refreshStatus()
              return
            }
            if (row.running) {
              setDialog({ root, kind: 'archiveRunning', row })
              return
            }
          }
          await RUNTIME.op(row.id, action)
          if (!canManage()) return
          if (action === 'archive') setSelected(current => without(current, row.id))
          void refreshStatus()
        } catch (error) {
          if (!canManage()) return
          if (action === 'archive' && isSessionRunningError(error)) {
            setDialog({ root, kind: 'archiveRunning', row })
            return
          }
          notify(messageOf(error))
        }
      }, [canManage, close, ctx, keepFolder, root, t])

      const selectedIds = useMemo(
        () => [...selected].filter(id => rows.some(row => row.id === id)).slice(0, MAX_BULK),
        [selected, rows],
      )
      const selectedRows = useMemo(
        () => selectedIds.map(id => rows.find(row => row.id === id)).filter(row => row !== undefined),
        [selectedIds, rows],
      )
      // A selection can mix archived, running, and clean rows; each bulk
      // button addresses only the rows its verb applies to.
      const bulkTargets = useMemo(() => ({
        archive: selectedRows.filter(row => !row.archived).map(row => row.id),
        unarchive: selectedRows.filter(row => row.archived).map(row => row.id),
        trash: selectedRows.map(row => row.id),
        running: selectedRows.filter(row => row.running && !row.archived).length,
      }), [selectedRows])

      const allSelected = visible.length > 0 && visible.every(row => selected.has(row.id))
      const partialSelected = !allSelected && visible.some(row => selected.has(row.id))

      const toggleSelected = useCallback((id) => {
        setSelected((current) => {
          const next = new Set(current)
          if (next.has(id)) next.delete(id)
          else if (next.size < MAX_BULK) next.add(id)
          return next
        })
      }, [])

      const selectAllVisible = useCallback(() => {
        const missing = visible.filter(row => !selected.has(row.id))
        if (allSelected) {
          setSelected((current) => {
            const next = new Set(current)
            for (const row of visible) next.delete(row.id)
            return next
          })
          return
        }
        if (missing.length === 0) return
        const room = Math.max(0, MAX_BULK - selected.size)
        if (missing.length > room) notify(t('bulk.limit', { n: MAX_BULK }))
        const additions = missing.slice(0, room).map(row => row.id)
        if (additions.length === 0) return
        setSelected((current) => {
          const next = new Set(current)
          for (const id of additions) next.add(id)
          return next
        })
      }, [allSelected, selected, visible, t])

      if (status === null) {
        return h('div', { className: 'dsa-page' },
          h('style', { key: 'style' }, PAGE_CSS),
          h('section', { key: 'card', className: 'dsa-card' },
            h('div', { className: 'dsa-card-title' }, t('path.title')),
            h('div', { className: 'dsa-card-desc' }, state.statusError === null ? t('page.loading') : t('error.host')),
            state.statusError === null ? null : h('button', {
              type: 'button',
              className: 'dsa-btn',
              onClick: () => { void refreshStatus() },
            }, t('menu.retry')),
          ),
        )
      }

      const draftValue = draftRoot ?? config?.workspaceRoot ?? ''
      const pathDirty = draftValue !== (config?.workspaceRoot ?? '')
      const inheritWarning = (() => {
        const value = trimPath(draftValue)
        if (value === '') return false
        const probe = draftProbe !== null && draftProbe !== undefined && draftProbe.error === undefined
          ? draftProbe
          : undefined
        if (probe) return Boolean(probe.projectRoot)
        const project = draftValue === (config?.workspaceRoot ?? '') ? status.projectRoot : null
        if (typeof project === 'string' && project !== '') {
          const projectPath = trimPath(project)
          return value === projectPath || value.startsWith(`${projectPath.replace(/\/$/, '')}/`)
        }
        return (workspacesState.items ?? []).some(item => value === trimPath(item.path))
      })()

      const pathCard = h(Card, {
        key: 'path',
        title: t('path.title'),
        description: t('path.desc'),
        actions: (config?.workspaceRoot ?? '') === '' ? h(Tag, { tone: 'muted' }, t('path.default')) : null,
      },
      h('div', { key: 'label', className: 'dsa-label' }, t('path.effective')),
      // The editable value and its one primary action stay on the first line;
      // the secondary actions sit under it, so Save never wraps alone.
      h('div', { key: 'row', className: 'dsa-row', style: { flexWrap: 'nowrap' } },
        h('input', {
          className: 'dsa-input dsa-grow',
          value: draftValue,
          disabled: configDisabled,
          placeholder: status.defaultRoot,
          spellCheck: false,
          autoCapitalize: 'off',
          autoCorrect: 'off',
          'aria-label': t('path.title'),
          'data-invalid': pathError === null ? undefined : 'true',
          onChange: (event) => {
            if (!editable()) return
            pathEditVersion.current += 1
            setDraftRoot(event.target.value)
            setPathError(null)
            setPathMessage(null)
          },
          onKeyDown: (event) => {
            // Committing on Enter or Save only: a blur after clicking "Choose…"
            // must not write the half-typed path.
            if (event.key === 'Enter') { event.preventDefault(); void commitPath() }
          },
        }),
        h('button', {
          type: 'button',
          className: 'dsa-btn',
          'data-tone': 'primary',
          disabled: !pathDirty || configDisabled,
          onClick: () => { void commitPath() },
        }, state.saving ? t('path.saving') : t('path.save')),
      ),
      h('div', { key: 'tools', className: 'dsa-row' },
        directory.available ? h('button', {
          type: 'button', className: 'dsa-btn', disabled: configDisabled, onClick: () => { void choosePath() },
        }, t('path.choose')) : null,
        h('button', {
          type: 'button',
          className: 'dsa-btn',
          disabled: hostDown === true,
          onClick: () => { void revealRoot() },
        }, h(IconReveal, { size: 14 }), t('path.reveal')),
        h('button', {
          type: 'button',
          className: 'dsa-btn',
          disabled: configDisabled || (config?.workspaceRoot ?? '') === '',
          onClick: () => { void commitPath('') },
        }, t('path.reset')),
      ),
      pathError === null ? null : h('div', { key: 'err', className: 'dsa-error' }, pathError),
      pathMessage === null ? null : h('div', { key: 'msg', className: 'dsa-note' }, pathMessage),
      draftProbe?.error === undefined ? null : h('div', { key: 'probeErr', className: 'dsa-error' }, draftProbe.error),
      draftProbe !== null && draftProbe !== undefined && draftProbe.error === undefined && draftProbe.writable === false
        ? h('div', { key: 'probeWarn', className: 'dsa-error' }, t('path.notWritable'))
        : null,
      inheritWarning ? h('div', { key: 'inherit', className: 'dsa-note' }, t('path.inherit')) : null,
      status.rootError === undefined || status.rootError === null
        ? null
        : h('div', { key: 'rootErr', className: 'dsa-error' }, status.rootError.message),
      )

      const featuresCard = h(Card, {
        key: 'features',
        title: t('features.title'),
        description: t('features.note'),
      },
      status.caps?.configEditor === false
        ? h('div', { key: 'readonly', className: 'dsa-note' }, t('path.readOnly'))
        : null,
      h(FeatureRow, {
        key: 'pickerEntry',
        title: t('toggle.pickerEntry'),
        description: t('toggle.pickerEntry.desc'),
        checked: config?.pickerEntry !== false,
        disabled: busyAction || configDisabled,
        onChange: (next) => { void toggleFeature('pickerEntry', next) },
      }),
      // An older Host does not know the field yet: hide the row until both
      // halves match instead of offering a switch whose write would fail.
      config === undefined || config.rememberPick !== undefined
        ? h(FeatureRow, {
          key: 'rememberPick',
          title: t('toggle.rememberPick'),
          description: t('toggle.rememberPick.desc'),
          checked: config?.rememberPick !== false,
          disabled: busyAction || configDisabled || config?.pickerEntry === false,
          onChange: (next) => { void toggleFeature('rememberPick', next) },
        })
        : null,
      h(FeatureRow, {
        key: 'management',
        title: t('toggle.management'),
        description: t('toggle.management.desc'),
        checked: config?.management !== false,
        disabled: busyAction || configDisabled || !managerAvailable,
        onChange: (next) => { void toggleFeature('management', next) },
      }),
      h(FeatureRow, {
        key: 'trashOnDelete',
        title: t('toggle.trashOnDelete'),
        description: t('toggle.trashOnDelete.desc'),
        checked: config?.trashOnDelete !== false,
        disabled: busyAction || configDisabled,
        onChange: (next) => { void toggleFeature('trashOnDelete', next) },
      }),
      h(FeatureRow, {
        key: 'reuseBlank',
        title: t('toggle.reuseBlank'),
        description: t('toggle.reuseBlank.desc'),
        checked: config?.reuseBlank !== false,
        disabled: busyAction || configDisabled,
        onChange: (next) => { void toggleFeature('reuseBlank', next) },
      }),
      h(FeatureRow, {
        key: 'abandonOnSwitch',
        title: t('toggle.abandonOnSwitch'),
        description: t('toggle.abandonOnSwitch.desc'),
        checked: config?.abandonOnSwitch !== false,
        disabled: busyAction || configDisabled,
        onChange: (next) => { void toggleFeature('abandonOnSwitch', next) },
      }),
      h('div', { key: 'reclaim', className: 'dsa-feature' },
        h('div', { className: 'dsa-feature-main' },
          h('div', { className: 'dsa-feature-title' }, t('toggle.autoReclaim')),
          h('div', { className: 'dsa-feature-desc' }, t('toggle.autoReclaim.desc')),
        ),
        h('div', { className: 'dsa-row', style: { flexWrap: 'nowrap' } },
          h('input', {
            className: 'dsa-input dsa-input-num',
            type: 'number',
            min: 0,
            max: 8760,
            step: 1,
            value: hoursDraft ?? String(config?.autoReclaimHours ?? 24),
            disabled: busyAction || configDisabled,
            'aria-label': t('toggle.autoReclaim'),
            onChange: (event) => { if (editable()) setHoursDraft(event.target.value) },
            onBlur: () => { void commitHours() },
            onKeyDown: (event) => { if (event.key === 'Enter' && editable()) { event.preventDefault(); event.currentTarget.blur() } },
          }),
          h('span', { className: 'dsa-note' }, t('toggle.hours')),
        ),
      ),
      )

      const configErrorLine = state.configError === null || state.configError === undefined
        ? null
        : h('div', { key: 'cfgErr', className: 'dsa-error' }, state.configError.message)

      const filterButtons = [
        ['unarchived', t('filter.unarchived')],
        ['running', t('filter.running')],
        ['blank', t('filter.blank')],
        ['archived', t('filter.archived')],
        ['missing', t('filter.missing')],
      ].map(([id, label]) => h('button', {
        key: id,
        type: 'button',
        'data-on': filter === id ? 'true' : 'false',
        'aria-pressed': filter === id,
        onClick: () => setFilter(id),
      }, label))

      const listRows = groups.flatMap(group => [
        h('div', { key: `g-${group.id}`, className: 'dsa-group-label' }, group.label),
        ...group.rows.map(row => h('div', {
          key: row.id,
          className: 'dsa-item-row',
          'data-selected': selected.has(row.id) ? 'true' : undefined,
        },
        h('input', {
          type: 'checkbox',
          className: 'dsa-check',
          checked: selected.has(row.id),
          disabled: managerDisabled || busyAction,
          'aria-label': row.label,
          onChange: () => toggleSelected(row.id),
        }),
        h('div', { key: 'main', className: 'dsa-item-main' },
          h('div', { key: 'top', className: 'dsa-item-top' },
            row.pinned ? h('span', { key: 'pin', className: 'dsa-item-pin', title: t('action.pin') }, h(IconPin, { size: 13 })) : null,
            h('span', { key: 'title', className: 'dsa-item-title', title: row.cwd }, row.label),
            row.running && !row.archived ? h(Tag, { key: 'run', tone: 'success' }, t('badge.running')) : null,
            !row.archived && !row.running && row.blank ? h(Tag, { key: 'blank' }, t('badge.blank')) : null,
            row.archived ? h(Tag, { key: 'arch', tone: 'muted' }, t('badge.archived')) : null,
            row.exists === false ? h(Tag, { key: 'miss', tone: 'warn' }, t('badge.missing')) : null,
          ),
          h('div', { key: 'meta', className: 'dsa-item-meta' },
            h('span', { key: 'id', className: 'dsa-item-id' }, shortId(row.id)),
            h('span', { key: 'sep1', className: 'dsa-item-sep', 'aria-hidden': 'true' }, '·'),
            h('span', { key: 'size' }, Number.isFinite(row.folder?.bytes) ? `${row.folder.complete === false ? '≥ ' : ''}${formatBytes(row.folder.bytes)}` : t('misc.none')),
            h('span', { key: 'sep2', className: 'dsa-item-sep', 'aria-hidden': 'true' }, '·'),
            h('span', { key: 'time', title: new Date(row.updatedAt).toLocaleString() }, relativeTime(row.updatedAt, t)),
          ),
        ),
        h('span', { key: 'actions', className: 'dsa-item-actions' },
          h('button', {
            type: 'button',
            className: 'dsa-icon-btn',
            'aria-label': `${t('action.more')}: ${row.label}`,
            disabled: managerDisabled || busyAction,
            onClick: (event) => {
              const element = event.currentTarget
              setMenuFor(current => (current !== null && current.id === row.id ? null : { id: row.id, root, anchor: element }))
            },
          }, h(IconMore, { size: 16 })),
        ),
        )),
      ])

      let sizeSummary = t(sizes ? 'manage.sizeUnknown' : 'manage.sizeIdle')
      if (sizes && state.measuringRoot === root) sizeSummary = t('manage.sizeBusy')
      else if (sizes && state.inventoryError) sizeSummary = t('manage.sizeUnknown')
      else if (measured.length) {
        sizeSummary = partialSize ? t('manage.sizePartial', { size: formatBytes(totalBytes) }) : `≈ ${formatBytes(totalBytes)}`
      }
      const managerCard = h(Card, {
        key: 'manager',
        title: t('manage.title'),
        description: t('manage.count', {
          total: rows.length,
          size: ` · ${sizeSummary}`,
          blank: blankCount === 0 ? '' : t('manage.countBlank', { n: blankCount }),
          missing: missingCount === 0 ? '' : t('manage.countMissing', { n: missingCount }),
        }),
        actions: h('div', { className: 'dsa-row', style: { flexWrap: 'nowrap' } },
          inventory === null ? null : h('span', { className: 'dsa-note' }, relativeTime(state.inventoryAt, t)),
          h('button', {
            type: 'button',
            className: 'dsa-btn',
            'data-size': 'sm',
            disabled: state.inventoryError !== null,
            onClick: () => { void refreshStatus(); reloadInventory(true) },
          }, h(IconRefresh, { size: 14 }), t('manage.refresh')),
        ),
      },
      state.inventoryError === null || state.inventoryError === undefined
        ? null
        : h('div', { key: 'invErr', className: 'dsa-error' },
          h('span', { className: 'dsa-grow' }, t('manage.inventoryError', { message: state.inventoryError.message })),
          h('button', {
            type: 'button',
            className: 'dsa-btn',
            'data-size': 'sm',
            onClick: () => { reloadInventory(true) },
          }, t('menu.retry')),
        ),
      h('div', { key: 'toolbar', className: 'dsa-toolbar' },
        h('label', { className: 'dsa-search' },
          h(IconSearch, { size: 14 }),
          h('input', {
            type: 'search',
            value: query,
            placeholder: t('manage.search'),
            onChange: event => setQuery(event.target.value),
            'aria-label': t('manage.search'),
          }),
        ),
        h('div', { className: 'dsa-segment', role: 'group', 'aria-label': t('filter.label') }, ...filterButtons),
        h('select', {
          className: 'dsa-select',
          value: sort,
          onChange: event => setSort(event.target.value),
          'aria-label': t('sort.label'),
        },
        h('option', { value: 'updated' }, t('sort.updated')),
        h('option', { value: 'title' }, t('sort.title')),
        h('option', { value: 'size' }, t('sort.size')),
        ),
      ),
      rows.length === 0
        ? h('div', { key: 'empty', className: 'dsa-empty' }, inventory ? t('manage.empty') : t('page.loading'))
        : h('div', { key: 'list', className: 'dsa-list', role: 'region', 'aria-label': t('manage.title') },
          h('div', { key: 'selectAll', className: 'dsa-list-tools' },
            h('label', { className: 'dsa-check-all' },
              h('input', {
                type: 'checkbox',
                className: 'dsa-check',
                checked: allSelected,
                disabled: managerDisabled || busyAction,
                ref: (element) => { if (element !== null) element.indeterminate = partialSelected },
                onChange: selectAllVisible,
                'aria-label': t('bulk.selectAll'),
              }),
              h('span', null, t('bulk.selectAll')),
            ),
            visible.length === rows.length
              ? null
              : h('span', { className: 'dsa-note' }, `${visible.length} / ${rows.length}`),
          ),
          visible.length === 0
            ? h('div', { key: 'emptyFilter', className: 'dsa-empty' }, t('manage.emptyFilter'))
            : listRows,
        ),
      selectedIds.length === 0
        ? null
        : h('div', { key: 'bulk', className: 'dsa-bulk' },
          h('span', { className: 'dsa-grow' },
            t('bulk.selected', { n: selectedIds.length }),
            selectedIds.length >= MAX_BULK ? ` · ${t('bulk.limitShort', { n: MAX_BULK })}` : '',
          ),
          h('button', {
            type: 'button',
            className: 'dsa-btn',
            'data-size': 'sm',
            disabled: busyAction || managerDisabled || bulkTargets.archive.length === 0,
            onClick: () => {
              if (bulkTargets.running > 0) setDialog({ root, kind: 'bulkArchiveRunning', ids: bulkTargets.archive })
              else void runBulk(bulkTargets.archive, 'archive')
            },
          }, `${t('bulk.archive')} (${bulkTargets.archive.length})`),
          h('button', {
            type: 'button',
            className: 'dsa-btn',
            'data-size': 'sm',
            disabled: busyAction || managerDisabled || bulkTargets.unarchive.length === 0,
            onClick: () => { void runBulk(bulkTargets.unarchive, 'unarchive') },
          }, `${t('bulk.unarchive')} (${bulkTargets.unarchive.length})`),
          h('button', {
            type: 'button',
            className: 'dsa-btn',
            'data-size': 'sm',
            'data-tone': 'danger',
            disabled: busyAction || managerDisabled || bulkTargets.trash.length === 0,
            title: trashAvailable ? undefined : t('trash.unavailable'),
            onClick: () => setDialog({
              root,
              kind: bulkTargets.running > 0 ? 'bulkTrashRunning' : 'bulkTrash',
              ids: bulkTargets.trash,
              keepFolder,
            }),
          }, `${t(keepFolder ? 'bulk.trashKeep' : 'bulk.trash')} (${bulkTargets.trash.length})`),
          h('button', {
            type: 'button',
            className: 'dsa-btn',
            'data-size': 'sm',
            onClick: () => setSelected(new Set()),
          }, t('bulk.clear')),
        ),
      h('div', { key: 'maint', className: 'dsa-details' },
        h('div', { key: 'title', className: 'dsa-card-title', style: { fontSize: '13px', marginBottom: '6px' } }, t('maintain.title')),
        h('div', { key: 'actions', className: 'dsa-row' },
          h('button', {
            type: 'button',
            className: 'dsa-btn',
            'data-size': 'sm',
            disabled: reclaimIds.length === 0 || managerDisabled || busyAction,
            onClick: () => setDialog({ root, kind: 'reclaim', ids: reclaimIds, hours: manualHours, keepFolder }),
          }, t('maintain.reclaim'), h('span', { className: 'dsa-note' }, `(${reclaimIds.length})`)),
          h('button', {
            type: 'button',
            className: 'dsa-btn',
            'data-size': 'sm',
            disabled: orphans.length === 0 || managerDisabled || busyAction || !trashAvailable,
            title: trashAvailable ? undefined : t('trash.unavailable'),
            onClick: () => { if (trashAvailable) setDialog({ root, kind: 'orphans', ids: orphans }) },
          }, t('maintain.orphans'), h('span', { className: 'dsa-note' }, `(${orphans.length})`)),
          h('button', {
            type: 'button',
            className: 'dsa-btn',
            'data-size': 'sm',
            disabled: missingIds.length === 0 || managerDisabled || busyAction,
            onClick: async () => {
              if (!canManage() || !missingIds.every(id => canManage(id))) return
              setBusyAction(true)
              try {
                const result = await RUNTIME.maintain('rebuildMissing', missingIds)
                reportMaintenance(result)
                reloadInventory(true)
              } catch (error) {
                notify(messageOf(error))
              } finally {
                setBusyAction(false)
              }
            },
          }, t('maintain.rebuild'), h('span', { className: 'dsa-note' }, `(${missingIds.length})`)),
        ),
        h('div', { key: 'help', className: 'dsa-notes' },
          h('div', { key: 'reclaim' }, reclaimIds.length === 0 ? t('maintain.reclaim.empty') : t('maintain.reclaim.desc', { hours: manualHours })),
          h('div', { key: 'orphans' }, orphans.length === 0 ? t('maintain.orphans.empty') : t('maintain.orphans.desc')),
          h('div', { key: 'rebuild' }, missingIds.length === 0 ? t('maintain.rebuild.empty') : t('maintain.rebuild.desc')),
        ),
        maintenanceNote === null ? null : h('div', { key: 'note', className: 'dsa-note', style: { marginTop: '6px' } }, maintenanceNote),
      ),
      h('details', { key: 'status', className: 'dsa-details' },
        h('summary', null, t('status.title')),
        h('div', { className: 'dsa-facts' },
          h('span', null, t('status.version')),
          h('b', null, status.version ?? t('misc.none')),
          h('span', null, t('path.effective')),
          h('b', { style: { fontFamily: 'var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace)', fontSize: '11px', wordBreak: 'break-all' } }, root ?? t('misc.none')),
          h('span', null, t('status.staged')),
          h('b', null, String((status.staged ?? []).length)),
          h('span', null, t('status.pending')),
          h('b', null, String(status.pendingSettles ?? 0)),
          h('span', null, t('status.sweep')),
          h('b', null, status.lastSweep === null || status.lastSweep === undefined
            ? t('misc.none')
            : `${new Date(status.lastSweep.at).toLocaleTimeString()} · ${status.lastSweep.settled}/${status.lastSweep.abandoned}/${status.lastSweep.kept}`),
          h('span', null, t('status.caps')),
          h('b', null, Object.entries(status.caps ?? {})
            .filter(([key]) => key !== 'trashMethod')
            .map(([key, value]) => `${key}: ${value === true ? t('status.yes') : t('status.no')}`)
            .join(' · ')),
        ),
      ),
      h('div', { key: 'noteGroups', className: 'dsa-note' }, t('note.groups')),
      h('div', { key: 'noteWorkflow', className: 'dsa-note' }, t('note.workflow')),
      )

      const dialogKind = dialog === null ? null : dialog.kind
      const dialogRunning = dialogKind === 'trashRunning' || dialogKind === 'bulkTrashRunning' || (dialogKind === 'bulkTrash'
        && dialog.ids.some(id => rows.find(row => row.id === id)?.running === true))
      const dialogBody = dialogKind === 'rename'
        ? undefined
        : dialogKind === 'trash'
          ? t(dialog.keepFolder === true ? 'confirm.trashKeep.named' : 'confirm.trash.named', { name: dialog.row.label })
          : dialogKind === 'trashRunning'
            ? t(dialog.keepFolder === true ? 'confirm.trashKeepRunning.body' : 'confirm.trashRunning.body')
            : dialogKind === 'bulkTrash' || dialogKind === 'bulkTrashRunning'
              ? (dialog.keepFolder === true
                ? t(dialogRunning ? 'confirm.bulkTrashKeepRunning.body' : 'confirm.bulkTrashKeep.body')
                : t(dialogRunning ? 'confirm.bulkTrashRunning.body' : 'confirm.bulkTrash.body'))
              : dialogKind === 'archiveRunning'
                ? t('confirm.archiveRunning.body')
                : dialogKind === 'bulkArchiveRunning'
                  ? t('confirm.bulkArchiveRunning.body')
                  : dialogKind === 'reclaim'
                  ? t(dialog.keepFolder ? 'confirm.reclaimKeep.body' : 'confirm.reclaim.body', { hours: dialog.hours })
                  : dialogKind === 'orphans'
                    ? t('confirm.orphans.body')
                    : undefined
      const dialogElement = dialog === null ? null : h(Dialog, {
        key: 'dialog',
        title: dialogKind === 'rename'
          ? t('confirm.rename.title')
          : dialogKind === 'trash'
            ? t(dialog.keepFolder === true ? 'confirm.trashKeep.title' : 'confirm.trash.title')
            : dialogKind === 'trashRunning'
              ? t(dialog.keepFolder === true ? 'confirm.trashKeepRunning.title' : 'confirm.trashRunning.title')
              : dialogKind === 'bulkTrash' || dialogKind === 'bulkTrashRunning'
                ? (dialog.keepFolder === true
                  ? t(dialogRunning ? 'confirm.bulkArchiveRunning.title' : 'confirm.bulkTrashKeep.title', { n: dialog.ids.length })
                  : dialogKind === 'bulkTrashRunning'
                    ? t('confirm.bulkTrashRunning.title')
                    : t('confirm.bulkTrash.title', { n: dialog.ids.length }))
                : dialogKind === 'archiveRunning'
                  ? t('confirm.archiveRunning.title')
                  : dialogKind === 'bulkArchiveRunning'
                    ? t('confirm.bulkArchiveRunning.title')
                    : dialogKind === 'reclaim'
                    ? t('confirm.reclaim.title')
                    : dialogKind === 'orphans'
                      ? t('confirm.orphans.title')
                      : t('dialog.close'),
        body: dialogBody,
        confirmLabel: dialogKind === 'rename'
          ? t('confirm.rename.save')
          : dialogKind === 'trash'
            ? t(dialog.keepFolder === true ? 'confirm.trashKeep.confirm' : 'confirm.trash.confirm')
            : dialogKind === 'trashRunning'
              ? t(dialog.keepFolder === true ? 'confirm.archiveRunning.confirm' : 'confirm.trashRunning.confirm')
              : dialogKind === 'bulkTrash'
                ? t(dialog.keepFolder === true ? 'confirm.trashKeep.confirm' : 'confirm.trash.confirm')
                : dialogKind === 'bulkTrashRunning'
                  ? t(dialog.keepFolder === true ? 'confirm.archiveRunning.confirm' : 'confirm.trashRunning.confirm')
                  : dialogKind === 'archiveRunning' || dialogKind === 'bulkArchiveRunning'
                  ? t('confirm.archiveRunning.confirm')
                  : dialogKind === 'reclaim'
                    ? t('confirm.reclaim.confirm')
                    : dialogKind === 'orphans'
                      ? t('confirm.orphans.confirm')
                      : t('confirm.continue'),
        tone: dialogKind === 'trash' || dialogKind === 'trashRunning' || dialogKind === 'bulkTrash' || dialogKind === 'bulkTrashRunning' || dialogKind === 'orphans' || dialogKind === 'archiveRunning' || dialogKind === 'bulkArchiveRunning'
          ? 'danger'
          : 'primary',
        busy: dialogBusy,
        confirmDisabled: managerDisabled || (dialogKind === 'rename' && String(dialog.value ?? '').trim() === ''),
        onCancel: () => { if (!dialogInFlight.current) setDialog(null) },
        onConfirm: () => { void runDialog() },
      },
      dialogKind === 'rename'
        ? h('input', {
          key: 'rename',
          className: 'dsa-input',
          value: dialog.value ?? '',
          maxLength: 200,
          'aria-label': t('confirm.rename.title'),
          disabled: dialogBusy || managerDisabled,
          onChange: event => setDialog(current => (current === null ? null : { ...current, value: event.target.value })),
          onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); void runDialog() } },
        })
        : null,
      )

      return h('div', { className: 'dsa-page' },
        h('style', { key: 'style' }, PAGE_CSS),
        directory.element,
        pathCard,
        featuresCard,
        configErrorLine,
        config?.management === false || !managerAvailable ? null : managerCard,
        state.toast === null ? null : h('div', { key: 'toast', className: 'dsa-toast', role: 'status', 'aria-live': 'polite' }, state.toast.message),
        dialogElement,
        !menuRow ? null : h(RowMenu, {
          key: 'rowmenu',
          anchor: menuFor.anchor,
          row: menuRow,
          t,
          trashAvailable,
          trashOnDelete: !keepFolder,
          onClose: () => setMenuFor(null),
          onSelect: (action) => { void runRowAction(menuRow, action) },
        }),
      )
    }
    /**
     * Debounce one value.
     * @param value - current value.
     * @param ms - delay.
     * @returns the delayed value.
     */
    function useDebounced(value, ms) {
      const [debounced, setDebounced] = useState(value)
      useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), ms)
        return () => clearTimeout(timer)
      }, [value, ms])
      return debounced
    }

    /**
     * Split rows into Today / Yesterday / This week / Earlier groups.
     * @param rows - sorted rows.
     * @param t - translator.
     * @returns groups in display order.
     */
    function groupRows(rows, t) {
      const today = startOfDay(Date.now())
      const yesterday = today - 86_400_000
      const week = today - 6 * 86_400_000
      const buckets = [
        { id: 'today', label: t('group.today'), rows: [] },
        { id: 'yesterday', label: t('group.yesterday'), rows: [] },
        { id: 'week', label: t('group.week'), rows: [] },
        { id: 'earlier', label: t('group.earlier'), rows: [] },
      ]
      for (const row of rows) {
        if (row.updatedAt >= today) buckets[0].rows.push(row)
        else if (row.updatedAt >= yesterday) buckets[1].rows.push(row)
        else if (row.updatedAt >= week) buckets[2].rows.push(row)
        else buckets[3].rows.push(row)
      }
      return buckets.filter(bucket => bucket.rows.length > 0)
    }

    /**
     * Remove one id from a selection set.
     * @param set - current selection.
     * @param id - id to remove.
     * @returns a new set.
     */
    function without(set, id) {
      const next = new Set(set)
      next.delete(id)
      return next
    }

    // ---------------------------------------------------------------- apply ---

    /**
     * Install the browser half: slot registrations, the status poll, and the
     * staged-conversation watcher.
     * @param ctx - the Client plugin context.
     */
    function apply(ctx) {
      const generation = {}
      const lifetime = new AbortController()
      RUNTIME.ctx = ctx
      RUNTIME.generation = generation
      RUNTIME.preparedWorkspaces = new Map()
      store.set({ status: null, statusAt: 0, statusError: null, inventory: null, inventoryAt: 0, inventoryError: null, saving: false, configError: null, toast: null })
      let activeIntent = null
      function beginNavigation() {
        activeIntent?.cancel()
        const controller = new AbortController()
        const layout = ctx.get?.('layout') ?? ctx.layout
        const native = layout?.beginNavigation?.()
        const sources = [lifetime.signal, native].filter(Boolean)
        const cancel = () => controller.abort()
        let unsubscribe = noopUnsubscribe
        const finish = () => {
          unsubscribe()
          controller.signal.removeEventListener('abort', finish)
          for (const source of sources) source.removeEventListener('abort', cancel)
          if (activeIntent === intent) activeIntent = null
        }
        const intent = { signal: controller.signal, cancel, finish }
        activeIntent = intent
        controller.signal.addEventListener('abort', finish, { once: true })
        if (sources.some(source => source.aborted)) cancel()
        else {
          for (const source of sources) source.addEventListener('abort', cancel, { once: true })
          // Older layouts may lack the navigation signal. A new retained main view still wins.
          if (!native && ctx.sessions.list?.subscribe) {
            const main = () => Object.values(ctx.sessions.list.getSnapshot()?.byId ?? {})
              .find(row => (row.retainedBy?.mainView ?? 0) > 0)?.id
            const previous = main()
            unsubscribe = ctx.sessions.list.subscribe(() => { if (main() !== previous) cancel() })
          }
        }
        return intent
      }
      RUNTIME.beginNavigation = beginNavigation
      RUNTIME.cancelNavigation = () => activeIntent?.cancel()

      const handles = { picker: null, navigation: null, translations: null }
      try {
        handles.translations = ctx.locale.register(LOCALE_NS, { en: EN, zh: ZH }) ?? null
      } catch {
        // Local dictionaries still serve this instance if an earlier plugin owns the namespace.
      }

      const watched = new Map()

      /**
       * Reconcile the feature-gated slot registrations with the Host config.
       */
      function syncSlots() {
        if (lifetime.signal.aborted) return
        const config = store.get().status?.config
        const wantPicker = config === undefined || config.pickerEntry !== false

        if (wantPicker && handles.picker === null) {
          handles.picker = ctx.slots.inject('conversation.hero.workspace', () => ctx.slots.register({
            name: 'conversation.hero.workspace',
            id: 'session-autospace',
          }, WorkspaceMenu))
        } else if (!wantPicker && handles.picker !== null) {
          handles.picker()
          handles.picker = null
        }
      }

      // Detaching a watcher cancels its switch-away timer and both subscriptions.
      function unwatch(sessionId) {
        const record = watched.get(sessionId)
        if (!record) return
        watched.delete(sessionId)
        record.controller.abort()
        clearTimeout(record.timer)
        for (const unsubscribe of record.unsubs) unsubscribe()
      }

      function watchSession(sessionId) {
        if (lifetime.signal.aborted || !sessionId || watched.has(sessionId)) return
        const record = { armed: false, busy: false, timer: null, controller: new AbortController(), unsubs: [] }
        watched.set(sessionId, record)
        const live = () => !lifetime.signal.aborted && watched.get(sessionId) === record
        const list = ctx.sessions.list
        const info = ctx.sessions.retainInfo?.(sessionId)
        const finish = async route => {
          if (!live() || record.busy || store.get().statusError) return
          record.busy = true
          clearTimeout(record.timer)
          record.timer = null
          try {
            await request(route, { sessionId }, record.controller.signal)
            if (!live()) return
            unwatch(sessionId)
            void refreshStatus(true)
          } catch {
            // Keep the observation for a list update or the next successful status read.
            record.busy = false
          }
        }
        const check = () => {
          if (!live() || record.busy || store.get().statusError) return
          const row = list?.getSnapshot()?.byId?.[sessionId]
          if (row?.blank === false) { void finish('/settle'); return }
          if ((info?.getSnapshot()?.retainedBy?.mainView ?? row?.retainedBy?.mainView ?? 0) > 0) {
            record.armed = true
            clearTimeout(record.timer)
            record.timer = null
            return
          }
          if (!record.armed || record.timer !== null || row?.blank !== true) return
          record.timer = setTimeout(() => {
            record.timer = null
            if (!live() || store.get().statusError) return
            const rows = list.getSnapshot()?.byId ?? {}
            if (rows[sessionId]?.blank === false) { void finish('/settle'); return }
            if (rows[sessionId]?.blank !== true || (info?.getSnapshot()?.retainedBy?.mainView ?? rows[sessionId]?.retainedBy?.mainView ?? 0) > 0) return
            const elsewhere = Object.entries(rows).some(([id, other]) => id !== sessionId && (other.retainedBy?.mainView ?? 0) > 0)
            if (elsewhere) void finish(store.get().status?.config?.abandonOnSwitch === false ? '/settle' : '/abandon')
          }, 450)
        }
        record.check = check
        if (info?.subscribe) record.unsubs.push(info.subscribe(check))
        if (list?.subscribe) record.unsubs.push(list.subscribe(check))
        check()
      }

      let observedRoot
      function reconcileStaged(status) {
        if (lifetime.signal.aborted) return
        if (observedRoot !== undefined && status.root !== observedRoot) {
          activeIntent?.cancel()
          for (const id of watched.keys()) unwatch(id)
          RUNTIME.preparedWorkspaces.clear()
        }
        observedRoot = status.root
        if (!Array.isArray(status.staged)) return
        const current = status.staged.filter(entry => !entry.path || isScratchCwd(entry.path, status.root, String(entry.sessionId)))
        const present = new Set(current.map(entry => String(entry.sessionId)))
        for (const id of watched.keys()) if (!present.has(id)) unwatch(id)
        for (const [workspace, id] of RUNTIME.preparedWorkspaces) if (!present.has(id)) RUNTIME.preparedWorkspaces.delete(workspace)
        for (const entry of current) {
          const id = String(entry.sessionId)
          if (watched.has(id)) watched.get(id).check()
          else watchSession(id)
        }
      }

      async function startScratchConversation(locale, receipt = requestId(), ownerIntent) {
        const intent = ownerIntent ?? beginNavigation()
        try {
          if (lifetime.signal.aborted || intent.signal.aborted) return undefined
          const ui = ctx.get('uiWorkspace')
          if (!ui?.openSession || store.get().statusError) throw new Error(RUNTIME.t('menu.hostUnavailable'))
          const value = await request('/prepare', { requestId: receipt, locale }, intent.signal)
          if (intent.signal.aborted) return undefined
          await waitForWorkspace(value.sessionId, intent.signal)
          if (intent.signal.aborted) return undefined
          if (value.workspaceId) RUNTIME.preparedWorkspaces.set(String(value.workspaceId), String(value.sessionId))
          watchSession(String(value.sessionId))
          ui.openSession(value.sessionId)
          setLastPick('scratch')
          // A response from before prepare must not retire the newly installed watcher.
          void refreshStatus(true)
          return value
        } finally {
          // Callers that provide an intent own it through their fallback/confirmation.
          if (!ownerIntent) intent.finish()
        }
      }

      RUNTIME.reconcileStaged = reconcileStaged
      RUNTIME.syncSlots = syncSlots
      RUNTIME.watchSession = watchSession
      RUNTIME.startScratch = startScratchConversation
      RUNTIME.rememberPick = rememberPick
      RUNTIME.t = makeT(ctx.locale.getSnapshot().active)
      RUNTIME.reveal = async (sessionId) => { await request('/reveal', { sessionId }) }
      RUNTIME.op = async (sessionId, op, title, options) => {
        const value = await request('/session-op', {
          sessionId,
          op,
          ...(title === undefined ? {} : { title }),
          ...(options?.stop === true ? { stop: true } : {}),
        })
        if (RUNTIME.generation === generation && op === 'archive') await reconcileArchive(sessionId, options)
        return value
      }
      RUNTIME.trash = async (sessionId, options) => {
        const value = await request('/trash', {
          sessionId,
          ...(typeof options?.keepFolder === 'boolean' ? { keepFolder: options.keepFolder } : {}),
          ...(options?.stop === true ? { stop: true } : {}),
        })
        if (RUNTIME.generation === generation && value?.archived === true) await reconcileArchive(sessionId, options)
        return value
      }
      RUNTIME.maintain = (op, ids, options) => request('/maintenance', {
        op, ids, ...(options?.keepFolder === true ? { keepFolder: true } : {}),
      })

      const dispose = () => {
        lifetime.abort()
        if (RUNTIME.generation === generation) {
          RUNTIME.generation = null
          RUNTIME.ctx = null
          RUNTIME.preparedWorkspaces.clear()
          clearTimeout(toastTimer)
        }
        for (const sessionId of [...watched.keys()]) unwatch(sessionId)
        for (const key of Object.keys(handles)) {
          if (handles[key] !== null) {
            handles[key]()
            handles[key] = null
          }
        }
      }

      RUNTIME.dispose = dispose
      ctx.effect(() => dispose, 'session-autospace: client runtime')

      ctx.effect(() => ctx.locale.subscribe(() => {
        RUNTIME.t = makeT(ctx.locale.getSnapshot().active)
      }), 'session-autospace: locale binding')

      // Settings owns the panel: this section becomes its own navigation row,
      // mounted only while selected, and receives `close` for flows that leave
      // Settings (opening a conversation).
      handles.section = ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'session-autospace',
        order: 17,
        label: () => RUNTIME.t('section.nav'),
      }, SettingsSection))

      syncSlots()

      // Optional: the New Session action lives on the workspace UI service.
      // Injecting rather than requiring it keeps the plugin usable (menu,
      // badge, page) in a composition without that service.
      if (typeof ctx.inject === 'function') {
        ctx.inject(['uiWorkspace'], (scope) => {
          const install = () => installNewSessionDefault(scope.uiWorkspace ?? ctx.get('uiWorkspace'))
          if (typeof scope.effect === 'function') scope.effect(install, 'session-autospace: New Session default')
          else handles.navigation = install()
        })
      }

      ctx.effect(() => {
        const onFocus = () => { void refreshStatus() }
        const onVisibility = () => {
          if (document.visibilityState === 'visible') {
            void refreshStatus()
          }
        }
        window.addEventListener('focus', onFocus)
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          window.removeEventListener('focus', onFocus)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, 'session-autospace: refresh on focus')

      void refreshStatus()
    }

    return {
      inject: ['slots', 'locale', 'sessions'],
      apply,
    }
  },
})
