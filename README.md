# Pi Bot

**An open-source, local-first AI agent team for your desktop.** Named AI Bots work on your own
computer: chat with one or put several in a group chat, and they plan, run commands, edit files,
browse the web and use your computer, while every risky step waits for your approval. Runs on
macOS, Windows and Linux, with an Android app. Built on the [pi](https://github.com/earendil-works/pi)
agent kernel.

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <a href="https://github.com/w01fb0ss/PiBot/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/w01fb0ss/PiBot?include_prereleases"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Android-lightgrey">
  <a href="https://pibot.space"><img alt="Website" src="https://img.shields.io/badge/website-pibot.space-8b5cf6"></a>
  <a href="https://pibot.space/en/guides/"><img alt="Docs" src="https://img.shields.io/badge/docs-pibot.space%2Fen%2Fguides-0ea5e9"></a>
</p>

<p align="center">
  <a href="docs/assets/pibot-intro-60s.mp4"><img src="docs/assets/pibot-intro-15s.gif" width="800" alt="Pi Bot in 15 seconds (click for the 60-second video with sound)"></a>
</p>

<p align="center">▶ <a href="docs/assets/pibot-intro-60s.mp4">Watch the 60-second video</a> · <a href="https://pibot.space">Download</a> · <a href="docs/guide/README.md">User guide</a> · <a href="https://pibot.space/en/guides/">Online docs</a></p>

[English](README.md) · [中文](README.zh-CN.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

Pi Bot is a desktop app in which a team of named Bots works on your own computer. You chat with a
Bot directly or put several in a group chat, give them a working folder, and they plan, run
commands, edit files and hand work to each other, while every risky step waits for your approval.
The "brain" runs on your machine too: chats, files, memory and keys stay local, and only the
model provider you choose sees the prompts you send.

Website and downloads: <https://pibot.space> · User guide: [docs/guide](docs/guide/README.md) · Online docs: <https://pibot.space/en/guides/>

## Sponsors

<a href="https://modelgo.ai/?utm_source=pibot&amp;utm_medium=sponsorship&amp;utm_content=website&amp;campaign_id=pibot&amp;ad_group_id=website" target="_blank" rel="noopener noreferrer">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/modelgo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/sponsors/modelgo-light.svg" />
    <img src="docs/assets/sponsors/modelgo-light.svg" alt="ModelGo" height="36" />
  </picture>
</a>

One API key, every model.

## What's new in v0.1.0

Pi Bot's first public beta brings conversation import, task assignment, group collaboration and
cross-device progress into one workflow.

- **Desktop Live Island and browser.** Keep track of background work while switching windows.
  Connect the Pi Bot Browser extension to let Pi work with pages and tabs in your own browser.
- **Conversation import and memory.** Bring in chat exports or local agent sessions, continue an
  imported topic and review or undo changes to what Pi remembers.
- **Task assignment and group collaboration.** Ask Pi to assign work to Bots, follow group plans
  and review approvals from desktop or Android.
- **Models and media.** Choose models per topic or group step, generate batches of images and run
  approved video jobs in the background. Try the Media Desk and Image Inspiration Library.
- **Connections and skills.** Use slash commands to find available apps, skills and MCP servers,
  and connect local document folders as knowledge libraries.

[v0.1.0 on GitHub](https://github.com/w01fb0ss/PiBot/releases/tag/v0.1.0) ·
[Full release notes](https://pibot.space/en/releases/#v0.1.0)

## What it does

- **Bots and roles.** Create Bots with a name, a role (developer, researcher, writer, translator,
  …), their own model, skills, permissions and memory.
- **Direct and group chats.** A group has a coordinator that plans, hands steps to members and
  collects the results; you confirm the plan before it runs.
- **Working folders and changes.** Bots work inside folders you choose. Every change is listed,
  reviewable and, on macOS, restorable from automatic checkpoints.
- **Approvals and permissions.** Every tool call goes through one policy engine. Commands run in
  a sandbox ([`@anthropic-ai/sandbox-runtime`](https://github.com/anthropics/sandbox-runtime)),
  and approvals, commands and anything sent outward are written to an audit log.
- **Routines and to-dos.** Scheduled, folder-triggered and connection-triggered tasks.
- **Connections.** Apps, MCP servers, skills and knowledge bases.
- **Models.** Local models through Ollama, OpenRouter, your own API keys, and supported
  subscription sign-ins.
- **More devices, optional.** An Android app, runners on other computers or servers, a relay you
  can host yourself, and use from editors over ACP.

Pi Bot runs on macOS 13 Ventura or later, Windows 10 / 11 and 64-bit Linux. It has no telemetry,
and Pi Bot's own servers never receive your chats or files. Besides the model provider you choose,
it connects only for update checks, the websites and searches your Bots use, and features you turn
on (phone, runners, connections), each explained first. See
[docs/privacy](docs/privacy/en/outbound-connections.md) for every outbound connection.

## Install

Download the desktop app from <https://pibot.space>, then follow
[Getting started](docs/guide/en/01-getting-started.md).

## Build from source

Requirements: Node from [`.nvmrc`](.nvmrc) and pnpm 12.

```sh
git clone https://github.com/w01fb0ss/PiBot.git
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
| `apps/mobile` | The Android app (React Native + Expo) |
| `apps/relay` | The relay for phone and runner connections (Cloudflare Worker) |
| `apps/runner`, `apps/cli` | The headless runner and command-line entry |
| `apps/plugins` | Bundled plugins (MCP and/or skills) |
| `packages/teams/builtin` | The roles and groups bundled for offline use; the full role library is [pibot-roles](https://github.com/w01fb0ss/pibot-roles) |
| `packages/*` | The brain and its capabilities, in five layers; see [AGENTS.md](AGENTS.md) |
| `docs/guide`, `docs/privacy` | User guide and outbound-connection notes |
| `tests`, `tools` | End-to-end suites, the fake model and development tools |

The agent kernel is [pi](https://github.com/earendil-works/pi), pinned as an npm dependency and
used only in `packages/agent`. The brain does not depend on Electron, so the same code runs
headless.

## Community

Join the Pi Bot Telegram group to ask questions, share what your Bots are doing and hear about new releases first: [t.me/+zzEe3q-8QflkOTJl](https://t.me/+zzEe3q-8QflkOTJl)

## Contributing

Issues and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and the rules
in [AGENTS.md](AGENTS.md) first; report security problems as described in
[SECURITY.md](SECURITY.md), not in public issues.

## Contributors

Thank you to everyone who has contributed to Pi Bot. See the
[contribution activity](https://github.com/w01fb0ss/PiBot/graphs/contributors) on GitHub.

<!-- CONTRIBUTORS:START -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top"><a href="https://github.com/w01fb0ss"><img src="https://github.com/w01fb0ss.png?size=96" width="64" height="64" alt="@w01fb0ss" /><br /><sub><b>@w01fb0ss</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/agooll"><img src="https://github.com/agooll.png?size=96" width="64" height="64" alt="@agooll" /><br /><sub><b>@agooll</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/rajnishmanitiwari"><img src="https://github.com/rajnishmanitiwari.png?size=96" width="64" height="64" alt="@rajnishmanitiwari" /><br /><sub><b>@rajnishmanitiwari</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/juemimgcd"><img src="https://github.com/juemimgcd.png?size=96" width="64" height="64" alt="@juemimgcd" /><br /><sub><b>@juemimgcd</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/Burakceliks"><img src="https://github.com/Burakceliks.png?size=96" width="64" height="64" alt="@Burakceliks" /><br /><sub><b>@Burakceliks</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/eltociear"><img src="https://github.com/eltociear.png?size=96" width="64" height="64" alt="@eltociear" /><br /><sub><b>@eltociear</b></sub></a></td>
    </tr>
    <tr>
      <td align="center" valign="top"><a href="https://github.com/coolpope"><img src="https://github.com/coolpope.png?size=96" width="64" height="64" alt="@coolpope" /><br /><sub><b>@coolpope</b></sub></a></td>
      <td align="center" valign="top"><a href="https://github.com/KGKallasmaa"><img src="https://github.com/KGKallasmaa.png?size=96" width="64" height="64" alt="@KGKallasmaa" /><br /><sub><b>@KGKallasmaa</b></sub></a></td>
    </tr>
  </tbody>
</table>
<!-- CONTRIBUTORS:END -->

## Star History

<a href="https://www.star-history.com/#w01fb0ss/PiBot&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=w01fb0ss/PiBot&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=w01fb0ss/PiBot&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=w01fb0ss/PiBot&type=Date" />
  </picture>
</a>

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and
[THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) for attributions.
