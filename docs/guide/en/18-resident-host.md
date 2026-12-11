# 18 · Resident hosts (NAS and Raspberry Pi)

You do not need to keep a desktop computer awake to use Pi Bot. A resident host runs the Pi Bot brain on your own always-on, 64-bit Linux machine. Your phone is the interface.

| Part | Where it runs | What it does |
|---|---|---|
| Brain | NAS, Pi, or Linux server | Bots, models and keys, conversations, groups, routines, approvals and data |
| Runner | Optional separate computer | Executes permitted tasks in its own working folders; see [Runners](10-runners.md) |
| Phone | Pi Bot app | Chat, initial model setup, approvals, managing the host |

A runner is not a brain: installing only the runner on a server does not create a team of Bots. A resident brain also has local execution, subject to its own permissions. Neither a desktop app nor a public web console needs to be running. There is no open web administration port.

## Deploy with one command (Docker)

You need Docker, outbound Internet access, a 64-bit x86 or ARM Linux server/NAS, and persistent storage. Use a 64-bit OS on Raspberry Pi (4 GB RAM recommended), with Docker storage on SSD rather than SD card. The same image supports both architectures and both roles.

**Start a brain** (no passphrase or configuration required beforehand):

```sh
docker run -d --name pibot-brain --restart unless-stopped --init --stop-timeout 120 \
  --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
  --security-opt no-new-privileges --cap-drop ALL \
  -v brain-data:/data -v brain-secret:/run/secrets/pibot \
  ghcr.io/w01fb0ss/pibot:latest
```

Open the container logs (`docker logs -f pibot-brain`). On first start, Pi Bot creates a strong random encryption passphrase, displays it **once**, and saves it in the separate `brain-secret` volume at `/run/secrets/pibot/brain-passphrase`. Save it in your password manager immediately. Keep the logs private. Scan the pairing QR code with your phone and follow the setup steps below. If the code expires, get another with `docker exec -it pibot-brain pibot brain pair`. Use `docker exec pibot-brain pibot brain status` to check the host. The health check may report unhealthy until initial model setup is complete.

To use Compose instead, download [docker-compose.yml](../../../docker/resident/docker-compose.yml) from the corresponding release and run `docker compose up -d` in its folder; open the brain logs with `docker compose logs -f brain`. Both examples use the same image; replace `latest` with a specific release tag if you prefer.

