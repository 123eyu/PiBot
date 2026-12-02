# pibot-desktop

**Open [Pi Bot](https://pibot.space) from [pi](https://pi.dev) with `/pibot`.**

Pi Bot is an open-source desktop app built on pi. Instead of one agent in one terminal, a team of
named Bots works on your own computer: you chat with them one to one or in groups, they hand work
to each other, and risky steps wait for your approval, on the desktop or on your phone.

![A Pi Bot team working in a group chat](https://pibot.space/assets/shots/team-en-light.jpg)

## Install

```bash
pi install npm:pibot-desktop
```

Then type `/pibot` in pi.

| On this computer | What `/pibot` does |
|---|---|
| Pi Bot is installed | Brings Pi Bot's window to the front |
| Pi Bot is not installed yet | Says where to download it: <https://pibot.space> |

## What you get in Pi Bot

- **A team, not a single agent.** Named Bots with their own roles, models, memory and folders.
  Put them in a group and a coordinator splits the work into a plan; each step shows who does it
  and how far it got.
- **Your coding agents in the same group.** Claude Code, Codex, Cursor, OpenCode and Antigravity
  join as Bots and work next to the others, under the same permission rules.
- **Approvals you can read.** Commands run in a sandbox; anything risky, outside the work folder
  or sent out stops on a card that says why. Answer it on the desktop or on the Android app.
- **Your browser, your computer.** Bots can work in your own Chrome or ego lite through the Pi Bot
  extension, operate desktop apps, run routines on a schedule, and use connected apps and MCP.
- **Bring your pi setup along.** In Pi Bot, open **Connections** and choose **Bring over from other
  AI tools** to bring over skills from pi, Claude Code, Codex and others.
- **Local first.** The brain runs on your machine with the model you choose (your own API key, a
  ChatGPT subscription or a local model). No telemetry; Pi Bot's own servers never see your chats
  or files.

![A group plan with steps, owners and progress](https://pibot.space/assets/shots/plan-en-light.jpg)

Pi Bot runs on macOS 13 or later, Windows 10 / 11 and 64-bit Linux, with an optional Android app.
Download: <https://pibot.space> · Source: <https://github.com/w01fb0ss/PiBot>

## Privacy

`/pibot` only asks your operating system to open a `pibot://open` link. Pi Bot accepts no data
through that link, so nothing about your pi session, folder or files is passed on, and this
extension sends nothing over the network. It has no dependencies; the whole extension is one
small file you can read in `extensions/index.ts`.

## License

Apache-2.0. Source: `apps/pi-package` in the [Pi Bot repository](https://github.com/w01fb0ss/PiBot).
