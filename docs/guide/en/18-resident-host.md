# 18 · Resident hosts (NAS and Raspberry Pi)

You do not need to keep a desktop computer awake to use Pi Bot. A resident host runs the Pi Bot brain on your own always-on, 64-bit Linux machine. Your phone is the interface.

| Part | Where it runs | What it does |
|---|---|---|
| Brain | NAS, Pi, or Linux server | Bots, models and keys, conversations, groups, routines, approvals and data |
| Work location | Optional separate computer or server | Executes permitted tasks in its own working folders; see [Work locations](10-runners.md) |
| Phone | Pi Bot app | Chat, initial model setup, approvals, managing the host |

A work location is not a brain: installing only Pi Bot Runner on a server does not give you a team of Bots. A resident brain also has local execution, subject to its own permissions. Neither a desktop app nor a public web console needs to be running. There is no open web administration port.

## Deploy with one command (Docker)

On a 64-bit Linux Docker host, set `PIBOT_IMAGE` to an image built from this release, or use the default tag once the image is published.

```sh
docker run -d --name pibot-brain --init --restart unless-stopped --stop-timeout 120 \
  --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
  --security-opt systempaths=unconfined --security-opt no-new-privileges --cap-drop ALL \
  -v brain-data:/data -v brain-secret:/run/secrets/pibot \
  "${PIBOT_IMAGE:-ghcr.io/pibotspace/pibot:latest}"
```

You can also use the [brain Compose file](../../../docker/resident/docker-compose.yml) with `docker compose up -d`. Both examples leave the container unprivileged. `systempaths=unconfined` allows bubblewrap to mount a new `/proc` inside its own sandbox. Startup stops with instructions if the kernel or container configuration still prevents isolation. The data directory inside the container is `/data`. For a bind mount, use a private directory owned by UID/GID 10001 with mode 0700.

Open `docker logs -f pibot-brain` privately to pair your phone. On the first successful initialization Pi Bot displays a generated encryption passphrase once and saves it in the separate secret volume. Save it in your password manager and keep those logs private. Keep both volumes when recreating the container. An explicit existing passphrase or passphrase file still takes precedence.

## Install on Linux and Raspberry Pi

You need outbound Internet access, a 64-bit x86 or ARM Linux server/NAS, and persistent storage. Use a 64-bit OS on Raspberry Pi (4 GB RAM recommended), with the data on SSD rather than SD card.

