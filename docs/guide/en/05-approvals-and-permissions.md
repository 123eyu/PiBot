# 5 · Approvals and permissions

Every tool a Bot calls goes through a permission check: allowed actions run, actions that need asking show an approval card, and disallowed actions are refused. Where a sandbox is available, commands run inside it, their changes can be undone, and Pi Bot no longer asks about each one by default; sending things out, spending money and anything that can't be undone still asks every time. Every approval, command run and outgoing send is written to the activity records.

On this page:

- [Permission settings](#permission-settings)
- [Approval cards](#approval-cards)
- [Remembered permissions](#remembered-permissions)
- [Auto-approve mode](#auto-approve-mode)
- [Command isolation (sandbox)](#command-isolation-sandbox)
- [Command isolation on Windows](#command-isolation-on-windows)
- [Judgment model (Jev)](#judgment-model-jev)
- [Computer use](#computer-use)
- [Activity records](#activity-records)
- [Sandbox doctor](#sandbox-doctor)
- [Example: approve a command once for this project](#example-approve-a-command-once-for-this-project)

## Permission settings

Open Settings › Permissions. These are the default permissions for every Bot; each Bot can change them on the Permissions tab of its profile (see [2 · Bots and roles](02-bots-and-roles.md#permissions)).

![Permissions (top)](../images/en/settings-permissions-1.png)

The page first lists what **Runs without asking**, what **Asks every time** and what is **Blocked**; open **Edit by category** to change single items. Each has three levels: **Never**, **Ask**, **Always** (some have only the first two). The line at the top that says how often Bots asked you this week is counted only on this computer; **Adjust** jumps to the category that asked most.

| Group | Item | Default behaviour |
|---|---|---|
| Local operations | Run commands | With a sandbox, no question by default (see Commands inside the sandbox); without one, ordinary commands ask first |
| | Read files | Ordinary files outside the working folder can be read without a question. A file you didn't mention in Desktop, Documents or Downloads asks first, and you can allow that folder from then on. Listing or searching your whole home folder, a disk root, or a home folder you didn't mention asks every time, unless you have allowed that folder. Files that may hold keys, such as `.env` or a private key, and reading a whole personal folder at once ask first. Protected places can never be read |
| | List folders | See what is in a folder, find files, search file contents |
| | Write files | Writes outside the working folder are confirmed each time |
| Network | Visit websites | Visiting and reading public pages are allowed by default. Choose Ask for prompts. The first automatic sign-in or form submission on each site still asks |
| | Network | When off, commands can only reach the Allowed websites list |
| Devices | Use computer | Each task asks with an approval card first |
| | Operate phones | Asks by default (see [11 · Phone app](11-phone-app.md)) |
| Connections and sending | Use plugins | Read-only tools follow this level; writes go through a draft |
| | Send externally | Sending as you is confirmed every time |
| | Read other AI tool settings | Approved each time; contents are redacted first |
| | Read messages | Its own topics and permitted group history |

![Permissions (middle)](../images/en/settings-permissions-2.png)

![Permissions (bottom)](../images/en/settings-permissions-3.png)

The same page also has:

- **Advanced › Commands & isolation**: Strict isolation, commands that run directly outside isolation, Command search paths (Pi Bot reads your computer's PATH at every start: the terminal shell on macOS and Linux, the system environment variables on Windows; add folders only for programs installed somewhere else), Local Docker (high privilege, off by default; OrbStack or Docker Desktop), SSH hosts (your `~/.ssh/config` is never changed).
- **Saved accounts**: the Bot browser signs in to websites with these; neither Bots nor models see the passwords.
- **Allowed websites**: sites you added, and the full list under **Package & code download sites · allowed by Pi Bot by default**.

### Commands inside the sandbox

**Commands inside the sandbox** decides whether ordinary sandboxed commands ask you:

- **Don't ask (default)**: scripts, builds, tests, installing dependencies and background dev servers simply run.
- **Only read, build & test** run without asking; everything else asks.
- **Ask every time**.

A single Bot can ask more often than the global setting, never less.

Whatever you choose, these **always ask**: sending or posting as you, publishing and uploading such as `git push` and `npm publish`, changes made with your command-line accounts, dangerous commands such as emptying the working folder or shutting down, writing outside the working folder, and running directly outside the sandbox. Paid image and video generation also asks every time by default.

These are **never allowed**: privilege escalation (such as `sudo`), writing to Pi Bot's own data, keys or system folders, and reading protected places such as passwords, SSH keys, browser data, mail and chat history.

A sandboxed command may read a file outside the working folder when the command names it: only that file or folder is opened, read-only, and that command gets no network access. Files you send to a Bot are backed up before it changes them.

The package registries and code hosting sites that are reachable by default could also be used by a script to send content out. [Mark important projects as sensitive folders](04-folders-and-changes.md#sensitive-folders).

## Approval cards

When your consent is needed, an approval card appears in the chat and the sidebar **Inbox** shows a count. ⌘ / Ctrl + J jumps to the latest one.

![Command approval card](../images/en/approval-command.png)

The card first says in plain words what will happen and why it asks, whether it involves files, accounts and money or privacy, and whether it can be undone. If the Bot came up with the step after reading outside content such as a web page or an email, the card names the source. The exact command and location are in the details. When auto-approve mode is on and a card still appears, it says why this action can't be approved automatically. **Why am I asked?** shows which rule required approval:

![Why am I asked?](../images/en/approval-why.png)

Buttons:

- **Allow**: allow just this once. To stop being asked about the same kind of action, tick **Remember this permission** first and pick the **Permission scope**, such as this folder or this website. Actions that must be confirmed every time don't offer it.
- **Deny**: don't do it; the Bot finds another way or tells you it can't.
- **Allow for this round** (for commands): don't ask again about this kind of action until this round ends. Risky, paid and sent-as-you steps still ask. Nothing is remembered.
- **Allow in this conversation** (for operating a phone): in this conversation, this Bot no longer asks to read the screen, tap, type, swipe or open apps on this phone. Sending, paying, deleting, changing settings and similar steps still ask every time. To take it back, see [11 · Phone app](11-phone-app.md#let-a-bot-use-the-phone).

![Website approval card](../images/en/approval-web.png)

### Combined and up-front cards

- When one step needs several permissions, they come on one card: **Allow all**, **Review one by one** or **Deny all**.
- Before a longer task you may see **Confirm what this task needs upfront**, which lists the websites, folders and programs in one go; **Allow selected** allows only those you tick. It applies to this task only.
- The third time a task asks, the card suggests **Trust this project folder**. After that, ordinary actions in that folder no longer ask; sending things out, payments, deletions outside the folder and administrator rights still do. You can withdraw it on the Permissions page.

### If you didn't get to it

If a card in a chat isn't answered within 10 minutes, the task pauses and waits for you (shortly before that, a paired phone gets one reminder), and continues from the same place once you answer. A request an external agent such as Codex or Claude Code makes in its own chat or group task waits up to 24 hours, and the agent carries on as soon as you answer. If a card is out of date, use **Ask … to redo it**; if it timed out, **Handle it now**. Both only put a sentence in the message box for you to send.

Approvals from routines go to the Inbox and are denied automatically after 24 hours. A message you send while an approval is pending is sent as a new request once the approval is handled.

### Answering elsewhere

When Pi Bot isn't in front, the Live Island shows what needs you. Ordinary one-time confirmations can be answered there with **Allow** or **Deny**; high-risk ones can only be denied or opened with **Review in window**. On macOS and Windows system notifications, only things like read-only commands in the sandbox can be allowed directly. You can also answer on your phone; see [11 · Phone app](11-phone-app.md).

### Scripts are judged by their content

When there is no sandbox and a Bot wants to run a script (for example `python tidy.py`), Pi Bot reads the script first. A script that only reads and does nothing risky runs without a card; a risky one asks, and the card says "A script checked by its content (asks again if it changes)". If the script changes after the check, the command isn't run.

## Remembered permissions

Permissions you granted with **Remember this permission** can be reviewed and revoked on the Permissions tab of the Bot's profile and in Settings › Permissions. Routines also have **Preauthorizations for this routine**, which apply only to that routine (see [7 · Routines and to-dos](07-routines-and-todos.md#preauthorizations-and-how-it-runs)).

![Open the Bot’s Permissions tab before managing saved approvals](../images/en/bot-permissions.png)

## Auto-approve mode

Turn on **Auto-approve mode** from "⋯" at the top right of a chat. Actions that can be approved automatically then run without asking in this conversation. While it is on, **Auto-approve · not asking** shows below the message box; click it to turn it off.

![Turn on auto-approve mode](../images/en/yolo.png)

- It only affects this conversation: a new topic starts with it off, and other conversations and routines are not affected.
- **Allowed without asking**: running ordinary commands, reading and writing files, visiting sites and submitting forms, first-use search prompts, operating the computer, writing through connections set to a dedicated Bot account (a message you asked for still asks before each send), logging in with a single saved account.
- **Still asks or refuses**: sending or writing as your own account (the default for all connections unless you switch a custom MCP connection to a dedicated Bot account), paid image and video generation, commands that publish or push, local Docker commands, security setting changes proposed by Pi, permissions set to Never, privilege escalation (such as sudo), dangerous operations, writes outside working folders, apps that can't be operated, unauthorized local network and loopback addresses, protected skill and data folders, read-only reference folders.
- Actions allowed by auto-approve appear in the activity records. Turning it off restores the usual permission rules. Where there is a sandbox, commands still run inside it.
- When Pi hands out work, **Auto-approve this task** (ticked by default) does the same in the receiving Bot's task topic; see [2 · Bots and roles](02-bots-and-roles.md#let-pi-manage-bots-and-assign-work).

## Command isolation (sandbox)

Commands Bots run are kept in a sandbox by default: they can write only to working folders, can't see passwords or keys, and can only reach allowed websites.

| System | What isolates commands |
|---|---|
| macOS | The system's built-in sandbox; nothing to install |
| Linux | `bubblewrap` and `socat`, which you install first (see [1 · Install](01-getting-started.md#linux)) |
| Windows | WSL2 first; the Windows native sandbox if WSL2 isn't available; otherwise no isolation, and Pi Bot asks more often before running commands |

On Linux, commands that need isolation don't run while `bubblewrap` is missing. Open Settings › Permissions, click **Install bubblewrap**, then **Check again**. If there is no install button, ask your administrator to install it first:

![The Permissions page on Linux when bubblewrap is missing](../images/en/linux-isolation-missing.png)

When the sandbox blocks a command, the Bot explains why and can ask you to confirm running it once outside isolation. That card always needs your explicit permission. If you never want that offer, turn on **Strict isolation** in Settings › Permissions › Advanced. While it is on, saved permissions and lists for running directly are paused, and external agents can't run without isolation.

![Confirmation card for running a command outside the sandbox](../images/en/approval-outside-sandbox.png)

## Command isolation on Windows

The first time it's needed Pi Bot asks **Isolate the Bot's commands?** You can also set it up in Settings › Permissions › **Windows command isolation**.

### With WSL2 (recommended)

1. If WSL is off, click **Enable WSL**. Windows asks for administrator approval and may need to restart afterwards.
2. Click **Turn on isolation** to use Pi Bot's own distribution. It downloads a small Linux system and common tools (Python, Node, npm, Git, curl), about 51 MB in total and about 130 MB installed. A slow download switches to another mirror by itself, and you can cancel; if it fails, what was already downloaded is kept for the retry.
3. Four checks follow: blocking Windows programs, hiding other drives and folders, isolating the network, and restricting file access. Isolation turns on only if all pass.

You can also **Change distribution** to a WSL2 distribution you already have. Pi Bot then installs only `bubblewrap` in it if needed, no other tools; without `socat`, commands there can't go online.

PowerShell, `.exe` programs, background commands and folders on network drives don't run inside WSL and still ask you first.

### With the Windows native sandbox

If WSL isn't available, Pi Bot offers to **Turn on Windows sandbox**, which takes one administrator confirmation. It creates a hidden restricted local account (`srt-sandbox`) to run commands; the firewall rules apply to that account only and don't affect your own browsing. Some tools that rely on Windows' built-in encryption can't go online inside it (for example `curl.exe`, `winget`, `dotnet restore`, `cargo`); a card then asks whether to run that one command outside the sandbox. You can **Turn off Windows sandbox** on the same page at any time.

### With neither

The Permissions page shows **Not isolated**. Pi Bot still works; it just asks more often before running commands. Commands it can verify as read-only and within your file permissions still run directly, such as listing files with `dir` or `Get-ChildItem` or reading a file with `type`. To be asked less, trust a project folder, or confirm everything once at the start of a task.

The first time you turn on auto-approve mode on a Windows computer without isolation, Pi Bot explains this and asks for your consent. After that, topics with auto-approve mode on can run ordinary read-only commands and deletes inside the Bot's own folder directly; other deletes, writes, dangerous commands, network shares and protected locations still require confirmation or are blocked. To withdraw consent, choose **Withdraw** next to **Auto-approve runs commands directly on Windows** in Settings › Permissions.

### Messages and what to do

| Message | What to do |
|---|---|
| WSL is still starting or isn't responding | The command didn't run; try again in a few seconds |
| Virtualization is off or unavailable | Turn on hardware virtualization in BIOS/UEFI and check again, or use the Windows native sandbox |
| socat is missing in WSL | Set up isolation again, or install it in your own distribution |
| The common tools did not finish downloading | Check your connection and try again |

## Judgment model (Jev)

![Judgment model (Jev) settings](../images/en/settings-judgment.png)

Jev is a small model from the company TypeSafe. It doesn't chat; it answers questions such as "is this so, and how likely?". Pi Bot can use it for an extra check, or to ask you less often. It is **off by default** and needs your own TypeSafe API key. While it's off, offline or too slow, Pi Bot works by its usual rules.

1. Open Settings › Judgment model (Jev), enter the key and click **Save key**.
2. Turn on **Enable judgment model**, read what is sent and to whom, and click **I understand, enable**.
3. Click **Test connection**; it sends only one made-up question.
4. Turn on the checks you want. Each one is off by default.

| Check | What it does |
|---|---|
| Tools or chat | When it is sure you are just chatting, tools aren't loaded for that turn and the reply is faster |
| Fast dispatch | A group message that clearly belongs to one member goes straight to that member |
| Stall brake | Pauses a group when members repeat themselves without progress, and waits for you |
| Risk review | Asks you once more when an action looks risky. It only ever makes things stricter |
| Risk labels | Marks approval cards with risks such as deleting, sending out or spending money |
| Draft equality | Stops a send when the text no longer means what you confirmed |
| Private data | Stops a draft that very likely contains a phone number, ID number or key |
| Unsupported claims | Stops a draft that very likely contains facts you never gave |

**Automatically allow low-risk operations** is a separate switch and works only with both Risk review and Risk labels on. It covers only reading files, writing in the working folder, reading web pages, and read-only or test commands in the sandbox without network access. Writes outside the working folder, deleting, publishing, paying, installing software and changing system settings are never allowed automatically. The work receipt says how many actions were allowed this way; **Always ask for this type** brings the question back.

Judgments can be wrong. They are an extra check and don't replace a look of your own. Once enabled, the checks you pick send small excerpts to TypeSafe in the United States; the [privacy notes](../../privacy/en/outbound-connections.md#judgment-model-jev) list exactly what. You can change these settings on the phone too.

## Computer use

Bots can operate apps on your computer the way a person does (press buttons, fill in fields, take screenshots). Each task asks with an approval card first, where you tick the apps it may use and how long the grant lasts (this task, today or always); with **Always**, similar tasks later don't ask again. **Ask me before using my mouse and keyboard** is ticked by default: when a step needs the foreground, moves your mouse, or needs to pull forward a minimized or Stage Manager window, the Bot asks first and you choose **Allow** or **Skip this step**. If the window is on another desktop or behind a full-screen app, the Bot tells you to switch to it.

While a Bot operates your computer, **Pause** and **Stop** buttons sit in the **Live Island** at the top of the screen (even if you turned the Live Island off in General settings). **Stop** there, or the global shortcut (⌃⌥⌘. on macOS, Ctrl+Alt+Shift+. on Windows and Linux), ends the whole task at any time. **`Esc`** stops it only while the island says **Press Esc to stop**. The settings are in Settings › Computer use:

![Computer use](../images/en/settings-computer-use-1.png)

- **In use now**: which Bot is operating the computer, with a way to stop it.
- **System permissions** (macOS): Accessibility, Screen Recording, Automation. Windows needs no extra permission, but windows running as administrator can't be controlled. Linux needs none in an X11 session. Computer use isn't supported in a Wayland session yet. If the login screen offers an X11 (Xorg) session, log out and choose it. GNOME on newer Ubuntu (from 25.10) and Fedora (from 43) no longer has one, so computer use isn't available there yet. Chats, files, commands and web pages through the Pi Bot browser extension aren't affected.
- **Stop anytime**: a **Global shortcut** (⌃⌥⌘. on macOS, Ctrl+Alt+Shift+. on Windows and Linux) stops every task that is using the computer and revokes the current permission.
- **Apps Bots can't use**: password managers, terminals and system security apps are **Always blocked**; chat and mail apps are in **Added by you** by default and can be removed; **Add app** adds more.
- **Step screenshots**: keep for 3, 7 or 30 days; they're deleted automatically when they expire.

![Apps Bots can't use](../images/en/settings-computer-use-2.png)

## Activity records

**Log** in the sidebar opens the activity records: every approval, run and outgoing action is written here in plain language (including where each run started and which device ran it), only on this computer, and records remain after a Bot is deleted. Filter by Bot, time and type, and toggle **Show internal events** when troubleshooting.

![Activity records](../images/en/activity-log.png)

Audit records are kept for 90 days. To send logs to the developers, use your avatar › Report a problem › Export logs (no chat content or keys).

## Sandbox doctor

For blocked commands, certificate errors or network failures, run the installed app from a terminal. This opens no window, starts no brain database writer, and does not change permissions, logins or settings. Your running Pi Bot can stay open.

macOS (invoke the executable directly to see output):

```sh
"/Applications/Pi Bot.app/Contents/MacOS/Pi Bot" --sandbox-doctor
```

Windows (PowerShell; adjust the installation path; the pipeline waits for the report):

```powershell
& "$env:LOCALAPPDATA\Programs\Pi Bot\Pi Bot.exe" --sandbox-doctor | Out-String
```

Linux (`pi-bot` after installing the `.deb`; otherwise from the extracted app directory, or substitute your downloaded AppImage filename):

```sh
./pi-bot --sandbox-doctor
# Or
./Pi-Bot.AppImage --sandbox-doctor
```

The report lists pass, fail or skip, duration, denial rules and fixed error features. It checks command isolation, HTTPS certificates, macOS system proxy lookup, scratch workspace writes, protected names and domain denials. Names are resolved by the sandbox proxy; the HTTPS check covers that resolution and connection path, with no separate direct DNS check. It uses its own temporary folder and a fixed network profile allowing only `example.com`, with an attempt to reach `example.org` to verify blocking. It does not read your network settings or establish whether a particular Bot's permissions are correct. These public test sites receive diagnostic requests, with no chat, file content or keys; no tools are installed. On Windows this check doesn't cover WSL isolation or the native sandbox: containment checks are skipped, and other passing checks do not prove isolation. See Settings › Permissions › Windows command isolation for the isolation status there.

The report contains fixed codes and features, without raw commands, PATH, accounts, chat or file content, and can be copied to developers. Network, proxy or test-site outages can also cause failures. Temporary files are deleted after confirmed cleanup; if process cleanup cannot be confirmed, the command fails and retains its temporary folder instead of deleting files still in use. Exit code `0` means no failed items; `1` means a failed or incomplete check. Interrupting stops and cleans up this check.

## Example: approve a command once for this project

![Review the project folder and command before allowing this run](../images/en/approval-command.png)

1. Below the message box, verify that the working folder is the test project. Add reference-only directories as read-only.
2. In Settings › Permissions, set Commands inside the sandbox to Ask every time. Check the Bot's Permissions tab for a saved approval that could apply.
3. State the task and scope. For example: “List changes in the current Git working tree. Tell me what command you plan to run first. Leave the files alone.”
4. If an approval card appears, expand Why am I asked? Check the exact command, working directory, and program. Choose Allow for one run, without ticking Remember this permission. Deny if the scope is wider than expected, then tell the Bot what is acceptable.
5. Open Activity records and filter by Bot and action type to find the decision. For file changes, open Changes to inspect the actual diff.

### When an approval card does not appear

- **The action completed immediately.** Commands in the sandbox don't ask by default. Check its recorded decision, saved approvals for the Bot, and auto-approve mode for the conversation. To return to interactive approval, revoke the relevant approval and check the conversation mode.
- **The Bot is waiting.** Look for a card in the chat, or open the Inbox for approvals generated by a routine. Check that the request still belongs to the task before deciding.
- **The action was denied immediately.** Review whether a permission or a system limitation applied. Group permissions can narrow a member's permissions, and remote approval depends on the request. Then request an action within the allowed scope.
