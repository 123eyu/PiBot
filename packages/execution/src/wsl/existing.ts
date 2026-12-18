import {
  answered,
  guestCommand,
  WSL_START_TIMEOUT_MS,
  WslError,
  type WslHost,
  type WslRegistration,
} from "./host.ts";

const BWRAP = "/usr/bin/bwrap";

const INSTALLERS = [
  ["/sbin/apk", "add", "--no-cache", "bubblewrap", "socat"],
  ["/usr/bin/apt-get", "update"],
  ["/usr/bin/dnf", "install", "-y", "bubblewrap", "socat"],
  ["/usr/bin/zypper", "--non-interactive", "install", "bubblewrap", "socat"],
  ["/usr/bin/pacman", "-S", "--needed", "--noconfirm", "bubblewrap", "socat"],
];

export async function hasBubblewrap(
  host: WslHost,
  registration: WslRegistration,
  signal: AbortSignal,
) {
  // Usually the first command to reach the distribution, so it also waits for it to start.
  const result = answered(
    await guestCommand(host, registration, [BWRAP, "--version"], signal, {
      timeout: WSL_START_TIMEOUT_MS,
    }),
  );
  return result.code === 0 && /^bubblewrap \d+\.\d+/.test(result.stdout.trim());
}

async function install(
  host: WslHost,
  registration: WslRegistration,
  command: string[],
  signal: AbortSignal,
) {
  const run = await guestCommand(
    host,
    registration,
    [
      "/usr/bin/timeout",
      "-k",
      "5",
      "180",
      "/usr/bin/env",
      "DEBIAN_FRONTEND=noninteractive",
      ...command,
    ],
    signal,
    { root: true, timeout: 190_000 },
  );
  if (run.code !== 0) throw new WslError("wsl_initialize_failed");
}

export async function installBubblewrap(
  host: WslHost,
  registration: WslRegistration,
  signal: AbortSignal,
) {
  for (const command of INSTALLERS) {
    const program = command[0];
    if (!program) continue;
    const exists = answered(
      await guestCommand(
        host,
        registration,
        ["/bin/sh", "-c", 'test -x "$1"', "pibot-wsl", program],
        signal,
      ),
    );
    if (exists.code !== 0) continue;
    await install(host, registration, command, signal);
    if (program === "/usr/bin/apt-get")
      await install(host, registration, [program, "install", "-y", "bubblewrap", "socat"], signal);
    if (!(await hasBubblewrap(host, registration, signal)))
      throw new WslError("wsl_initialize_failed");
    return;
  }
  throw new WslError("wsl_distribution_unsupported");
}
