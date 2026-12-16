# 10 · Work locations: another computer, server or WSL

A **work location** is the machine where a Bot does its work. By default it's the computer you're using; it can also be another computer, a server, or WSL on Windows. Earlier versions called it a "runner".

Once you add one, Bots can read and write files and run commands in that machine's folders, while model calls, chat history and permission checks stay on your computer.

Useful when your code and data live on an always-on machine or server, or when commands need to run on another system.

On this page:

- [Which option to choose](#which-option-to-choose)
- [Add an SSH host or WSL](#add-an-ssh-host-or-wsl)
- [Install Pi Bot Runner on another machine](#install-pi-bot-runner-on-another-machine)
- [Deploy with one command (Docker)](#deploy-with-one-command-docker)
- [Pair](#pair)
- [Have a topic work in a work location folder](#have-a-topic-work-in-a-work-location-folder)
- [Commands and approvals](#commands-and-approvals)
- [Manage and revoke](#manage-and-revoke)
- [Command-line reference](#command-line-reference)

## Which option to choose

On your computer, open Settings › Remote access › **Add device** › **Add work location**:

| Option | Good for | How it connects |
|---|---|---|
| This computer | The default | Nothing to add; choose a folder below the message box |
| WSL | Windows with your own distribution installed; hidden if none is found | Choose a distribution; installed for you |
| SSH host | A Linux or macOS machine you sign in to with an SSH key | Enter its address; installed for you |
| Other device | Machines without SSH, Windows computers, Docker | Install Pi Bot Runner there, then use a pairing code |

## Add an SSH host or WSL

![Add an SSH host work location](../images/en/devices-add-ssh.png)

1. Choose **SSH host** and fill in **SSH alias or user@address**, or pick one under **Hosts from your SSH settings**. For WSL, choose a distribution.
2. Click **Connect and install**. The page shows **Checking sign-in…**, **Installing…** and **Connecting…**; you can cancel along the way.
3. The first time you connect to an SSH host, its fingerprint is shown. Check that it's your machine, then click **Trust this fingerprint**.

Good to know:

- **Set up key sign-in first.** Pi Bot uses your computer's own SSH program. You never type a password into Pi Bot and it doesn't read your private keys. If a host needs a password, a second verification step or a key passphrase, set it up in your terminal first.
- Trusting a host adds a line to `~/.ssh/known_hosts`. If a host's fingerprint differs from the remembered one, Pi Bot refuses to connect; verify the host in your terminal.
- This computer downloads the installation files from GitHub, checks them and copies them to the other machine, under `.pibot-runner` in the user folder there. No administrator rights are needed.
- The other machine opens no new port and no relay is involved; data goes only between the two machines.
- 64-bit Linux and macOS are supported. A Windows computer itself can't be added over SSH; use **Other device**.
- You can add up to 16, and only from Pi Bot on this computer, not from the phone.

## Install Pi Bot Runner on another machine

**Pi Bot Runner** is the small program on the other machine. You only install it yourself for **Other device**. Download it from [pibot.space](https://pibot.space); its version number matches the desktop app.

| System | Form | Notes |
|---|---|---|
| Windows | `.exe` installer (per user, no administrator needed) | Tray app; adds the `pibot` command to your user PATH; Start menu entries for pairing and status; optional start at sign-in |
| macOS | Tray app | Status, pairing, logs and quit from the menu bar |
| Linux | `.deb` / `.rpm` | Command-line program installed to `/opt/pibot-runner`, command `pibot`; needs `bubblewrap` and `socat` |

To keep it running for your user on Linux:

```sh
systemctl --user enable --now pibot-runner
```

## Deploy with one command (Docker)

Use the same image as the [resident brain](18-resident-host.md) on a 64-bit Linux Docker host. Get a one-time pairing code from desktop Pi Bot, **Devices › Add a work location** on your phone, or `pibot brain pair --runner` on a resident host, set `PIBOT_RUNNER_PAIR_CODE` in your private terminal session, and run this command.

```sh
docker run -d --name pibot-runner --init --restart unless-stopped --stop-timeout 120 \
  --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
  --security-opt systempaths=unconfined --security-opt no-new-privileges --cap-drop ALL \
  -v runner-data:/data -v runner-secret:/run/secrets/pibot \
  -e PIBOT_RUNNER_PAIR_CODE "${PIBOT_IMAGE:-ghcr.io/pibotspace/pibot:latest}" runner
```

For Compose, use the [work location Compose file](../../../docker/resident/docker-compose.runner.yml). It needs its own data and secret volumes. Reuse them and omit the pairing code when recreating the container. Run `docker exec pibot-runner pibot runner status --json` to check its connection. If command isolation cannot start, check the container logs and use the security options above.

## Pair

**Other device** uses a pairing code. Pairing exchanges a one-time code through the relay; after that both ends talk end-to-end encrypted, and connect directly when they're on the same local network.

**On your computer (Pi Bot):**

1. Open Settings › Remote access.
2. Turn on **Allow paired devices to connect**. The text below the switch explains what the relay can see (IP addresses, connection times, frame sizes and presence; it forwards end-to-end encrypted data without storing chats).
3. Click **Add device** › **Add work location** › **Other device**. For a resident host, tap **Add a work location** under **Devices** on your phone, or run `pibot brain pair --runner --data <data-dir>` on the host to generate a one-time code.

![Add device](../images/en/devices-add-menu.png)

**On the other machine:**

4. Copy the code shown on your computer. Paste it under **Pair…** in the Pi Bot Runner icon menu, or run `pibot runner pair "<code>"`. The code lasts 10 minutes and can be used once. New code or closing the card invalidates it. Optionally add `--name "Build box"`.
5. A custom relay is included after `@` and saved automatically. With an older Pi Bot Runner, run `pibot runner pair` without a code and choose **Have a code from the other device? Enter it** on the computer.

![Add work location](../images/en/devices-add-runner.png)

Once paired, it appears under **Work locations** in Settings › Remote access with its online status and connection path (Direct · LAN / Direct · across networks / Via relay). Both ends must use the same relay (the official relay by default).

## Have a topic work in a work location folder

Two ways:

- **Choose it yourself**: click the folder name below the message box › **Choose a folder on a work location…**, browse that machine's folders and click **Use this folder**. This item is unavailable while the work location is offline.
- **The Bot proposes it**: when a Bot sees that work belongs elsewhere, it posts a "… proposes working on a work location" card naming the work location and folder. **Move there** makes the topic work in that folder from the next message (read-only references and added writable folders are cleared); **Don't move** changes nothing.

Pick a project folder on a local drive of that machine. Pi Bot Runner's own data folder, system folders, a disk root, mapped drives and network shares can't be used. A topic's main folder and read-only references must be on the same device. Groups can use a work location folder too.

## Commands and approvals

Commands and file access on a work location go through the same permission checks and approvals on your computer as local work, and approval cards say where a command will run.

- **Linux / macOS** (including Linux in WSL): commands run in that machine's isolated environment. Linux needs `bubblewrap` and `socat`; without them Pi Bot says **Commands that need isolation are blocked** and how to install them.
- **Windows**: without available isolation, commands verified as read-only run directly. Ordinary commands run directly only with auto-approve mode on and your consent to run without isolation. Dangerous commands, and commands Pi Bot can't parse, still ask.

On another work location, Bots can't write outside the working folders, and looking at files outside them still asks as usual.

When a work location goes offline, steps waiting for it fail with the reason. It reconnects by itself; then retry the step, or switch to a local folder.

## Manage and revoke

**SSH hosts and WSL**: each one shows whether it's online and when it last connected, with **Disconnect**, **Reconnect** and **Remove**. When removing, you can tick **Also delete the files Pi Bot installed on this device**.

**Added with a pairing code**: click it in Settings › Remote access to rename it, see what it offers Bots, or **Revoke pairing**.

- After that it can no longer connect.
- If it's offline, the revocation can't be delivered; choose **Remove anyway**. Trust on this computer is revoked at once and it can't connect, but the other machine keeps its own pairing details until you choose **Unpair…** in its icon menu or run `pibot runner revoke` there.

## Running Pi Bot Runner

**Windows / macOS (tray)**: the tray app starts by itself after installation; its menu shows status and offers pairing, logs, start at login and quit. Quit waits for running work to stop; if the program no longer responds, the tray checks the process and ends it, then quits.

**Linux (command line)**:

```sh
pibot runner start                 # foreground, Ctrl+C stops it
pibot runner start --daemon        # background
pibot runner install-service       # write the systemd user service (not started yet)
systemctl --user enable --now pibot-runner
loginctl enable-linger "$USER"     # optional: keep running after you log out
```

The device key is kept in the system's credential store when there is one (macOS Keychain, Windows, Linux Secret Service). On a Linux server without a graphical session and Secret Service, an encrypted file is used instead, which needs a passphrase:

- When run interactively it asks for the passphrase.
- In the background or under systemd, put the passphrase in `~/.config/pibot-runner/env` (permissions 600):

  ```sh
  mkdir -p ~/.config/pibot-runner
  printf 'PIBOT_RUNNER_PASSPHRASE=%s\n' 'your passphrase' > ~/.config/pibot-runner/env
  chmod 600 ~/.config/pibot-runner/env
  ```

  Without a passphrase the program stops with `passphrase_required`.

On a server with a fixed address, `--listen <IP:port>` (repeatable) lets the desktop connect to it directly and use the relay less.

## Using a self-hosted relay

Copy the code from your computer and paste it on the other machine. The code includes the validated relay address, saved after pairing. An explicit conflicting `--relay` is rejected. Codes without a suffix use `--relay`, the environment, or the official relay. The legacy flow supports `pibot runner pair --relay wss://relay.example.com`.

## Status, logs and common problems

- `pibot runner status` shows whether it runs, whether it is paired and how it is connected; add `--json` for scripts.
- Data and logs: macOS `~/Library/Application Support/Pi Bot Runner`; Windows `%LOCALAPPDATA%\Pi Bot Runner`; Linux `~/.local/share/pibot-runner` (or `$XDG_DATA_HOME/pibot-runner`). Logs are in `logs/<date>.log` there; the tray's **Open logs** opens that folder.
- Your computer shows the work location offline: first check both ends use the same relay, then look for `connection_failed` in the Pi Bot Runner log.
- `passphrase_required`: see the passphrase notes above.
- To pair with another computer: remove it in the old Pi Bot first, then run `pibot runner pair` on that machine.

## Running from source

In the open-source repository you can run it without packaging (Node at the version in the repository's `.nvmrc`, and pnpm):

```sh
pnpm install
node apps/runner/bin/pibot.mjs runner pair --data-dir ./runner-data
node apps/runner/bin/pibot.mjs runner start --data-dir ./runner-data
pnpm runner:package               # build the package for this platform
```

## Command-line reference

```text
pibot runner start [--daemon] [--listen <IP:port>]   start (Linux can run as a --daemon)
pibot runner stop                                   stop
pibot runner status [--json]                        show status
pibot runner pair [<code>] [--name <device name>] [--relay <wss://…>]   create a one-time pairing code
pibot runner revoke                                 delete the pairing on this machine
pibot runner tray                                   start the tray app (Windows / macOS)
pibot runner install-service / uninstall-service    install / remove the Linux systemd user service
pibot --version                                     version
```

Environment variables: `PIBOT_RUNNER_PAIR_CODE` supplies a one-time pairing code for foreground `runner start` when not already paired; `PIBOT_DATA_DIR` sets the data folder; `PIBOT_RUNNER_RELAY` sets the relay (official `wss://relay.pibot.space` by default); `PIBOT_RUNNER_PASSPHRASE` decrypts the local credential file when starting without a graphical session.
