# Session Autospace 1.0 维护指南

安装、配置和日常操作见[使用说明](../README.md)。插件沿用 DSH 的原生会话、输入框和侧栏分组。Host 管理目录和临时工作区登记，客户端负责菜单、设置和导航。[架构图](images/architecture.png) · [会话流程图](images/flow.png)

## 会话生命周期

| 触发 | Host 操作 | 用户可见结果 |
| --- | --- | --- |
| 选择「不指定工作区」 | `/prepare` 预留真实 `session-<uuid>`，记录目录身份，把目录放到最终路径，再登记工作区并创建、挂接空白会话 | 可在初始目录中工作，侧栏出现临时分组 |
| 发送首条消息 | 监听 `session/event` 的 `turn/start` 撤销登记。客户端观测到 `blank: false` 也会调用幂等的 `/settle` | 同一会话进入「未分组」，原目录保留 |
| 发送前切到另一会话 | `abandonOnSwitch` 开启时调用 `/abandon`，仅归档仍为空白且已确认空闲的会话。关闭时调用 `/settle` | 前者按回收条件处理空目录，后者在「未分组」保留空白会话和文件 |
| 宿主加载或重载 | 从归属记录恢复中断的创建、登记撤销和放弃操作。工作路径已变更时，只尝试撤销旧登记，保留旧目录 | 有效暂存可继续使用，过期空白按下文规则处理 |

`/prepare` 对同一个非空 `requestId` 合并并发调用，并把回执保存在暂存记录中。只要仍是当前根下未归档、未运行的空白会话，原目录身份与工作区成员关系仍匹配，重试或重载就能取回同一结果。`reuseBlank` 决定**新**请求能否复用已有暂存。撤销登记遇到删除失败时，按 200、800、2000 ms 退避重试，耗尽后保留待办记录。

## 存储与归属

| 位置 | 内容及用途 |
| --- | --- |
| `<工作路径>/session-<uuid>/` | 初始 `cwd`，默认为 `~/DSH` 的直接子目录。POSIX 创建模式请求 `0700`。后续 `cwd`、沙盒及额外可写路径由 DSH 管理 |
| `$DSH_HOME/session-autospace/last-pick-<profile>.json` | `{version: 1, kind, at}`，`kind` 为 `scratch` 或 `workspace`。读取失败视为无记忆，写入失败仍保留本次选择 |
| `$DSH_HOME/session-autospace/ownership-<profile>.json` | `{version: 1, records: [...]}`。每条关联会话 ID、创建时的规范根路径、目录身份 `dev:ino`、工作区 ID 与归属、创建阶段、请求回执及待办或保留标记 |

`DSH_HOME` 默认 `~/.dsh`。两个状态文件按 profile 隔离，请求模式 `0600`，通过临时文件和重命名更新。同进程内，同一归属文件的修改跨重载串行。会话历史由 DSH 存储，插件只读取管理所需的会话摘要、目录和活动信息。

清单用会话摘要中的 `cwd` 和会话 ID 识别可管理的会话。ID 须为 `session-<小写 UUID>`，`cwd` 须等于当前规范根路径与该 ID 拼成的路径。旧版匹配会话可管理元数据、归档或重建缺失的空目录。回收目录另须核对创建记录、原始 `dev:ino`、真实路径和目录类型。符号链接、替换目录及只有相似名称的目录均保留。

撤销登记还要核对 `ownsWorkspace`、登记 ID、路径、原始标题和共享关系。移动文件夹前核查会话摘要、实时或投影工作目录以及已登记工作区，比较原路径和解析链接后的路径。其他会话或工作区占用该目录或其子目录时保留文件。核查失败也保留。

## 归档与清理

| 操作 | 执行条件及文件去向 |
| --- | --- |
| 归档或明确保留目录 | 会话交给 DSH 归档。用户确认保留目录后，删除请求及停止重试都携带 `keepFolder: true`。取消归档可恢复会话。若目录已移入废纸篓，须另行还原文件 |
| 手动移入废纸篓 | 先归档、撤销已核实的临时登记，再移动独占目录，可含文件。宿主报告活动时需确认 `stop: true` 再重试。停止后最多等待 5 秒。未能证实空闲时保留目录 |
| 切走时放弃 | 此操作没有时长门槛。重新核对空白及空闲后归档。仅当允许回收且目录可确认独占、可读且为空时才移动，已有文件留在原处 |
| 启动回收／手动清理未开始 | 取会话 `updatedAt` 和记录 `touchedAt` 中较晚的时间。启动时仅对有效暂存按 `autoReclaimHours` 回收，并续办未完成的放弃。`0` 表示只续办已有待办，跳过按时长自动回收。手动清理也可处理有归属记录的已落定空白，`0` 时采用 24 小时。两者都复核空白、路径和活动，仅可能移动空目录 |
| 手动清理孤立目录 | 须有已落定记录、原目录身份、距目录 `mtime` 至少 15 秒，且无同 ID 会话、其他路径引用或保留标记。执行时还须证实空闲。此项单独确认，可回收非空目录。系统移动失败时保留并可重试 |
| 重建缺失目录 | 当前根与会话 `cwd` 匹配且目标位置空缺时创建空目录。若已有归属记录则更新目录身份。旧版会话仅按路径匹配即可重建 |

`workspace/session-activity` 提供活动证据。提供方缺失、失败或超时都会阻止文件移动。废纸篓优先使用 Electron `shell.trashItem`，独立 macOS、Linux 宿主分别探测 Finder（`osascript`）、`gio`。独立 Windows Node 宿主报告 `caps.trash: false`，仍可归档并保留目录。

## 客户端与宿主服务

