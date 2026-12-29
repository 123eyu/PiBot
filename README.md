# Pi Bot

**Pi Bot is an open-source desktop app for running a team of AI Bots on your computer.**
In one group chat, ask Claude Code or Codex to change the code and another Bot to run the tests. You review the plan and can approve
steps from Android or iOS (TestFlight) while you're away.

**[Download Pi Bot](https://pibot.space)** · [GitHub Releases](https://github.com/pibotspace/PiBot/releases) · [Getting started](docs/guide/en/01-getting-started.md)

Already using [pi](https://pi.dev)? Run `pi install npm:pibot-desktop`, then type `/pibot` in pi to open the app.

[English](README.md) · [中文](README.zh-CN.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <a href="https://github.com/pibotspace/PiBot/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/pibotspace/PiBot?include_prereleases"></a>
  <a href="https://www.npmjs.com/package/pibot-desktop"><img alt="pibot-desktop monthly downloads" src="https://img.shields.io/npm/dm/pibot-desktop?label=npm&amp;logo=npm&amp;color=cb3837"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Android%20%7C%20iOS-lightgrey">
  <a href="https://pibot.space"><img alt="Website" src="https://img.shields.io/badge/website-pibot.space-8b5cf6"></a>
  <a href="https://pibot.space/en/guides/"><img alt="Docs" src="https://img.shields.io/badge/docs-pibot.space%2Fen%2Fguides-0ea5e9"></a>
</p>

<p align="center">
  <a href="docs/assets/pibot-intro-60s.mp4"><img src="docs/assets/pibot-intro-15s.gif" width="800" alt="Pi Bot in 15 seconds (click for the 60-second video with sound)"></a>
</p>

<p align="center">▶ <a href="docs/assets/pibot-intro-60s.mp4">Watch the 60-second video</a> · <a href="docs/guide/README.md">User guide</a> · <a href="https://pibot.space/en/guides/">Online docs</a></p>

## Sponsors

<a href="https://modelgo.ai/?utm_source=pibot&amp;utm_medium=sponsorship&amp;utm_content=readme&amp;campaign_id=pibot&amp;ad_group_id=readme" target="_blank" rel="noopener noreferrer">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/modelgo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/sponsors/modelgo-light.svg" />
    <img src="docs/assets/sponsors/modelgo-light.svg" alt="ModelGo" height="36" />
  </picture>
</a>

One API key, every model.

## What's new

**v0.4.1** · [See GitHub Releases](https://github.com/pibotspace/PiBot/releases)

- **Voice delegation.** Give Pi several tasks, pause one by number and ask for the result in the same chat.
- **Browser drag and drop.** Ask a Bot to move an item in the built-in browser.
- **Startup and task tracking.** Model and permission setup no longer keep re-rendering. The In progress tab keeps its normal polling interval as tasks start.

<details>
<summary>Full v0.4.0 release notes and known limits</summary>

**v0.4.0**
- **Computer use with fewer interruptions.** Bots can work in the background on macOS, Windows and
  Linux with X11, with the Bot’s small avatar at its pointer. When they need your mouse or keyboard,
  they normally ask first and try to return you to your window afterward. Pi Bot checks filled forms, saves and file name changes in Finder
  and File Explorer.
- **Voice input on your computer.** Turn it on and download the models in Settings › Voice. Press
  ⌘⇧M on Mac or Ctrl+Shift+M on Windows and Linux to dictate into chat. With both models, the
  default shows words as you speak and revises them at pauses. Accurate only shows text after you
  finish. Audio stays on your computer.
- **Conversation mode.** Talk to a Bot while it works, even from another app. Say “stop” to end the
  task, “wait” to pause, “continue” to resume or “goodbye” to turn the mode off. The first message
  waits briefly with Undo unless you start with the Bot’s name. The Bot can answer aloud in
  Chinese and English. The mode starts off each time you open Pi Bot and listens until muted or
  switched off.
- **Choices and approvals.** Say an option’s name to choose it. Say “no” to decline an approval,
  including a high-risk one. To agree, click Allow on the Live Island or in the Pi Bot window.
  High-risk approvals on the island require a separate confirmation click.
- **One question for every send.** When you ask a Bot to send a message or mail, typed or by voice,
  Pi Bot asks once for each send it recognizes, scheduled sends and YOLO included. The card opens
  with its details. Your own routines run as before.
- **Stop ends the whole task.** During computer use, Stop on the Live Island now ends the task and
  the background commands it started.
- **More control over files.** Pi Bot asks before listing or searching your whole home folder or a
  drive’s top folder, even in YOLO. It can also ask before reading files you didn’t mention in
  Desktop, Documents or Downloads. Existing permissions and your own routines can affect these checks.
- **Queue messages for external agents.** While an external agent such as Claude Code, Codex or
  Antigravity is busy, you can keep typing or talking. Your messages wait and run in order after its turn.
- **More models.** Claude Opus 5.6, Sonnet 5.6 and oMLX for local models on Apple silicon Macs. With
  a model on your own computer, loading more tools during a task no longer makes it read everything
  again, and it keeps its tool list when a long chat is compacted.
- **Messages from your phone.** If the phone goes offline while adding a message for a busy Bot, the
  message no longer runs twice after it reconnects.

**Known limits**
- Conversation mode can’t tell people apart. It may take another person’s words or video dialogue
  as orders. A command that lists installed programs can send their names to the model.
- Spoken tasks inside web pages, such as searching and then opening or playing something, can be
  slow and may not finish if that browser has no Pi Bot extension connected. Connect the extension
  or type the task instead.
- Use Stop to end a task. Moving the mouse or typing may leave it running. A click or paste already
  on its way may still go through. In your own browser, update the Pi Bot extension once 0.0.4.7
  is available. Stop then acts sooner, and in rare cases it keeps a click or an upload from being
  sent twice.
- A stop more than 2 seconds after a task ends leaves its background commands running.
- The send card can’t always name the recipient, and a send hidden in a script may be missed. Line
  breaks typed into a Thunderbird mail are refused.
- After you connect WeChat in 0.4.0, you can’t go back to 0.3.0.
- If Pi Bot on the computer restarts while your phone is offline, a message added for a busy Bot can
  still run twice.
- Linux computer use requires X11. Wayland isn’t supported. Windows and Linux on ARM haven’t been
  tested on physical devices.

Earlier versions: [release notes on the website](https://pibot.space/en/releases/) ·
[all releases on GitHub](https://github.com/pibotspace/PiBot/releases)

</details>

## What it does

Pi Bot lets you bring Claude Code or Codex into a group chat, split work across Bots and review results on your own computer, without setting up a cloud workspace.

| Typical workflow | With Pi Bot |
|---|---|
| Ask one agent to code | Approve a plan in group chat. A coordinator assigns coding and testing to different Bots and gathers their results. |
| Type each request | **Local voice conversations.** Give instructions, ask follow-up questions, listen to replies or say “stop” to interrupt a task. |
| Switch between apps | With your permission, Bots use the open-source [PiBot Skydive](https://github.com/pibotspace/pibot-skydive) engine to operate desktop apps in the background when possible. |
| Use a hosted model | Run Ollama locally or bring your own API key. Pi Bot is open source (Apache-2.0) and has no telemetry. |
| Check each session | One policy engine checks tool calls across Bots. Commands run in a [sandbox](https://github.com/anthropics/sandbox-runtime) by default. |
| Approve at your desk | Approve, decline or check results on Android or iOS over an end-to-end encrypted connection. |

<details>
<summary>More about Bot roles, files, integrations and privacy</summary>

- **Roles.** Give each Bot a name, role, model, skills, permissions and memory. Chat privately or invite Claude Code, Codex, Cursor, OpenCode and Antigravity to a group.
- **Desktop control.** When you take over the mouse or keyboard, the Bot normally stops its input.
- **Files and audit history.** Review changes in the folders you choose. On macOS you can restore automatic checkpoints. Approvals, commands and outbound actions are logged.
- **Routines and to-dos.** Schedule tasks or trigger them through folder changes and connection events.
- **Integrations.** Connect apps, MCP servers, skills and knowledge bases. Model options also include OpenRouter and supported subscription sign-ins.
- **Other devices.** Use work locations on other computers or servers, host your own relay or connect an editor over ACP.
- **Community client.** [HarmonyOS NEXT](../../tree/community/harmony) is unofficial and maintained by its author.

Pi Bot runs on macOS 13 Ventura or later, Windows 10 / 11 and 64-bit Linux. It has no telemetry,
and Pi Bot's own servers never receive your chats or files. Besides the model provider you choose,
it connects only for update checks, the websites and searches your Bots use, and features you turn
on (phone, work locations, connections), each explained first. See
[docs/privacy](docs/privacy/en/outbound-connections.md) for every outbound connection.

</details>

## Install

Download the desktop app from <https://pibot.space>, then follow
[Getting started](docs/guide/en/01-getting-started.md).

- **macOS:** from 0.2.1, the DMG on the website is signed with an Apple Developer ID and notarized.
  An installed 0.2.0 still updates in the app as usual. Your data always stays; the first time it
  runs as the notarized build (after installing the DMG over an older version, or after the later
  in-app update that switches over), choose **Always Allow** if macOS asks for Keychain access, and
  re-enable Accessibility and Screen Recording in Settings › Computer use; if Pi Bot already shows
  as on in System Settings but Pi Bot still says off, remove it from that list with − and add it
  back with +.
- **Windows:** releases are not yet signed with a Windows code-signing certificate; if SmartScreen
  appears, click **More info › Run anyway**. Windows and Linux (AppImage) update from inside the app.

The Android app downloads from the same site. The iOS app is in public beta: install Apple's
TestFlight on your iPhone, then open https://testflight.apple.com/join/uUHRmfsu, or
[build it yourself](apps/mobile/docs/ios-build.md) with a Mac and Xcode.

Every installer is built from this repository by GitHub Actions, with `SHA256SUMS` to check it.

## Try a team template

- [Code review](examples/teams/code-review/) — Connect Claude Code for implementation and Codex for independent review with a coordinator.
- [Local research](examples/teams/local-research/) — Search a folder of notes and write a report with source references.
- [Operations review](examples/teams/ops-approval/) — Run your read-only health check and respond to eligible approvals from your phone.

## Build from source

Requirements: Node from [`.nvmrc`](.nvmrc) and pnpm 12.

```sh
git clone https://github.com/pibotspace/PiBot.git
cd PiBot
nvm use
pnpm install
pnpm dev        # start the desktop app in development
```

Set `PIBOT_DATA_DIR` to keep development data apart from an installed Pi Bot. Other commands:

| Command | Purpose |
|---|---|
| `pnpm check` | Frozen install, typecheck, lint, policy matrix and tests |
| `pnpm check:changed [base]` | The same checks limited to what changed |
| `pnpm verify` | `check`, build, renderer smoke test and the end-to-end acceptance suites |
| `pnpm build` | electron-vite build (no installer) |

## Repository layout

| Path | Contents |
|---|---|
| `apps/desktop` | The Electron app (main process, renderer, packaging) |
| `apps/mobile` | Android and iOS apps (React Native + Expo) |
| `apps/relay` | The relay for phone and work location connections (Cloudflare Worker) |
| `apps/runner`, `apps/cli` | The headless work location program (runner) and command-line entry |
| `apps/plugins` | Bundled plugins (MCP and/or skills) |
| `packages/teams/builtin` | The roles and groups bundled for offline use; the full role library is [pibot-roles](https://github.com/pibotspace/pibot-roles) |
| `packages/*` | The brain and its capabilities, in five layers; see [AGENTS.md](AGENTS.md) |
| `docs/guide`, `docs/privacy` | User guide and outbound-connection notes |
| `tests`, `tools` | End-to-end suites, the fake model and development tools |

The agent kernel is [pi](https://github.com/earendil-works/pi), pinned as an npm dependency and
used only in `packages/agent`. The brain does not depend on Electron, so the same code runs
headless. The native engine for computer use lives in its own repository,
[pibot-skydive](https://github.com/pibotspace/pibot-skydive) (Rust); release builds include a pinned version of it.

## Community

Join the Pi Bot Telegram group to ask questions, share what your Bots are doing and hear about new releases first: [t.me/+zzEe3q-8QflkOTJl](https://t.me/+zzEe3q-8QflkOTJl)

Thanks to [LINUX DO](https://linux.do/) for supporting open-source projects and giving developers
a place to share and discuss them.

## Contributing

Issues and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and the rules
in [AGENTS.md](AGENTS.md) first; report security problems as described in
[SECURITY.md](SECURITY.md), not in public issues.

## Contributors

Thank you to everyone who has contributed to Pi Bot. See the
[contribution activity](https://github.com/pibotspace/PiBot/graphs/contributors) on GitHub.

<!-- CONTRIBUTORS:START -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top"><a href="https://github.com/w01fb0ss"><img src="https://github.com/w01fb0ss.png?size=96" width="64" height="64" alt="@w01fb0ss" /><br /><sub><b>@w01fb0ss</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/Pybsama"><img src="https://github.com/Pybsama.png?size=96" width="64" height="64" alt="@Pybsama" /><br /><sub><b>@Pybsama</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/agooll"><img src="https://github.com/agooll.png?size=96" width="64" height="64" alt="@agooll" /><br /><sub><b>@agooll</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/rajnishmanitiwari"><img src="https://github.com/rajnishmanitiwari.png?size=96" width="64" height="64" alt="@rajnishmanitiwari" /><br /><sub><b>@rajnishmanitiwari</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/brainsparker"><img src="https://github.com/brainsparker.png?size=96" width="64" height="64" alt="@brainsparker" /><br /><sub><b>@brainsparker</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/yuearc"><img src="https://github.com/yuearc.png?size=96" width="64" height="64" alt="@yuearc" /><br /><sub><b>@yuearc</b></sub></a></td>
    </tr>
    <tr>
      <td align="center" valign="top"><a href="https://github.com/alexanderjeurissen"><img src="https://github.com/alexanderjeurissen.png?size=96" width="64" height="64" alt="@alexanderjeurissen" /><br /><sub><b>@alexanderjeurissen</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/juemimgcd"><img src="https://github.com/juemimgcd.png?size=96" width="64" height="64" alt="@juemimgcd" /><br /><sub><b>@juemimgcd</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/coolpope"><img src="https://github.com/coolpope.png?size=96" width="64" height="64" alt="@coolpope" /><br /><sub><b>@coolpope</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/Burakceliks"><img src="https://github.com/Burakceliks.png?size=96" width="64" height="64" alt="@Burakceliks" /><br /><sub><b>@Burakceliks</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/eltociear"><img src="https://github.com/eltociear.png?size=96" width="64" height="64" alt="@eltociear" /><br /><sub><b>@eltociear</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/799353290yx"><img src="https://github.com/799353290yx.png?size=96" width="64" height="64" alt="@799353290yx" /><br /><sub><b>@799353290yx</b></sub></a></td>
    </tr>
    <tr>
      <td align="center" valign="top"><a href="https://github.com/Suyog007"><img src="https://github.com/Suyog007.png?size=96" width="64" height="64" alt="@Suyog007" /><br /><sub><b>@Suyog007</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/wshuai190"><img src="https://github.com/wshuai190.png?size=96" width="64" height="64" alt="@wshuai190" /><br /><sub><b>@wshuai190</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/zangjietutu"><img src="https://github.com/zangjietutu.png?size=96" width="64" height="64" alt="@zangjietutu" /><br /><sub><b>@zangjietutu</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/peJoJo"><img src="https://github.com/peJoJo.png?size=96" width="64" height="64" alt="@peJoJo" /><br /><sub><b>@peJoJo</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/KGKallasmaa"><img src="https://github.com/KGKallasmaa.png?size=96" width="64" height="64" alt="@KGKallasmaa" /><br /><sub><b>@KGKallasmaa</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/xsong11"><img src="https://github.com/xsong11.png?size=96" width="64" height="64" alt="@xsong11" /><br /><sub><b>@xsong11</b></sub></a></td>
    </tr>
    <tr>
      <td align="center" valign="top"><a href="https://github.com/wuhaihua123"><img src="https://github.com/wuhaihua123.png?size=96" width="64" height="64" alt="@wuhaihua123" /><br /><sub><b>@wuhaihua123</b></sub></a></td>
    </tr>
  </tbody>
</table>
<!-- CONTRIBUTORS:END -->

## Star History

<a href="https://www.star-history.com/#pibotspace/PiBot&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=pibotspace/PiBot&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=pibotspace/PiBot&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=pibotspace/PiBot&type=Date" />
  </picture>
</a>

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and
[THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) for attributions.

---

**[Download Pi Bot](https://pibot.space)** · [GitHub Releases](https://github.com/pibotspace/PiBot/releases) · [Getting started](docs/guide/en/01-getting-started.md)

If Pi Bot is useful to you, **Star** this repository to find it again on GitHub.
