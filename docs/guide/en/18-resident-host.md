# 18 · Resident hosts (NAS and Raspberry Pi)

You do not need to keep a desktop computer awake to use Pi Bot. A resident host runs the Pi Bot brain on your own always-on, 64-bit Linux machine. Your phone is the interface.

| Part | Where it runs | What it does |
|---|---|---|
| Brain | NAS, Pi, or Linux server | Bots, models and keys, conversations, groups, routines, approvals and data |
| Runner | Optional separate computer | Executes permitted tasks in its own working folders; see [Runners](10-runners.md) |
| Phone | Pi Bot app | Chat, initial model setup, approvals, managing the host |

A runner is not a brain: installing only the runner on a server does not create a team of Bots. A resident brain also has local execution, subject to its own permissions. Neither a desktop app nor a public web console needs to be running. There is no open web administration port.

## Install with Docker

You need Docker with a recent Compose implementation, outbound Internet access, an x86-64 or ARM64 NAS/Linux server, and persistent storage. On Raspberry Pi use a 64-bit OS, preferably at least 4 GB RAM, and locate the data volume on an SSD, not the SD card. The same image supports both CPU architectures.

1. Download [docker-compose.yml](../../../docker/resident/docker-compose.yml) from the corresponding Pi Bot release source. The image is `ghcr.io/w01fb0ss/pibot:latest` for stable releases; replace `latest` with a specific release version for predictable updates.
2. Save a strong, unique encryption passphrase in a file named `brain-passphrase` alongside the Compose file, ideally using a local secure editor without intermediate copies. The file must be readable by container UID/GID 10001 and not by other ordinary users. On Linux, set its owner to UID/GID 10001 and permissions to 0400 (for example, `sudo chown 10001:10001 brain-passphrase` and `sudo chmod 0400 brain-passphrase`). Keep a separate secure backup of the passphrase. Local Compose file-backed secrets use the source file’s ownership and mode (do not depend on Compose uid/gid/mode overrides). The container reads this Docker secret file at startup; do not paste it into the Compose file or terminal command line.
3. From that folder, run:

   ```sh
   docker compose up -d
   docker compose logs -f brain
   ```

4. Wait for the QR and pairing code. If expired, use `docker compose exec brain pibot brain pair` in a terminal. Use `docker compose exec brain pibot brain status` to check model setup, version, connected-device count and isolation. An unconfigured model can make the health check report unhealthy before initial setup is complete.

The named volume `brain-data` is mounted at `/data`. It stores the brain's persistent state, not your whole NAS. If you use a bind mount in place of the named volume, the host folder must be owned by UID/GID 10001 and private (mode 0700). Add a separate mount for each work folder the Bots need, for example `./work:/work`, then grant access to it in Pi Bot. Only mount what you intend to expose. Never mount the Docker socket, host root filesystem or a broad home directory.

### Synology Container Manager

- Install **Container Manager** in Package Center, if your NAS model supports it.
- In File Station create a dedicated project folder and place the Compose file and private passphrase file there. Ensure ownership and permissions as described above (SSH as the NAS administrator can help with these operations).
- In Container Manager open **Project → Create**, choose the folder and import the Compose file. Build/start the project, then open the brain container's logs to get the pairing code.
- Set the storage location of Docker volumes to persistent storage, or use a dedicated private data bind mount with the required ownership. Do not expose a container port.

### QNAP Container Station

- Install **Container Station** from App Center, create an application using the Compose YAML, and use a private project directory for the passphrase file and data. If the YAML editor cannot use the secret syntax, bind-mount the private passphrase file read-only at `/run/secrets/brain_passphrase` and set `PIBOT_BRAIN_PASSPHRASE_FILE` to that path; never put the passphrase directly in an environment value.
- Deploy the application, inspect its logs and pair. Use the NAS terminal/SSH with the Compose file if your release of Container Station cannot express the required security options or secret mount.

### Unraid

- On the **Docker** tab enable Docker and add a container with repository `ghcr.io/w01fb0ss/pibot:latest`.
- Set a dedicated private persistent path under your chosen app-data storage to container `/data` (read/write, UID/GID 10001, permissions 0700). Bind-mount the private passphrase file read-only at `/run/secrets/brain_passphrase`; add the variable `PIBOT_BRAIN_PASSPHRASE_FILE` with value `/run/secrets/brain_passphrase`.
- Under advanced settings, apply the same security options as in the Compose file if supported. Choose bridge networking by default; do not publish any ports. Enable autostart and view the logs. Alternatively use Compose from the host terminal.

