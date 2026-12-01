# Session Autospace

[中文](README.md)

For a quick question or a one-off script in DeepSeek Harness (DSH), choose **No workspace** to start the conversation in its own folder. The default location is `~/DSH/session-<uuid>/`. DSH controls the session’s sandbox permissions.

![Each scratch conversation starts in its own working folder](docs/images/hero.png)

## Install 1.0.0

From the root of this 1.0.0 checkout, run these commands to pack the plugin and print the archive’s absolute path.

```sh
npm pack --silent
node -p "require('node:fs').realpathSync('dsh-session-autospace-1.0.0.tgz')"
```

1. In the DSH sidebar, open **Plugins → Add plugin** and paste the path. The archive must be on the machine running DSH.
2. Select **Install**. When installation finishes, check that the version is `1.0.0` and select **Enable now**.
3. Open **Settings → Autospace**. To store scratch files elsewhere, change **Working path** here.

To install from GitHub, enter `github:DaozeTang/dsh-session-autospace` in the same dialog. This installs the remote default branch. Once a commit containing 1.0.0 has been pushed, append `#` and its full commit hash to install that revision. The declared DSH range is `>=0.2.1-rc.2 <1.0.0`. The installation controls were checked against Desktop 0.2.3-alpha.2. [Version requirements](package.json)

## Start a scratch conversation

1. Start a new session and choose **No workspace** from the workspace menu. On your first pick, Autospace creates a folder and opens a blank conversation in a temporary sidebar group.
2. Type and send your first message. The temporary group disappears. Continue the same conversation under **Ungrouped**, with your files in their original folder.
3. By default, **New Session** remembers your last choice. If your current conversation belongs to a regular workspace, the next session opens in that workspace.

![The No workspace menu entry shows where the new folder will be created](docs/images/menu.png)

## Settings

Open **Settings → Autospace** to change these options. [Default configuration](cordis.patch.yml)

| Setting | Key | Default | Effect |
| --- | --- | --- | --- |
| Working path | `workspaceRoot` | `""` (`~/DSH`) | Parent directory for new session folders. Sessions created inside a project may inherit its `AGENTS.md` instructions. |
| Workspace menu entry | `pickerEntry` | `true` | Adds **No workspace** to the new-session menu. Turn it off to use DSH’s built-in menu. |
| Remember the last choice | `rememberPick` | `true` | Remembers the type of workspace you last picked for a new session, per DSH profile. |
| Conversation manager | `management` | `true` | Shows scratch conversations under the current working path. |
| Move folders to the Trash | `trashOnDelete` | `true` | Allows session folders to move to the system Trash. Turn it off to archive conversations and keep their files on deletion. |
| Reuse an untouched conversation | `reuseBlank` | `true` | Choosing **No workspace** again can reopen a blank conversation still in its temporary group. |
| Discard on switching away | `abandonOnSwitch` | `true` | When you switch to another session before sending, Autospace can archive the blank if it is idle. Turn it off to keep the blank in Ungrouped with its folder. |
| Reclaim untouched conversations | `autoReclaimHours` | `24` hours | At startup, archive idle blanks still in a temporary group once they reach this age. Accepts 0–8760 hours. `0` disables age-based automatic cleanup. |

![Autospace settings for the working path, feature switches and scratch conversation list](docs/images/settings.png)

## Manage, clean up and restore conversations

Under **Scratch conversations** in Settings, search by title, session ID or path. You can open, rename, pin or archive a session, reveal its folder or copy its path. Bulk actions handle up to 100 sessions at a time. If you change the working path, switch it back and refresh to manage conversations under the old path.

- **Archive** keeps the conversation history and files. If work is running, DSH asks before stopping it.
- **Move to Trash** archives the conversation and, after confirmation, can move the entire folder and its contents. Autospace must verify that it owns the folder, the session has exclusive use of it and all work has stopped. If the system Trash is unavailable or the move fails, the files stay where they are.
- **Automatic cleanup** moves only empty folders that meet those checks. [Switching away before sending](docs/images/flow.png) can trigger archiving independently of the startup age setting. With the age set to `0`, you can still run **Reclaim new conversations** manually to check blanks at least 24 hours old.
- **To restore a conversation**, select **Archived** in the manager, then **Unarchive**. You can also find it using **Archived only** in the DSH sidebar and unarchive it there. Restart any stopped work manually. To recover files moved to the system Trash, restore their folder to its original path. **Rebuild missing folders** creates an empty directory.

## Local data and uninstalling

DSH handles messages and conversation history. Autospace does not read or forward message content, add model tools or send data to external services. It saves the last workspace choice and folder ownership records for each profile under `$DSH_HOME/session-autospace/` (`DSH_HOME` defaults to `~/.dsh`). Keep the ownership records so Autospace can identify folders it created if you reinstall it.

To uninstall, open **Session Autospace** under **Plugins** and select **Uninstall**. Existing conversations and folders stay in place. To upgrade a local installation, uninstall the older version and install the new archive using the steps above.

The [design and API reference](docs/DESIGN.md) covers the session lifecycle, host and client contracts, and tests. It is written in Chinese and uses the API identifiers from the code.

[MIT license](LICENSE)