For a separate **runner**, use the [one-command runner deployment](10-runners.md#deploy-with-one-command-docker) with its own volumes. Do not reuse the brain's volumes for a runner.

The data volume (`/data`) contains your brain's persistent state; the secret volume contains its encryption passphrase. Both survive container recreation when you reuse their names. Backups of the data volume alone cannot decrypt its secrets; save the passphrase separately and don't back up the secret volume with the data unless you accept that someone with both backups can decrypt the data.

If you already have a passphrase (including when upgrading an older Compose setup), the existing `PIBOT_BRAIN_PASSPHRASE` or `PIBOT_BRAIN_PASSPHRASE_FILE` setting takes precedence. For a file, mount it read-only at `/run/secrets/brain_passphrase` and set the file variable to that path. The file must belong to UID/GID 10001 and be private (e.g. mode 0400); don't paste secrets into Compose YAML. If you lose the saved secret volume, restore the original passphrase this way; Pi Bot will not silently create a different key for existing data.

If you use host directories instead of named volumes, create separate private directories owned by UID/GID 10001 (mode 0700). For work folders, explicitly add a separate bind mount, for example `-v /your/project:/work`, and grant access to it in Pi Bot. Never mount the Docker socket, host root filesystem or entire home directory.

### NAS templates

- **Synology Container Manager**: install Container Manager from Package Center, create a project and import the brain Compose file. Start the project and open the container logs to pair.
- **QNAP Container Station**: create an application using the same Compose YAML; deploy it and open its logs.
- **Unraid**: use the repository `ghcr.io/w01fb0ss/pibot:latest`. Add persistent mounts for `/data` and `/run/secrets/pibot` (separate private directories), and the security options above. Enable autostart, use bridge networking and publish no ports.

For runner templates use the runner Compose file instead, or set the container command to `runner`, enter the one-time pairing code and use separate runner volumes. If a NAS UI cannot express the required security options, use Compose or the Docker command in its terminal. Do not substitute privileged mode.

## Linux and Raspberry Pi without Docker

Choose the resident Linux tarball from [GitHub Releases](https://github.com/w01fb0ss/PiBot/releases), with the architecture matching `uname -m` (`x86_64` = x64, `aarch64` = arm64). Use a 64-bit Linux system with glibc and a supported modern kernel. The package includes Node and its dependencies; no separate Node installation is needed.

On Debian-based systems (including Raspberry Pi OS 64-bit), install the system dependencies and extract the archive (replace VERSION and ARCH):

```sh
sudo apt install bubblewrap socat git ca-certificates libstdc++6
sudo mkdir -p /opt/pibot-resident
sudo tar --no-same-owner -xzf PiBot-Resident-VERSION-linux-ARCH.tar.gz -C /opt/pibot-resident
mkdir -m 700 -p "$HOME/.local/share/pibot-brain"
/opt/pibot-resident/linux-ARCH/pibot brain serve --data "$HOME/.local/share/pibot-brain"
```

Install the program files as root so the service user cannot modify them, then run the brain as a normal dedicated user, not root. On the Pi, replace the data path with a dedicated private directory on the SSD. The terminal asks for a passphrase without echo unless a passphrase source is supplied. Use the same data path for other commands. To keep it running across reboots, adapt the packaged `apps/cli/systemd/pibot-brain.service` user service to your installed executable and data/secret paths, put it in `~/.config/systemd/user/` and use `systemctl --user enable --now pibot-brain`. Create the private passphrase file under `~/.config/pibot-brain/` before enabling the service. File-based passphrases are accepted only there or under `/run/secrets/` on Linux: these are hard-protected paths. The file must be owned by the service user, have no group/other permission bits or other hard links, and must not link outside the protected directory. On systems where the user must run while logged out, an administrator can enable lingering for that dedicated user.

## Pair and set up

1. Open Pi Bot on your phone, choose **Connect to your computer**, scan the QR or enter the pairing code printed in the terminal/container logs. Compare any confirmation codes shown by both devices.
2. After pairing, follow **Set up this host** to choose the model provider, enter your API key, test the connection and select the default model. The brain stores its credentials on the host. See [Models and keys](09-models-and-keys.md).
3. If you prefer a terminal, while the brain is running use `pibot brain setup --data <your-data-directory> --lang en` (or `docker compose exec brain pibot brain setup --lang en`). The interactive wizard uses the same host setup operations, hides key input, tests the connection, lets you select a model, and prints a pairing QR/code. A non-interactive invocation only directs you to the phone.
4. Manage devices, update model settings and approve jobs from the phone. Pairing codes and logs containing them are private. To generate a fresh code use `pibot brain pair`; list or revoke paired devices with `pibot brain devices` and `pibot brain revoke <id-or-name>` using the same data directory.

## Isolation, networking and feature limits

Command isolation uses bubblewrap on Linux. The example Compose file drops Linux capabilities and prevents privilege escalation. Docker's default seccomp and AppArmor policies may prevent bubblewrap from creating nested user, mount and network namespaces, so the example unconfines these two container profiles; Pi Bot still applies its own command policy and sandbox. Do not use `--privileged` or grant host capabilities. If your NAS kernel does not support unprivileged user namespaces or its container policy prevents the sandbox from starting, the host reports **command isolation unavailable**. Commands cannot be automatically approved, and a missing sandbox is not silently bypassed. Restore command isolation before running commands that need it. Do not weaken the host's security policy to hide the warning.

The brain needs outbound connectivity only; do not configure router port forwarding. For LAN discovery on supported Linux Docker installations you can enable the commented `network_mode: host` setting, which shares the host network namespace rather than Docker's bridge. Otherwise use the normal remote connection (direct where possible, relay if needed).

Operating the computer, Bot browser, desktop notifications, clipboard and desktop-only interface features are unsupported on the resident host. Use permitted web fetching or a separate supported computer for tasks that require desktop capabilities; an optional runner does not turn the NAS itself into a desktop. Headless browser automation is not included.

## External agents

The default image does not bundle any third-party agent. A person can organize a team of named Bots, with some Bots backed by external agents (for example a coding assistant), and connect those Bots to the required applications/MCP tools. One example: you assign work to a planning Bot and a documentation Bot; connect a coding-agent Bot only to the project and MCP tools it needs. Each level retains its own permissions and approvals.

Install the external agent from its vendor's official instructions on the host, or extend the resident image with your chosen agent. For a container, create a Dockerfile using `FROM ghcr.io/w01fb0ss/pibot:<version>`, switch temporarily to `USER root` for the vendor's installation steps (make the installed executable available to UID 10001 on PATH), then restore `USER pibot`. Configure Compose to build/use your custom image. Persist only the vendor-specific configuration directory needed for that agent in a separate private volume; do not put keys into an image or mount an existing full home directory.

Sign in using the vendor's own terminal command as the same service user (for example in the container terminal). The wizard and status report detected agents, their installation, known version and sign-in information when available. Unknown sign-in status means Pi Bot has not verified it. The wizard offers to add a detected agent as a Bot, and prints the agent's own login command if necessary. Pi Bot does not read or save those credentials. If an agent needs an adapter, the wizard asks before downloading its pinned adapter. Other vendor-specific setup still follows the vendor’s instructions.

## Backup, upgrade, troubleshooting

- Stop the brain cleanly before making a consistent backup of the entire `/data` volume (or native data directory). Keep the original encryption passphrase separately in a password manager. Do not bundle the secret volume with that backup unless you accept the loss of separation. Back up custom agent state separately if applicable. Without the original passphrase, encrypted secrets cannot be recovered: start a new data directory, pair again and re-enter the keys.
- Docker: after backing up, run `docker pull ghcr.io/w01fb0ss/pibot:latest`, then `docker stop pibot-brain` and `docker rm pibot-brain` and repeat the original run command using the same two volumes. With Compose, run `docker compose pull` and `docker compose up -d`. Change the tag if pinned. Do not remove the volumes or run `docker compose down -v` unless you intend to erase the data. Native: stop the service, extract the matching newer tarball into a new program directory, adjust the executable path if needed, restart with the same data/secret location. Verify status and reconnect the phone.
- No pairing code? Generate another with `pibot brain pair` on the running host. Confirm Internet access and that the data directory is private.
- Startup fails? Verify the same passphrase, ownership and permissions for the data and secret file. Do not delete the owner lock unless an administrator has confirmed the old process is gone and recovered the data safely.
- No command isolation? Inspect the reported status and consult the NAS/Linux provider about kernel/container compatibility; restore isolation before running commands that need it.

[Back to guide](../README.md)
