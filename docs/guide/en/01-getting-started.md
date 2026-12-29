# 1 · Getting started

Pi Bot is a desktop app where a team of named Bots works on your own computer: private chats, group chats, routines, and the folders you point them at. Chat history, settings and keys stay on this computer. Conversation content only leaves it when you use an online model, and then it goes to the provider you chose.

On this page:

- [System requirements](#system-requirements)
- [Install](#install)
- [First launch: the welcome flow](#first-launch-the-welcome-flow)
- [The main window](#the-main-window)
- [Next steps](#next-steps)

## System requirements

| System | Package | Notes |
|---|---|---|
| macOS | `.dmg` (one for Apple silicon, one for Intel) | Requires macOS 13 Ventura or later; in-app updates need Pi Bot in the Applications folder |
| Windows | `.exe` installer | 64-bit Windows 10 / 11 |
| Linux | `.deb` (Debian / Ubuntu), `.AppImage` (also `.tar.gz`) | 64-bit x86; use the `.deb` on Ubuntu 24.04 and later. Command isolation needs `bubblewrap` and `socat`; only the AppImage updates in-app |

You also need a model: an API key for an online provider, a ChatGPT plan, or a model running on your computer (such as Ollama). See [9 · Models and keys](09-models-and-keys.md).

## Install

Download the package for your system from the [download page](https://pibot.space/en/download/).

### macOS

1. Open the `.dmg` and drag **Pi Bot** into the Applications folder.
2. Open Pi Bot from Applications or Launchpad.
3. Starting with 0.2.1, the macOS DMG is signed with an Apple Developer ID and notarized by Apple, so it opens normally. An installed 0.2.0 still updates in the app as usual (your data stays). The first time it runs as the notarized build (after installing the DMG over an older version, or after the later in-app update that switches over), choose **Always Allow** if macOS asks for Keychain access, and re-enable Accessibility and Screen Recording in Settings › Computer use; if Pi Bot already shows as on in System Settings but Pi Bot still says off, remove it from that list with − and add it back with +. For older unnotarized builds that say macOS can't verify Pi Bot, try opening it once and click **Open Anyway** under System Settings › Privacy & Security (see [Apple Support instructions](https://support.apple.com/en-us/102445)).

Pi Bot keeps running after you close the window; you find it in the menu bar (see [Tray and background](#tray-and-background)).

### Windows

1. Run the installer. The wizard is available in English and Chinese.
2. Choose to install for yourself or for all users; you can change the folder. Desktop and Start menu shortcuts are created by default.
3. The last page can start Pi Bot right away.
4. If Windows SmartScreen stops the installer, click **More info › Run anyway**.

Uninstalling keeps your data (chats and keys live in the data folder, see [12 · Updates and data](12-updates-and-data.md)); deleting it is up to you.

### Linux

**Debian / Ubuntu (`.deb`, recommended on Ubuntu 24.04 and later)**

1. Install it with apt, which also installs the command isolation tools (`bubblewrap`, `socat`): `sudo apt install ./PiBot-*.deb`
2. Open Pi Bot from the applications menu, or run `pi-bot` as a regular user (not with `sudo` or as root).

The package installs to `/opt/Pi Bot` and adds an AppArmor profile, `/etc/apparmor.d/pi-bot`. Ubuntu 24.04 and later restrict unprivileged user namespaces by default; the profile lets Pi Bot, and the programs it starts, create the user namespaces its process sandbox needs, the way the Chrome and VS Code profiles do. It changes no system settings. `sudo apt remove pibot` removes the profile with the app; your data stays. The `.deb` doesn't update in-app: install the new version's `.deb` the same way.

**AppImage (other distributions)**

1. Make the AppImage executable: `chmod +x PiBot-*.AppImage`, then run it. It needs the usual FUSE support of the desktop (`fusermount3`).
2. Install the command isolation tools (used when Bots run commands):
   - Debian / Ubuntu: `sudo apt install bubblewrap socat`
   - Fedora: `sudo dnf install bubblewrap socat`
3. Run it as a regular user: not with `sudo` or as root, and without `--no-sandbox`.

If the AppImage can't start safely because of the user namespace restriction, it shows a page that points to the `.deb` and gives the AppArmor profile to add by hand; follow one of them, then open Pi Bot again. If an in-app update changes the AppImage's file name, set up the profile again as the page shows. Rename the file to `PiBot.AppImage` before you set it up, and later updates won't need this again.

![The explanation shown when the AppImage can't start safely](../images/en/linux-start-refused.png)

## First launch: the welcome flow

The first launch walks you through a few steps in about two minutes: **Intro → Model → Helper → Permissions → Chat**. The Permissions step is left out when the system needs no extra permission (Windows, and macOS or Linux where everything is already granted). **Back** returns to the previous step at any time, and you can skip the later steps.

### 1. Meet Pi Bot

![Welcome](../images/en/welcome-intro.png)

This page covers three things: a team of Bots, your data stays on your computer, and you approve what matters. Pick the **Language** and **Appearance**; both can be changed later in Settings. Click **Start**.

### 2. Choose a model

"Which model should Pi think with?" offers these sources. Pick one you already have:

- **Recommended · OpenRouter**: one account for many models, free ones included. Click **Sign in & connect**, sign in and approve in your browser, and you come back connected, with no key to copy. If you already have a key, choose **Paste a key**. Messages go to OpenRouter, then to the model's vendor. See [Connect OpenRouter without copying a key](09-models-and-keys.md#connect-openrouter-without-copying-a-key).

  ![OpenRouter](../images/en/welcome-model-openrouter.png)

- **ChatGPT plan**: use your ChatGPT plan's allowance, no API key needed. Click **Sign in with ChatGPT** and sign in in your browser (details in [9 · Models and keys](09-models-and-keys.md#sign-in-with-a-chatgpt-plan)).

  ![ChatGPT plan in the welcome flow](../images/en/welcome-model-chatgpt.png)

- **Local · Ollama**: the model runs on this computer, offline and free. Install Ollama and download a model; this page finds it by itself, or click **Check again**. **How to pick a model** has suggestions by memory size.

  ![Local Ollama](../images/en/welcome-model-ollama.png)

- **I have an API key**: paste it and Pi Bot works out which provider it belongs to and checks it once; an invalid key isn't saved. Some providers share a key format, and then you pick one. For a company gateway, cloud credentials or a local server, use **Choose from list**.

  ![Use my API key](../images/en/welcome-model-apikey.png)

Model services from sponsors are labelled as such and use their own key.

Not sure yet? Click **Look around first, set up later**. Bots can't reply until a model is set up, and the chat reminds you.

Keys are encrypted with this computer's system secret store and never shown again.

**If you already use a coding assistant**: when this computer has an external agent such as Codex or Claude Code, an extra line appears at the top of the model step. Click **Start with it instead of setting up a model** to pick an external agent and chat right away with its own account and allowance. Built-in helpers need a model for Pi, so the Helper step is skipped in that case. You can set up a model for Pi in Settings at any time. See [2 · External agents](02-bots-and-roles.md#external-agents).

**Network proxy**: in some regions, model services such as Google and OpenAI need a proxy. This page shows how Pi Bot connects now; click **Change proxy** to enter an address. When a model can't be reached, the error offers **Set up a network proxy** or **Retry with this proxy**. You can change it later in Settings › Data & network › Network proxy (see [9 · Models and keys](09-models-and-keys.md#local-models-and-custom-gateways)).

### 3. Add a helper

![Pick a Bot](../images/en/welcome-first-bot.png)

Pick the role you'll use most, rename it if you like, and click **Invite …**; that Bot joins Pi in the sidebar. **More roles** shows every built-in role. If a model is set up and this computer has an external agent, you can invite that here too. To skip, click **Not now, just Pi**.

### 4. System permissions

This step asks whether Bots may use apps on this computer. On macOS, turn on:

- **Accessibility**: press buttons and fill in fields.
- **Screen Recording**: see the windows of apps you allow, not the whole desktop.

![System permissions](../images/en/welcome-permissions.png)

After you turn them on in System Settings, come back; the page checks by itself. If it doesn't change, click **How to fix**. Screen Recording takes effect after Pi Bot reopens once: click **Reopen now** and you return to this step.

If you don't need computer use, click **Not now**; you can turn it on later in Settings › Computer use. The **Automation** permission, which lets Bots script System Events and Finder, is there too. Windows needs no extra permission; Linux needs none in an X11 session; computer use isn't supported in a Wayland session yet.

### 5. Start chatting

![Meet Pi](../images/en/welcome-meet-pi.png)

Click a suggestion to send it, or type your own. When you have both Pi and another Bot, choose who to talk to first.

## The main window

![Main window](../images/en/main-window.png)

- **Sidebar**: the search box (⌘ / Ctrl + K) finds Bots, groups, message text and files; "+" creates a Bot, group chat or sidebar group, or imports a file; **Inbox**, **Routines** and **Log** sit below, then your Bots and group chats. The number on **Inbox** counts only what is waiting for you.
- **Bottom left**: your avatar, **Connections**, the Settings gear (⌘ / Ctrl + ,) and an update card when there is a new version. The avatar menu has Change avatar, About you, Appearance, Language, Text size, Check for updates, Report a problem and About Pi Bot.
- **Top of the chat**: the Bot's name (opens its profile) and the current topic, with **New topic** and the buttons for tasks, changes and the browser on the right.
- **Below the message box**: the folder, the model, the thinking level, and how this message is handled (Execute / Plan only), all adjustable before you send. Auto-approve mode also shows here while it is on.
- **Right panel**: four pages, Changes, Tasks, Browser and Preview (see [3 · The right panel](03-chatting.md#the-right-panel-tasks-changes-browser)).

![Profile and app menu](../images/en/app-menu.png)

After an upgrade from an older version, some buttons have moved. A short tip appears the first time you see a new position; click **Got it** and it won't come back.

Dark appearance examples:

![Dark appearance: group chat](../images/en/dark-group.png)

![Dark appearance: Connections · Skills](../images/en/dark-skills.png)

### Settings

Click the gear at the bottom left to open Settings, and press Esc to return. You can search on the left. Most changes apply at once and show **Saved** at the top right.

| Group | Pages |
|---|---|
| (top) | General, Models & API keys |
| Security | Permissions, Judgment model (Jev), Computer use, Browser |
| Automation & devices | Routines, Remote access |
| This computer | Data & network |

### Quick ask

Press **Option + Space** (macOS) or **Alt + Space** (Windows, Linux) in any app and an input bar appears, so you can ask a Bot or external agent without switching to Pi Bot.

1. It asks the Bot you used last; the name is shown left of the text. To ask another one, type @: keep typing to filter the list, choose with ↑ ↓ and press Enter. Clicking the name opens the same list.
2. Type your question and press Enter to send. Shift + Enter adds a line; Esc or the shortcut again closes the bar (while the list is open, Esc closes the list first).

![Quick ask: the Bot list after typing @](../images/en/quick-ask.png)

- **Attach screen** captures the display the pointer is on and sends it with your message to the model that Bot uses. The capture includes every window and notification visible at that moment; you can remove it before sending. On macOS, Pi Bot needs the Screen Recording permission first.
- **Open chat after sending** opens the main window for the reply and remembers your choice.
- **Talk** starts a voice conversation with the Bot shown on the left, in its current topic. The bar closes, the main window stays where it is, and the live island shows that the microphone is open; mute it or turn it off there. While you talk with another Bot the button says “Talk here”, and with this one “End”. First turn on voice input and download its models in Settings › Voice. To start talking with the shortcut itself, turn on Settings › General › Start talking right away (off by default).
  - Say “stop reading” to silence the current reply while Pi Bot keeps listening. Say “mute” or “turn off the microphone” to stop listening. Pi Bot can still speak. Click the mic or press **⌘ + Shift + M** (macOS) or **Ctrl + Shift + M** (Windows and Linux) to unmute. Say “goodbye” to end the conversation and keep the task running.
  - When Pi assigns several tasks in one reply, use their receipt numbers. Try “pause the second task”, “stop task 1” or “how are both tasks doing?” Pausing holds further actions. Writing may continue. “Stop all tasks” refers to that batch only. Open a receipt to check ambiguous names, group tasks or actions that need fresh confirmation.

The message goes to that Bot's current topic. You can't send to a group or attach other files here. The shortcut can't be changed; if another app already uses it, Settings says so. On Linux with Wayland, the system may refuse global shortcuts. The switch is Settings › General › Global quick ask, on by default.

### Tray and background

When you close the window, Pi Bot keeps running in the background: routines and the phone connection keep working. Click the icon in the macOS menu bar or the Windows tray for a small popup:

![The tray popup: what needs your action and common commands](../images/en/tray-window.png)

- **Needs action**: what is waiting for your approval or decision; click an item to open its chat.
- **Now**: tasks in progress with the current step and time, each with **Stop**.
- **Routines**: the next one, and a way to pause all routines (1 hour, until tomorrow morning, or until you resume).
- **Stop all computer control**: appears while a Bot is using the computer.
- **New chat**, **Open Pi Bot**, **Close window** and **Quit completely**. After you quit completely, routines stop and your phone can't connect to this computer.

The popup shows chat titles, which others can see when you share your screen. Linux uses a regular system menu with similar content. GNOME needs the AppIndicator extension to show the icon; without it, open Pi Bot again from the app list to get the window back.

In Settings › General › Startup you choose what happens when you sign in to the computer (Don't start / Open window / Background only) and whether to keep the icon (**Stay in the menu bar when the window closes**, or **Stay in the tray when the window closes** on Windows and Linux).

### Live island

When Pi Bot is not in front, a small pill appears at the top centre of the screen while Bots work, with each busy Bot's avatar, name, what it is doing and for how long. Drag it anywhere and Pi Bot remembers where you put it. When several Bots are busy, flip through them with the arrows or the mouse wheel; click to open that chat, task or card.

When something waits for you, an ordinary one-time confirmation can be answered right there with **Allow** or **Deny**, for example sending a draft, a calendar change or a command in the sandbox. High-risk steps, sign-ins and commands outside the sandbox can only be denied there, or opened with **Review in window**.

**While a Bot uses the computer**, the controls appear here too so you can stop it at any time, even if you turned Live Island off. If a window was minimised, for example, you can click **Bring to front and continue** or **Done, continue**.

In Settings › General › Live Island you can:

- turn it on or off (on by default);
- under **Display**, choose **Avatar and task** or **Avatars only**;
- under **Show**, tick what it shows: Direct chats, Group task steps, Routines, Waiting for you (all on by default);
- set **Opacity**; it stays at 60% or more during computer use;
- click **Reset to top center** to put it back.

It never shows message text or file contents, and it goes away when you return to the Pi Bot window. Live Island is desktop only (macOS, Windows, Linux on X11). Wayland sessions on Linux can't keep a small window at the top of the screen, and Settings says so.

## Next steps

- Create more Bots: [2 · Bots and roles](02-bots-and-roles.md)
- Start chatting and give Bots work: [3 · Chatting](03-chatting.md)
- Let Bots work in your project: [4 · Working folders and changes](04-folders-and-changes.md)