Choose the resident Linux tarball from [GitHub Releases](https://github.com/pibotspace/PiBot/releases), with the architecture matching `uname -m` (`x86_64` = x64, `aarch64` = arm64). Use a 64-bit Linux system with glibc and a supported modern kernel. The package includes Node and its dependencies; no separate Node installation is needed.

On Debian-based systems (including Raspberry Pi OS 64-bit), install the system dependencies and extract the archive (replace VERSION and ARCH):

```sh
sudo apt install bubblewrap socat git ca-certificates libstdc++6 libatomic1 procps
sudo mkdir -p /opt/pibot-resident
sudo tar --no-same-owner -xzf PiBot-Resident-VERSION-linux-ARCH.tar.gz -C /opt/pibot-resident
mkdir -m 700 -p "$HOME/.local/share/pibot-brain"
/opt/pibot-resident/linux-ARCH/pibot brain serve --data "$HOME/.local/share/pibot-brain"
```

Install the program files as root so the service user cannot modify them, then run the brain as a normal dedicated user, not root. On the Pi, replace the data path with a dedicated private directory on the SSD. The terminal asks for a passphrase without echo unless a passphrase source is supplied. Use the same data path for other commands. To keep it running across reboots, adapt the packaged `apps/cli/systemd/pibot-brain.service` user service to your installed executable and data/secret paths, put it in `~/.config/systemd/user/` and use `systemctl --user enable --now pibot-brain`. Create the private passphrase file under `~/.config/pibot-brain/` before enabling the service. File-based passphrases are accepted only there or under `/run/secrets/` on Linux: these are hard-protected paths. The file must be owned by the service user, have no group/other permission bits or other hard links, and must not link outside the protected directory. On systems where the user must run while logged out, an administrator can enable lingering for that dedicated user.

## Pair and set up

1. Open Pi Bot on your phone, choose **Connect to your computer**, scan the QR or enter the pairing code printed in the terminal. Compare any confirmation codes shown by both devices.
2. After pairing, follow **Set up this host** to choose the model provider, enter your API key, test the connection and select the default model. The brain stores its credentials on the host. See [Models and keys](09-models-and-keys.md).
3. If you prefer a terminal, while the brain is running use `pibot brain setup --data <your-data-directory> --lang en`. The interactive wizard uses the same host setup operations, hides key input, tests the connection, lets you select a model, and prints a pairing QR/code. A non-interactive invocation only directs you to the phone.
4. Manage devices, update model settings and approve jobs from the phone, or tap **Devices › This host › Add a work location** to confirm and generate a one-time work location pairing code. Pairing codes and logs containing them are private. On the host, use `pibot brain pair` for a phone code, `pibot brain pair --runner` for a work location code, and `pibot brain devices` / `pibot brain revoke <id-or-name>` to list or revoke devices using the same data directory.
5. Check status: `pibot brain status --json` checks readiness (exits 0 when `ready: true`, meaning a model is configured and pairing is available); `pibot brain status --json --live` checks liveness (exits 0 whenever the brain answers on its control socket — Docker `HEALTHCHECK` uses `--live` so a fresh container remains healthy while waiting for model setup).

## Isolation, networking and feature limits

Command isolation uses bubblewrap on Linux, and Pi Bot also applies its own command policy and approvals. The brain runs as a normal dedicated user and needs no root or extra privileges. If your kernel does not support unprivileged user namespaces or a system security policy (such as AppArmor) prevents the sandbox from starting, the host reports **command isolation unavailable**. Commands cannot be automatically approved, and a missing sandbox is not silently bypassed. Restore command isolation before running commands that need it. Do not weaken the host's security policy to hide the warning.

The brain needs outbound connectivity only; do not configure router port forwarding. Your phone reaches it over the normal remote connection (direct where possible, relay if needed).

On a resident host the Bot browser runs headless. On first use it picks a Chromium already installed on the host; if there is none, it asks on your phone before downloading a pinned Chromium build and verifying its SHA-256 checksum. Operating the computer, desktop notifications, clipboard and desktop-only interface features are unsupported on the resident host. Use a separate supported computer for tasks that require them; an optional work location does not turn the NAS itself into a desktop.

## External agents

The resident package does not bundle any third-party agent. A person can organize a team of named Bots, with some Bots backed by external agents (for example a coding assistant), and connect those Bots to the required applications/MCP tools. One example: you assign work to a planning Bot and a documentation Bot; connect a coding-agent Bot only to the project and MCP tools it needs. Each level retains its own permissions and approvals.

Install the external agent on the host from its vendor's official instructions, and make sure the installed executable is on the PATH of the dedicated user that runs the brain.

Sign in using the vendor's own terminal command as the same service user. The wizard and status report detected agents, their installation, known version and sign-in information when available. Unknown sign-in status means Pi Bot has not verified it. The wizard offers to add a detected agent as a Bot, and prints the agent's own login command if necessary. Pi Bot does not read or save those credentials. If an agent needs an adapter, the wizard asks before downloading its pinned adapter. Other vendor-specific setup still follows the vendor’s instructions.

## Backup, upgrade, troubleshooting

- Stop the brain cleanly before making a consistent backup of the entire data directory. Keep the original encryption passphrase separately in a password manager. Do not put the passphrase file in the same backup unless you accept that anyone with that backup can decrypt the data. Back up custom agent state separately if applicable. Without the original passphrase, encrypted secrets cannot be recovered: start a new data directory, pair again and re-enter the keys.
- To update, stop the service, extract the matching newer tarball into a new program directory, adjust the executable path if needed, restart with the same data/secret location. Verify status and reconnect the phone.
- No pairing code? Generate another with `pibot brain pair` on the running host. Confirm Internet access and that the data directory is private.
- Startup fails? Verify the same passphrase, ownership and permissions for the data and secret file. Do not delete the owner lock unless an administrator has confirmed the old process is gone and recovered the data safely.
- No command isolation? Inspect the reported status and ask the NAS/Linux provider whether the kernel supports unprivileged user namespaces; restore isolation before running commands that need it.

[Back to guide](../README.md)