菜单占用 `conversation.hero.workspace`，设置注册在 `settings.section`。关闭 `pickerEntry` 时释放菜单槽位。目录选择器由宿主提供，未装配时可手填工作路径。`configEditor` 只写本插件配置行，缺失时配置项只读。配置保存可能触发重载，客户端重新读取 `/status` 确认生效。[客户端实现](../client.js) · [默认配置](../cordis.patch.yml)

- `useSyncExternalStore` 桥接状态、目录清单和错误。管理区可见时才取清单，按占用排序才请求 `sizes: true`。Host 缓存目录基本信息 10 秒，有界扫描的 `complete: false` 表示统计仅为下限。切根、重载或更新请求后丢弃过时结果。
- `uiWorkspace.startSession` 仅拦截入口和记忆开关都启用的普通调用。有 `options` 或明确指定普通工作区时交回 DSH。当前会话属于普通工作区时也优先留在项目。暂存按宿主返回的工作区 ID 识别，无当前工作区时按 `lastPick` 选择。新的导航会取消旧导航，迟到的创建结果不会抢走焦点。
- `retainInfo` 或会话列表里的 `retainedBy.mainView` 用于识别切走。原会话离开主视图后等待 450 ms，再确认另一会话已占用主视图。单独打开设置会保留暂存。切根、卸载时取消观察和计时器。

## HTTP API

同源 `POST /api/session-autospace/*`，JSON 对象最大 64 KiB，空请求体按 `{}` 处理。每条路由声明 `auth: required`。Host 在读取正文前核对宿主交付的 Peer，要求 `principal.kind === "owner"`、`authenticated !== false` 且信号未中止。旧宿主通过 `connection.admit(req)` 返回的 `{peer}` 核验身份。只提供拒绝状态时无法放行。[路由实现](../index.js)

All 12 routes require an admitted owner. Send a same-origin JSON POST under `/api/session-autospace`. Application responses carry `{ok: true, value}` or `{ok: false, code, message, activity?}`.

业务结果均使用 HTTP 200。非法 JSON 或非对象返回 400，超限返回 413。准入拒绝及方法错误（405）可无 JSON 正文。下表的 `?` 表示可选字段。

| Route | Request body | Result (`value`) |
| --- | --- | --- |
| `/status` | `{}` | `{root, home, defaultRoot, configured, rootError?, projectRoot, config, caps, staged, pendingSettles, lastSweep, lastPick, version}`。`version` 为 Desktop 宿主版本或 `null` |
| `/config` | `{patch}` | `{config}`，校验字段及工作路径后写入插件行 |
| `/memory` | `{kind}` | `{kind, at}`，接受 `scratch`、`workspace` |
| `/prepare` | `{requestId?, locale?}` | `{sessionId, workspaceId, path, reused}`。请求 ID 最多取前 120 个字符 |
| `/settle` | `{sessionId}` | `{settled: true, noop?}`。已收尾时 `noop: true` |
| `/abandon` | `{sessionId, trash?}` | `{abandoned, noop?, settled?, reason?, activityPending?, …}`。归档后附 `trashed`，结果可含 `kept`、`method`、`alreadyGone`、`activity` 或 `trashError`。`trash: false` 保留目录 |
| `/inventory` | `{fresh?, sizes?}` | `{root, sizes, folders, managedSessionIds, orphans}`。目录项含 `{id, exists, owned, mtimeMs}`，测量后可附 `{bytes, files, complete}` |
| `/session-op` | `{sessionId, op, title?, stop?}` | `{ok: true}`。`op` 为 `rename`、`pin`、`unpin`、`archive` 或 `unarchive`。标题去掉首尾空白后长度须为 1–200 |
| `/probe` | `{path}` | `{path, exists, writable, projectRoot}`。只读检查目标或最近已存在的父目录，可识别 `.git` 祖先 |
| `/trash` | `{sessionId, stop?, keepFolder?}` | `{archived: true, trashed, …}`。已移动时附 `method`，保留时可附 `kept`、`reason`、`activityPending`、`activity`、`trashError`、`path`，目录已消失时可附 `alreadyGone` |
| `/reveal` | `{sessionId}` 或 `{path}` | `{revealed: true}`。按 ID 显示当前根下对应目录，按路径仅可显示根或其后代 |
| `/maintenance` | `{op, ids, keepFolder?}` | `{changed, skipped, partial, details}`。`op` 为 `reclaimBlank`、`orphans` 或 `rebuildMissing`。前三项为 ID 数组，详细结果含 `id`。每次最多处理 100 个去重 ID，其余归入 `skipped` |

## 测试与贡献

在仓库根执行 `npm test` 运行全部检查。也可按改动范围单独运行。

| 命令 | 覆盖范围 |
| --- | --- |
| `npm run test:host` | 真实路由和临时文件系统，搭配 Cordis 服务桩及模拟废纸篓。覆盖准入、重试、重载恢复、目录归属、活动与清理竞态 |
| `npm run test:render` | React、DOM 和 DSH 服务桩驱动真实客户端，检查槽位渲染、导航、确认框、清单时序和卸载 |
| `npm run test:package` | 离线 `npm pack --dry-run` 校验版本、包入口、五篇 Markdown 文档及其本地链接 |

DSH 声明范围见[包清单](../package.json)。现有契约对照 Desktop DSH 0.2.3-alpha.2。旧版宿主和 Windows／Linux 的路径、准入或能力由夹具覆盖。原生安装、目录选择器、权限和系统废纸篓仍需在目标平台实测。

改动宿主或客户端时补相应行为场景，保持零运行时依赖。界面文案同步中英文，插件详情元数据分别维护在 [English](../locale/en.json) 和[中文](../locale/zh.json)。文档图和测试使用虚构的路径、标题及会话 ID。