On older NAS releases, some settings may not be exposed in the UI. Use the host terminal to run the Compose example if possible. Do not substitute privileged mode.

### Plain Linux and Raspberry Pi (Docker)

Install Docker Engine and the Compose plugin using your distribution's instructions. Use an SSD-backed Docker storage location on the Pi, or replace the named volume with a dedicated private folder on SSD. Follow the common Docker steps above.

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

Command isolation uses bubblewrap on Linux. The example Compose file drops Linux capabilities and prevents privilege escalation. Docker's default seccomp and AppArmor policies may prevent bubblewrap from creating nested user, mount and network namespaces, so the example unconfines these two container profiles; Pi Bot still applies its own command policy and sandbox. Do not use `--privileged` or grant host capabilities. If your NAS kernel does not support unprivileged user namespaces or its container policy prevents the sandbox from starting, the host reports **command isolation unavailable**. Commands then require individual approval; they cannot be automatically approved. Approve only commands you understand. Without a working OS sandbox an approved program is not OS-isolated; do not approve arbitrary code that could access the service user’s data. Do not weaken the host's security policy to hide the warning.

The brain needs outbound connectivity only; do not configure router port forwarding. For LAN discovery on supported Linux Docker installations you can enable the commented `network_mode: host` setting, which shares the host network namespace rather than Docker's bridge. Otherwise use the normal remote connection (direct where possible, relay if needed).

Operating the computer, Bot browser, desktop notifications, clipboard and desktop-only interface features are unsupported on the resident host. Use permitted web fetching or a separate supported computer for tasks that require desktop capabilities; an optional runner does not turn the NAS itself into a desktop. Headless browser automation is not included.

## External agents

The default image does not bundle any third-party agent. A person can organize a team of named Bots, with some Bots backed by external agents (for example a coding assistant), and connect those Bots to the required applications/MCP tools. One example: you assign work to a planning Bot and a documentation Bot; connect a coding-agent Bot only to the project and MCP tools it needs. Each level retains its own permissions and approvals.

Install the external agent from its vendor's official instructions on the host, or extend the resident image with your chosen agent. For a container, create a Dockerfile using `FROM ghcr.io/w01fb0ss/pibot:<version>`, switch temporarily to `USER root` for the vendor's installation steps (make the installed executable available to UID 10001 on PATH), then restore `USER pibot`. Configure Compose to build/use your custom image. Persist only the vendor-specific configuration directory needed for that agent in a separate private volume; do not put keys into an image or mount an existing full home directory.

Sign in using the vendor's own terminal command as the same service user (for example in the container terminal). The wizard and status report detected agents, their installation, known version and sign-in information when available. Unknown sign-in status means Pi Bot has not verified it. The wizard offers to add a detected agent as a Bot, and prints the agent's own login command if necessary. Pi Bot does not read or save those credentials. If an agent needs an adapter, the wizard asks before downloading its pinned adapter. Other vendor-specific setup still follows the vendor’s instructions.

## Backup, upgrade, troubleshooting

- Stop the brain cleanly before making a consistent backup of the entire `/data` volume (or native data directory). Keep the original encryption passphrase separately in a password manager. Back up custom agent state separately if applicable. Without the original passphrase, encrypted secrets cannot be recovered: start a new data directory, pair again and re-enter the keys.
- Docker: after backing up, change the image tag if pinned, run `docker compose pull` and `docker compose up -d`. Do not run `docker compose down -v` unless you intend to erase the data. Native: stop the service, extract the matching newer tarball into a new program directory, adjust the executable path if needed, restart with the same data/secret location. Verify status and reconnect the phone.
- No pairing code? Generate another with `pibot brain pair` on the running host. Confirm Internet access and that the data directory is private.
- Startup fails? Verify the same passphrase, ownership and permissions for the data and secret file. Do not delete the owner lock unless an administrator has confirmed the old process is gone and recovered the data safely.
- No command isolation? Inspect the reported status and consult the NAS/Linux provider about kernel/container compatibility; individual approvals still apply.

[Back to guide](../README.md)
