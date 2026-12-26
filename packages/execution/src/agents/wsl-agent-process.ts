// Launches an external ACP agent installed inside a WSL2 distribution via wsl.exe.
// When the target distro is Pi Bot's verified WSL2 isolation distro, the agent runs inside
// bubblewrap (--unshare-all --unshare-net) with the host per-domain HTTP/CONNECT proxy;
// otherwise it runs unisolated inside that distro only after explicit user confirmation.
import { type ChildProcess, type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { opendir, realpath } from "node:fs/promises";
import { connect as connectTcp } from "node:net";
import { posix, resolve, win32 } from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  type ConnectorServerDiagnosis,
  ConnectorStartError,
  DIAGNOSIS_STDERR_CHARS,
  settleWithin,
} from "../connectors/connector-diagnosis.ts";
import type { ConnectorServerStream } from "../connectors/connector-server.ts";
import { startUnisolatedConnectorServer } from "../connectors/connector-unisolated.ts";
import { stderrCapture } from "../connectors/stderr-capture.ts";
import { ExecError, IsolationStartError } from "../core/types.ts";
import { installedWindowsRoot } from "../core/windows-environment.ts";
import { windowsPathName, windowsWithin } from "../core/windows-paths.ts";
import { wslBubblewrap } from "../wsl/command-manifest.ts";
import { WslChoiceSchema, wslSelectionName } from "../wsl/command-route.ts";
import { hasBubblewrap } from "../wsl/existing.ts";
import {
  findRegistration,
  guestCommand,
  isManagedWslDistributionName,
  localWslDrives,
  requireWsl2,
  WSL_START_TIMEOUT_MS,
  WslError,
  type WslHost,
  type WslRegistration,
  wslHost,
} from "../wsl/host.ts";
import { managedRegistration } from "../wsl/managed.ts";
import {
  createWslNetworkProxy,
  probeWslProxyTransport,
  type WslNetworkProxy,
} from "../wsl/network-proxy.ts";
import { wslAppDataPathAllowed, wslPath } from "../wsl/paths.ts";
import { runWslProcess } from "../wsl/process.ts";
import { gitMountArgs, wslGitMounts } from "../wsl/protected-mounts.ts";
import { cachedSelfTest } from "../wsl/self-test.ts";
import { readWslState, wslPaths } from "../wsl/state.ts";
import type { ExternalAgentLaunch } from "./external-agent-process.ts";
import {
  AGENT_SANDBOX_EXCEPTIONS,
  AGENT_SANDBOX_GRANT_WRITE_DENIES,
  AGENT_SANDBOX_VENDOR_STATE,
} from "./external-agent-sandbox.ts";

const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const EXIT_SETTLE_MS = 1000;
const MAX_HVSOCKET_BRIDGES = 32;
const AGENT_PROXY_GUEST_PORT = 3129;
const CTL_PATH_RE = /^\/tmp\/pibot-wsl-agent-[A-Za-z0-9]{6}\/ctl$/;
const BRIDGE_SOCK_RE = /^\/tmp\/pibot-wsl-agent-[A-Za-z0-9]{6}\/b-\d+-\d+\.sock$/;
const DOMAIN_RE = /^(\*\.)?([a-z0-9-]+\.)+[a-z]{2,63}$/;
const POS_ABS_RE = /^\/[^\0\r\n]{1,4095}$/;
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/i;
const BOT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** Safe Windows-side host env vars are NEVER forwarded into WSL; only explicit agent overrides are. */
const SKIPPED_HOST_ENV = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "USERPROFILE",
  "USERNAME",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "TEMP",
  "TMP",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "WSLENV",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
]);

function guestEnvPairs(env: NodeJS.ProcessEnv): string[] {
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (SKIPPED_HOST_ENV.has(key.toUpperCase())) continue;
    if (!ENV_NAME_RE.test(key) || /[\0\r\n]/.test(value)) continue;
    pairs.push(`${key}=${value}`);
  }
  return pairs;
}

const withinWindows = (parent: string, child: string) =>
  windowsWithin(windowsPathName(parent, []), windowsPathName(child, []));

function homeRelativePosix(entry: string): string {
  const normalized = posix.normalize(entry.replaceAll("\\", "/"));
  if (
    !entry ||
    normalized.startsWith("/") ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    /[\0\r\n]/.test(entry)
  )
    throw new ExecError("invalid_input");
  return normalized;
}

/** Validates home-relative allowances against the same fixed policy rules as native Linux sandboxes. */
function validatedWslAllowances(
  agentKind: string | undefined,
  entries: readonly string[],
  mode: "readWrite" | "readOnly",
): string[] {
  const result: string[] = [];
  for (const raw of entries) {
    const rel = homeRelativePosix(raw);
    const exception = AGENT_SANDBOX_EXCEPTIONS[rel];
    const permitted =
      exception === mode ||
      (exception === "readWrite" && mode === "readOnly") ||
      (AGENT_SANDBOX_VENDOR_STATE[rel] !== undefined &&
        AGENT_SANDBOX_VENDOR_STATE[rel] === agentKind);
    // Reject sensitive Linux home paths unless explicitly listed in the shared exceptions table.
    const sensitive =
      rel === ".ssh" ||
      rel.startsWith(".ssh/") ||
      rel === ".gnupg" ||
      rel.startsWith(".gnupg/") ||
      rel === ".aws" ||
      rel.startsWith(".aws/") ||
      rel === ".kube" ||
      rel.startsWith(".kube/") ||
      rel === ".docker" ||
      rel.startsWith(".docker/") ||
      rel === ".config" ||
      rel === ".local" ||
      rel === ".cache";
    if (sensitive && !permitted) throw new ExecError("invalid_input", "write_path_protected");
    // Only allow known exceptions, vendor state, or non-hidden / agent-owned custom folders.
    if (rel.startsWith(".") && !permitted && agentKind !== "custom") {
      // Allow known non-sensitive dot-subpaths declared in the catalog (e.g. .opencode, .local/share/opencode).
      const top = rel.split("/")[0] ?? "";
      const isKnownSub =
        top === ".opencode" ||
        rel.startsWith(".local/share/opencode") ||
        rel.startsWith(".local/state/opencode") ||
        rel.startsWith(".cache/opencode");
      if (!isKnownSub) throw new ExecError("invalid_input", "write_path_protected");
    }
    result.push(rel);
  }
  return [...new Set(result)];
}

async function resolveWslDistro(
  host: WslHost,
  distro: string,
  signal: AbortSignal,
): Promise<WslRegistration> {
  const managed = isManagedWslDistributionName(distro);
  const choice = managed
    ? ({ kind: "managed" } as const)
    : ({ kind: "existing", name: distro } as const);
  return requireWsl2(await findRegistration(host, choice, signal, managed ? distro : undefined));
}

async function validateWorkspaceRoots(
  host: WslHost,
  cwd: string,
  writeRoots: readonly string[],
  denyWriteRoots: readonly string[],
  signal: AbortSignal,
): Promise<{
  guestCwd: string;
  canonicalCwd: string;
  canonicalRoots: string[];
  nestedDenyWriteRoots: string[];
}> {
  if (!writeRoots.length) throw new ExecError("outside_workplace");
  const resolvedCwd = win32.resolve(cwd);
  const resolvedRoots = writeRoots.map((root) => win32.resolve(root));
  const resolvedDenied = denyWriteRoots.map((root) => win32.resolve(root));
  // Validate drive syntax and local-drive membership BEFORE calling realpath (avoids touching shares).
  const drives = new Set<string>();
  const guestCwdCheck = wslPath(resolvedCwd);
  drives.add(resolvedCwd.charAt(0).toUpperCase());
  for (const root of [...resolvedRoots, ...resolvedDenied]) {
    wslPath(root);
    drives.add(root.charAt(0).toUpperCase());
  }
  const local = await localWslDrives(host, signal);
  for (const drive of drives) {
    if (!local.has(drive)) throw new WslError("wsl_path_unsupported");
  }
  const canonicalCwd = await realpath(resolvedCwd).catch(() => {
    throw new WslError("wsl_path_unsupported");
  });
  const canonicalRoots = await Promise.all(
    resolvedRoots.map((root) =>
      realpath(root).catch(() => {
        throw new WslError("wsl_path_unsupported");
      }),
    ),
  );
  const canonicalDenied = await Promise.all(
    resolvedDenied.map((root) =>
      realpath(root).catch(() => {
        throw new WslError("wsl_path_unsupported");
      }),
    ),
  );
  // Re-verify canonical targets did not jump via a junction onto a non-local drive.
  const guestCwd = wslPath(canonicalCwd);
  if (!local.has(canonicalCwd.charAt(0).toUpperCase())) throw new WslError("wsl_path_unsupported");
  for (const root of [...canonicalRoots, ...canonicalDenied]) {
    wslPath(root);
    if (!local.has(root.charAt(0).toUpperCase())) throw new WslError("wsl_path_unsupported");
  }
  if (
    guestCwd.toLowerCase() !== guestCwdCheck.toLowerCase() &&
    !local.has(canonicalCwd.charAt(0).toUpperCase())
  )
    throw new WslError("wsl_path_unsupported");
  if (!canonicalRoots.some((root) => withinWindows(root, canonicalCwd)))
    throw new ExecError("outside_workplace");
  for (const denied of canonicalDenied)
    if (canonicalRoots.some((root) => withinWindows(denied, root)))
      throw new ExecError("outside_workplace", "profile_write_root");
  const nestedDenyWriteRoots = [
    ...new Set(
      canonicalDenied.filter((denied) =>
        canonicalRoots.some((root) => withinWindows(root, denied)),
      ),
    ),
  ];
  return { guestCwd, canonicalCwd, canonicalRoots, nestedDenyWriteRoots };
}

/** Find Linux `node` inside the distro when running a JS adapter or npm entry script. */
async function resolveWslNode(
  host: WslHost,
  registration: WslRegistration,
  hint: string | undefined,
  signal: AbortSignal,
): Promise<string> {
  if (hint && POS_ABS_RE.test(hint) && !hint.startsWith("/mnt/")) return hint;
  const result = await guestCommand(
    host,
    registration,
    [
      "/bin/sh",
      "-c",
      `
HOME_DIR=\${HOME:-$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6)}
for d in /usr/local/bin /usr/bin /bin "$HOME_DIR/.local/bin" "$HOME_DIR/.volta/bin" "$HOME_DIR/.nvm/current/bin" "$HOME_DIR/.fnm/current/bin"; do
  if test -f "$d/node" && test -x "$d/node"; then
    readlink -f "$d/node" 2>/dev/null || printf '%s' "$d/node"
    exit 0
  fi
done
if test -d "$HOME_DIR/.nvm/versions/node"; then
  for v in $(ls -1 "$HOME_DIR/.nvm/versions/node" 2>/dev/null | sort -Vr | head -n 8); do
    if test -f "$HOME_DIR/.nvm/versions/node/$v/bin/node" && test -x "$HOME_DIR/.nvm/versions/node/$v/bin/node"; then
      printf '%s' "$HOME_DIR/.nvm/versions/node/$v/bin/node"
      exit 0
    fi
  done
fi
exit 1
`,
    ],
    signal,
    { timeout: WSL_START_TIMEOUT_MS },
  );
  if (result.timedOut) throw new IsolationStartError("wsl_unresponsive");
  const found = result.stdout.trim();
  if (result.code !== 0 || !POS_ABS_RE.test(found) || found.startsWith("/mnt/"))
    throw new ExecError("isolation_unavailable", "isolation_start_failed");
  return found;
}

async function resolveGuestHome(
  host: WslHost,
  registration: WslRegistration,
  signal: AbortSignal,
): Promise<string> {
  const res = await guestCommand(
    host,
    registration,
    [
      "/bin/sh",
      "-c",
      'if test -n "$HOME"; then printf "%s" "$HOME"; else getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6; fi',
    ],
    signal,
    { timeout: WSL_START_TIMEOUT_MS },
  );
  if (res.timedOut) throw new IsolationStartError("wsl_unresponsive");
  const home = res.stdout.trim();
  if (res.code !== 0 || !POS_ABS_RE.test(home) || home === "/")
    throw new ExecError("isolation_unavailable", "isolation_start_failed");
  return home;
}

async function gitMetadataDirs(roots: readonly string[], signal: AbortSignal): Promise<string[]> {
  const queue = [...roots];
  const protectedPaths = new Set<string>();
  const seen = new Set<string>();
  let entries = 0;
  for (const root of queue) {
    signal.throwIfAborted();
    if (seen.has(root)) continue;
    seen.add(root);
    const dir = await opendir(root).catch(() => undefined);
    if (!dir) continue;
    for await (const entry of dir) {
      signal.throwIfAborted();
      if (++entries > 100_000 || protectedPaths.size > 256)
        throw new ExecError("isolation_scan_limit");
      const path = win32.join(root, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.name.toLowerCase() === ".git") protectedPaths.add(path);
      else if (entry.isDirectory()) queue.push(path);
    }
  }
  return [...protectedPaths];
}

/**
 * Verifies that `registration` is the currently selected WSL2 isolation distro, has bubblewrap,
 * and has a passing self-test record for this app version (either on the workspace or setup-probe).
 */
async function verifySandboxDistro(
  host: WslHost,
  dataDir: string,
  registration: WslRegistration,
  appVersion: string | undefined,
  workspace: string,
  signal: AbortSignal,
) {
  const paths = wslPaths(dataDir);
  const choice = await readWslState(win32.join(paths.state, wslSelectionName), WslChoiceSchema);
  if (!choice) throw new ExecError("isolation_unavailable", "isolation_start_failed");
  const expected =
    choice.kind === "managed"
      ? (await managedRegistration(host, paths, signal)).registration
      : await findRegistration(host, choice, signal);
  if (expected?.version !== 2 || expected.id.toLowerCase() !== registration.id.toLowerCase())
    throw new ExecError("isolation_unavailable", "isolation_start_failed");
  const bubblewrap = await hasBubblewrap(host, registration, signal).catch((error: unknown) => {
    if (error instanceof WslError && error.reason === "wsl_unresponsive")
      throw new IsolationStartError("wsl_unresponsive");
    throw error;
  });
  if (!bubblewrap) throw new ExecError("isolation_unavailable", "isolation_start_failed");
  if (appVersion) {
    const setupProbe = win32.join(paths.state, "setup-probe");
    const verified =
      (await cachedSelfTest(paths, registration, appVersion, workspace)) ??
      (await cachedSelfTest(paths, registration, appVersion, setupProbe));
    if (!verified?.passed) throw new ExecError("isolation_unavailable", "isolation_start_failed");
  }
}

// Guest supervisor for sandboxed WSL ACP agents:
// - Keeps stdin & stdout cleanly attached to the bwrap child for ACP JSON-RPC framing.
// - Sets up outside-bwrap socat (direct TCP or hvsocket FIFO) when proxy_mode != "none",
//   bind-mounting $state/proxy.sock into /run/pibot-proxy.sock inside bwrap (--unshare-net).
// - Cleans up proxy helper and temp dir on exit.
const AGENT_SUPERVISE = `
set +e
PATH=/usr/bin:/bin
export PATH
proxy_mode=$1
proxy_host=$2
proxy_port=$3
ctl_marker=$4
shift 4
state=$(mktemp -d /tmp/pibot-wsl-agent-XXXXXX) || exit 1
proxy_pid=""
cleanup() {
  if test -n "$proxy_pid"; then kill "$proxy_pid" 2>/dev/null; wait "$proxy_pid" 2>/dev/null; fi
  rm -rf "$state"
}
trap cleanup EXIT HUP INT TERM
if test "$proxy_mode" = "direct"; then
  /usr/bin/socat UNIX-LISTEN:"$state/proxy.sock",mode=600,fork TCP:"$proxy_host":"$proxy_port" </dev/null >/dev/null 2>&1 &
  proxy_pid=$!
  i=0
  while test ! -S "$state/proxy.sock" && test "$i" -lt 100; do i=$((i + 1)); sleep 0.01; done
  test -S "$state/proxy.sock" || exit 1
  bwrap_cmd=$1
  shift
  "$bwrap_cmd" --bind "$state/proxy.sock" /run/pibot-proxy.sock "$@"
  status=$?
elif test "$proxy_mode" = "hvsocket"; then
  mkfifo -m 600 "$state/ctl" || exit 1
  exec 6<>"$state/ctl"
  cat >"$state/bridge.sh" <<'EOF'
#!/bin/sh
state_dir=$(dirname "$0")
n=$(awk 'BEGIN{srand(); print int(rand()*1000000)}')
sock="$state_dir/b-$$-$n.sock"
(
  i=0
  while test ! -S "$sock" && test "$i" -lt 200; do i=$((i + 1)); sleep 0.01; done
  if test -S "$sock"; then printf '%s\n' "$sock" >&6; fi
) &
exec /usr/bin/socat -T 300 UNIX-LISTEN:"$sock",mode=600,unlink-early STDIO
EOF
  chmod 700 "$state/bridge.sh" || exit 1
  /usr/bin/socat UNIX-LISTEN:"$state/proxy.sock",mode=600,fork EXEC:"$state/bridge.sh" </dev/null >/dev/null 2>&1 &
  proxy_pid=$!
  i=0
  while test ! -S "$state/proxy.sock" && test "$i" -lt 100; do i=$((i + 1)); sleep 0.01; done
  test -S "$state/proxy.sock" || exit 1
  printf '%s%s\\n' "$ctl_marker" "$state/ctl" >&2
  bwrap_cmd=$1
  shift
  "$bwrap_cmd" --bind "$state/proxy.sock" /run/pibot-proxy.sock "$@"
  status=$?
else
  "$@"
  status=$?
fi
exit "$status"
`;

// Inside bwrap: starts the loopback socat listener bridging 127.0.0.1:<guestPort> -> /run/pibot-proxy.sock,
// then execs the ACP agent directly so stdin/stdout stay pure JSON-RPC.
const GUEST_PROXY_EXEC = `
/usr/bin/socat TCP-LISTEN:"$1",bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:/run/pibot-proxy.sock </dev/null >/dev/null 2>&1 &
shift
sleep 0.05
exec "$@"
`;

/**
 * Computes safe read-only runtime bind mounts for a binary located outside `/usr`/`/bin` (e.g.
 * `~/.local/bin/opencode` or `~/.nvm/versions/node/v22/bin/qwen`) without opening the whole `$HOME`.
 */
function runtimeReadOnlyRoot(binaryPath: string, guestHome: string): string | undefined {
  const dir = posix.dirname(binaryPath);
  if (
    dir === "/usr/bin" ||
    dir === "/bin" ||
    dir === "/usr/local/bin" ||
    dir.startsWith("/usr/") ||
    dir.startsWith("/bin/")
  )
    return undefined;
  const homePrefix = guestHome.endsWith("/") ? guestHome : `${guestHome}/`;
  if (binaryPath.startsWith(homePrefix)) {
    const rel = binaryPath.slice(homePrefix.length);
    const first = rel.split("/")[0];
    if (!first) return undefined;
    // Never mount the entire ~/.config or sensitive dirs as a binary root; narrow to second segment when under .local.
    if (first === ".local") {
      const second = rel.split("/")[1];
      return second ? posix.join(guestHome, first, second) : undefined;
    }
    if (first === ".ssh" || first === ".gnupg" || first === ".aws") return undefined;
    return posix.join(guestHome, first);
  }
  // System install outside /usr (e.g. /opt/..., /home/linuxbrew/..., /nix/...).
  const first = binaryPath.split("/")[1];
  if (first === "opt" || first === "nix" || first === "snap") return `/${first}`;
  return dir;
}

export async function startWslExternalAgent(
  options: ExternalAgentLaunch & { wsl: NonNullable<ExternalAgentLaunch["wsl"]> },
): Promise<ConnectorServerStream> {
  options.signal.throwIfAborted();
  if (options.platform !== "win32") throw new ExecError("isolation_unavailable");
  const systemRoot = installedWindowsRoot(options.sandbox.env);
  if (!systemRoot) throw new ExecError("isolation_unavailable");
  const host = wslHost(systemRoot, runWslProcess);
  const registration = await resolveWslDistro(host, options.wsl.distro, options.signal);
  const { guestCwd, canonicalRoots, nestedDenyWriteRoots } = await validateWorkspaceRoots(
    host,
    options.cwd,
    options.sandbox.writeRoots,
    options.sandbox.denyWriteRoots ?? [],
    options.signal,
  );

  // Resolve guest command & arguments (reusing the exact same native/adapter target shape).
  let guestCommandPath: string;
  let guestArgs: string[];
  if (options.program.kind === "node") {
    guestCommandPath = await resolveWslNode(
      host,
      registration,
      options.wsl.nodePath,
      options.signal,
    );
    const script = win32.isAbsolute(options.program.script)
      ? wslPath(await realpath(options.program.script))
      : options.program.script;
    if (!POS_ABS_RE.test(script)) throw new ExecError("invalid_input");
    guestArgs = [script, ...options.program.args];
  } else {
    if (!POS_ABS_RE.test(options.program.path)) throw new ExecError("invalid_input");
    guestCommandPath = options.program.path;
    guestArgs = [...options.program.args];
  }

  const extraEnv = guestEnvPairs(options.env);
  const binDir = posix.dirname(guestCommandPath);

  if (options.isolation === "unisolated") {
    // Unisolated WSL distro: launch directly via `wsl.exe -d <distro> --cd <mapped dir>`
    // with the existing Windows unisolated confirmation gate (`beforeUnisolatedSpawn`).
    const wrapper =
      'dir=$1; shift; PATH="$dir:$PATH:/usr/local/bin:/usr/bin:/bin"; export PATH; exec /usr/bin/env "$@"';
    const wslArgs = [
      "--distribution",
      registration.name,
      "--cd",
      guestCwd,
      "--exec",
      "/bin/sh",
      "-c",
      wrapper,
      "pibot-wsl-agent",
      binDir,
      ...extraEnv,
      guestCommandPath,
      ...guestArgs,
    ];
    return startUnisolatedConnectorServer({
      platform: "win32",
      command: host.program,
      args: wslArgs,
      cwd: options.cwd,
      env: {
        SystemRoot: systemRoot,
        WSLENV: "",
        WSL_UTF8: "1",
      },
      readWriteRoots: canonicalRoots,
      windowsRoot: systemRoot,
      ...(options.beforeUnisolatedSpawn ? { beforeSpawn: options.beforeUnisolatedSpawn } : {}),
      signal: options.signal,
      ...(options.redactor ? { redactor: options.redactor } : {}),
    });
  }

  // Sandboxed WSL distro: must match Pi Bot's verified WSL2 isolation distro; never falls back.
  await verifySandboxDistro(
    host,
    options.sandbox.dataDir,
    registration,
    options.wsl.appVersion,
    canonicalRoots[0] ?? options.cwd,
    options.signal,
  );

  // Enforce Pi Bot data-dir isolation for writeRoots (only this Bot's or group's own home).
  const dataDir = await realpath(resolve(options.sandbox.dataDir));
  const ownHomes: string[] = [];
  if (options.sandbox.botId !== undefined) {
    if (!BOT_ID_RE.test(options.sandbox.botId)) throw new ExecError("invalid_input");
    ownHomes.push(win32.join(dataDir, "bots", options.sandbox.botId, "home"));
  }
  if (options.sandbox.groupId !== undefined) {
    if (!BOT_ID_RE.test(options.sandbox.groupId)) throw new ExecError("invalid_input");
    ownHomes.push(win32.join(dataDir, "groups", options.sandbox.groupId, "home"));
  }
  for (const root of canonicalRoots) {
    if (!wslAppDataPathAllowed(dataDir, root, ownHomes))
      throw new ExecError("outside_workplace", "profile_write_root");
  }

  // Validate readRoots (adapters, codex launcher, dsh overlay) stay inside dataDir.
  const localDrives = await localWslDrives(host, options.signal);
  const guestReadRoots: string[] = [];
  for (const root of options.sandbox.readRoots) {
    const canonical = await realpath(resolve(root));
    if (!withinWindows(dataDir, canonical) || !localDrives.has(canonical.charAt(0).toUpperCase()))
      throw new ExecError("invalid_input", "profile_read_root");
    guestReadRoots.push(wslPath(canonical));
  }

  // Validate network domains & start host per-domain proxy if the agent needs network access.
  const domains = [...new Set(options.sandbox.allowances.network.map((d) => d.toLowerCase()))];
  if (domains.some((d) => !DOMAIN_RE.test(d))) throw new ExecError("invalid_input");

  const guestHome = await resolveGuestHome(host, registration, options.signal);
  const allowRw = validatedWslAllowances(
    options.sandbox.agentKind,
    options.sandbox.allowances.readWrite,
    "readWrite",
  );
  const allowRo = validatedWslAllowances(
    options.sandbox.agentKind,
    options.sandbox.allowances.readOnly,
    "readOnly",
  );
  const gitMounts = await wslGitMounts(
    await gitMetadataDirs(canonicalRoots, options.signal),
    options.signal,
  );

  let hostProxy: WslNetworkProxy | undefined;
  let proxyMode: "none" | "direct" | "hvsocket" = "none";
  let proxyHost = "127.0.0.1";
  let proxyPort = 0;

  if (domains.length > 0) {
    const transport = await probeWslProxyTransport(host, registration, options.signal);
    if (!transport.available) throw new IsolationStartError(transport.reason, transport.facts);
    proxyMode = transport.mode;
    proxyHost = transport.host;
    hostProxy = await createWslNetworkProxy({
      listenHost: transport.host,
      allowAll: false,
      allowedDomains: domains,
      ...(options.sandbox.parentProxy ? { parentProxy: { url: options.sandbox.parentProxy } } : {}),
    });
    proxyPort = hostProxy.port;
  }

  // Build bwrap arguments reusing wslBubblewrap (--unshare-all --unshare-user --disable-userns ...).
  const bwrapArgs: string[] = [
    ...wslBubblewrap,
    "--ro-bind-try",
    "/etc/resolv.conf",
    "/etc/resolv.conf",
    "--ro-bind-try",
    "/etc/hosts",
    "/etc/hosts",
    "--ro-bind-try",
    "/etc/nsswitch.conf",
    "/etc/nsswitch.conf",
    "--ro-bind-try",
    "/etc/passwd",
    "/etc/passwd",
    "--ro-bind-try",
    "/opt",
    "/opt",
    "--ro-bind-try",
    "/home/linuxbrew",
    "/home/linuxbrew",
    "--dir",
    "/tmp/pibot-agent-tmp",
    // Hide the guest's real $HOME behind an ephemeral tmpfs, then mount only validated grants.
    "--tmpfs",
    guestHome,
  ];

  // Mount the binary's own runtime tree read-only (e.g. ~/.nvm, ~/.local/bin, ~/.opencode/bin).
  const runtimeRoots = new Set<string>();
  const cmdRoot = runtimeReadOnlyRoot(guestCommandPath, guestHome);
  if (cmdRoot) runtimeRoots.add(cmdRoot);
  if (options.program.kind === "program") {
    // Also mount the agent binary's parent if distinct (e.g. ~/.local/share/cursor-agent).
    const parentRoot = runtimeReadOnlyRoot(posix.dirname(guestCommandPath), guestHome);
    if (parentRoot) runtimeRoots.add(parentRoot);
  }
  for (const rt of runtimeRoots) {
    bwrapArgs.push("--ro-bind-try", rt, rt);
  }

  // Mount validated agent state directories inside $HOME.
  for (const rel of allowRo) {
    const full = posix.join(guestHome, rel);
    bwrapArgs.push("--ro-bind-try", full, full);
  }
  for (const rel of allowRw) {
    const full = posix.join(guestHome, rel);
    bwrapArgs.push("--bind-try", full, full);
    for (const deniedChild of AGENT_SANDBOX_GRANT_WRITE_DENIES[rel] ?? []) {
      const deniedFull = posix.join(full, deniedChild);
      bwrapArgs.push("--ro-bind-try", deniedFull, deniedFull);
    }
  }

  // Mount workspace write roots (R/W); Git hooks and settings inside them stay read-only.
  for (const root of canonicalRoots) {
    const mapped = wslPath(root);
    bwrapArgs.push("--bind", mapped, mapped);
  }
  bwrapArgs.push(...gitMountArgs(gitMounts, wslPath));
  for (const denied of nestedDenyWriteRoots) {
    const mapped = wslPath(denied);
    bwrapArgs.push("--ro-bind", mapped, mapped);
  }
  for (const readRoot of guestReadRoots) {
    bwrapArgs.push("--ro-bind", readRoot, readRoot);
  }

  const guestPathEnv = [binDir, "/usr/local/bin", "/usr/bin", "/bin"].join(":");
  bwrapArgs.push(
    "--setenv",
    "HOME",
    guestHome,
    "--setenv",
    "TMPDIR",
    "/tmp/pibot-agent-tmp",
    "--setenv",
    "CLAUDE_CODE_TMPDIR",
    "/tmp/pibot-agent-tmp",
    "--setenv",
    "npm_config_cache",
    "/tmp/pibot-agent-tmp/npm-cache",
    "--setenv",
    "npm_config_logs_dir",
    "/tmp/pibot-agent-tmp/npm-logs",
    "--setenv",
    "PATH",
    guestPathEnv,
    "--setenv",
    "DO_NOT_TRACK",
    "1",
    "--setenv",
    "NEXT_TELEMETRY_DISABLED",
    "1",
    "--setenv",
    "NPM_CONFIG_UPDATE_NOTIFIER",
    "false",
  );
  for (const pair of extraEnv) {
    const eq = pair.indexOf("=");
    if (eq > 0) bwrapArgs.push("--setenv", pair.slice(0, eq), pair.slice(eq + 1));
  }
  if (hostProxy) {
    const proxyUrl = `http://${hostProxy.user}:${hostProxy.password}@127.0.0.1:${AGENT_PROXY_GUEST_PORT}`;
    for (const key of [
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "ALL_PROXY",
      "http_proxy",
      "https_proxy",
      "all_proxy",
      "npm_config_proxy",
      "npm_config_https_proxy",
    ]) {
      bwrapArgs.push("--setenv", key, proxyUrl);
    }
    bwrapArgs.push(
      "--setenv",
      "NO_PROXY",
      "localhost,127.0.0.1",
      "--setenv",
      "no_proxy",
      "localhost,127.0.0.1",
      "--setenv",
      "NODE_USE_ENV_PROXY",
      "1",
    );
  }
  bwrapArgs.push("--chdir", guestCwd, "--");
  if (hostProxy) {
    bwrapArgs.push(
      "/bin/sh",
      "-c",
      GUEST_PROXY_EXEC,
      "pibot-wsl-agent-exec",
      String(AGENT_PROXY_GUEST_PORT),
      guestCommandPath,
      ...guestArgs,
    );
  } else {
    bwrapArgs.push(guestCommandPath, ...guestArgs);
  }

  const ctlMarker = `pibot-wsl-agent-ctl-${randomUUID()}:`;
  let child: ChildProcessWithoutNullStreams;
  try {
    options.signal.throwIfAborted();
    child = spawn(
      host.program,
      [
        "--distribution",
        registration.name,
        "--cd",
        "/",
        "--exec",
        "/bin/sh",
        "-c",
        AGENT_SUPERVISE,
        "pibot-wsl-agent-sup",
        proxyMode,
        proxyHost,
        String(proxyPort),
        ctlMarker,
        ...bwrapArgs,
      ],
      {
        cwd: options.cwd,
        env: { SystemRoot: systemRoot, WSLENV: "", WSL_UTF8: "1" },
        windowsHide: true,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
  } catch (error) {
    await hostProxy?.close().catch(() => undefined);
    throw error;
  }

  // Track hvsocket control reader & per-connection bridges (identical to command-process.ts).
  let ctlReader: ChildProcess | undefined;
  const bridgeChildren = new Set<ChildProcess>();
  const startHvsocketControl = (ctlPath: string) => {
    if (proxyMode !== "hvsocket" || !hostProxy || ctlReader || !CTL_PATH_RE.test(ctlPath)) return;
    const reader = spawn(
      host.program,
      ["--distribution", registration.name, "--cd", "/", "--exec", "/bin/cat", ctlPath],
      {
        shell: false,
        windowsHide: true,
        env: { SystemRoot: systemRoot, WSLENV: "", WSL_UTF8: "1" },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    ctlReader = reader;
    let buf = "";
    reader.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      buf += chunk;
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const sockPath = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        nl = buf.indexOf("\n");
        if (!BRIDGE_SOCK_RE.test(sockPath)) continue;
        if (bridgeChildren.size >= MAX_HVSOCKET_BRIDGES || closed) continue;
        const helper = spawn(
          host.program,
          [
            "--distribution",
            registration.name,
            "--cd",
            "/",
            "--exec",
            "/usr/bin/socat",
            "STDIO",
            `UNIX-CONNECT:${sockPath}`,
          ],
          {
            shell: false,
            windowsHide: true,
            env: { SystemRoot: systemRoot, WSLENV: "", WSL_UTF8: "1" },
            stdio: ["pipe", "pipe", "ignore"],
          },
        );
        bridgeChildren.add(helper);
        const upstream = connectTcp(proxyPort, "127.0.0.1");
        const tearDown = () => {
          upstream.destroy();
          if (helper.exitCode === null) helper.kill();
        };
        upstream.on("error", tearDown);
        helper.on("error", tearDown);
        helper.once("close", () => {
          bridgeChildren.delete(helper);
          upstream.destroy();
        });
        upstream.once("close", () => {
          if (helper.exitCode === null) helper.kill();
        });
        helper.stdout.pipe(upstream);
        upstream.pipe(helper.stdin);
      }
    });
    reader.on("error", () => {
      /* Teardown handles closed readers cleanly. */
    });
  };
  const stopHvsocketBridges = () => {
    if (ctlReader && ctlReader.exitCode === null) ctlReader.kill();
    ctlReader = undefined;
    for (const helper of bridgeChildren) {
      if (helper.exitCode === null) helper.kill();
    }
    bridgeChildren.clear();
  };

  const messages = new Set<(message: string) => void>();
  const closes = new Set<() => void>();
  const queued: string[] = [];
  let queuedBytes = 0;
  let buffer = "";
  let closed = false;
  let failed: Error | undefined;
  let spawnFailed = false;
  let stopRequested = false;
  let exit: { code: number | null; signal: string | null; own: boolean } | undefined;
  const stderr = stderrCapture();
  let shutdown: Promise<void> | undefined;
  let writes = Promise.resolve();
  const decoder = new StringDecoder("utf8");

  child.once("exit", (code, signal) => {
    exit ??= { code, signal, own: !stopRequested };
  });
  const exited = new Promise<void>((resolveExit) =>
    child.once("close", (code, signal) => {
      closed = true;
      exit ??= { code, signal, own: !stopRequested };
      stopHvsocketBridges();
      void hostProxy?.close().catch(() => undefined);
      for (const listener of closes) listener();
      resolveExit();
    }),
  );
  child.on("error", () => {
    if (!child.pid) spawnFailed = true;
    failed = new Error("connector_process_unavailable");
  });
  child.stdin.on("error", () => {
    failed = new Error("connector_process_write_failed");
  });

  // Intercept the one-line hvsocket ctl marker from stderr before redacting/storing stderr.
  const stderrDecoder = new StringDecoder("utf8");
  const redacted = options.redactor?.stream();
  let ctlPending = "";
  let ctlConsumed = proxyMode !== "hvsocket";
  const pushStderr = (raw: string, flush = false) => {
    let visible = raw;
    if (!ctlConsumed) {
      ctlPending += raw;
      const idx = ctlPending.indexOf(ctlMarker);
      if (idx !== -1) {
        const nl = ctlPending.indexOf("\n", idx);
        if (nl !== -1) {
          const ctlPath = ctlPending.slice(idx + ctlMarker.length, nl).trim();
          visible = ctlPending.slice(0, idx) + ctlPending.slice(nl + 1);
          ctlPending = "";
          ctlConsumed = true;
          startHvsocketControl(ctlPath);
        } else if (!flush) {
          return;
        } else {
          visible = ctlPending;
          ctlPending = "";
          ctlConsumed = true;
        }
      } else if (!flush && ctlPending.length < ctlMarker.length + 64) {
        return;
      } else {
        visible = ctlPending;
        ctlPending = "";
      }
    }
    if (!visible) return;
    const cleaned = redacted ? redacted.push(visible) : visible;
    stderr.add(cleaned);
  };
  child.stderr.on("data", (chunk: Buffer) => pushStderr(stderrDecoder.write(chunk)));
  child.stderr.once("end", () => {
    pushStderr(stderrDecoder.end(), true);
    if (redacted) stderr.add(redacted.finish());
  });
  child.stderr.once("error", () => {});

  child.stdout.on("data", (chunk: Buffer) => {
    buffer += decoder.write(chunk);
    if (Buffer.byteLength(buffer) > MAX_FRAME_BYTES) {
      failed = new Error("connector_frame_too_large");
      void close().catch(() => undefined);
      return;
    }
    let boundary = buffer.indexOf("\n");
    while (boundary >= 0) {
      const message = buffer.slice(0, boundary).replace(/\r$/, "");
      buffer = buffer.slice(boundary + 1);
      if (message) {
        if (messages.size) for (const listener of messages) listener(message);
        else {
          queuedBytes += Buffer.byteLength(message);
          if (queuedBytes > MAX_FRAME_BYTES) {
            failed = new Error("connector_frame_too_large");
            void close().catch(() => undefined);
            return;
          }
          queued.push(message);
        }
      }
      boundary = buffer.indexOf("\n");
    }
  });

  const killTree = async () => {
    stopHvsocketBridges();
    if (closed) return;
    const pid = child.pid;
    if (pid) {
      await new Promise<void>((resolveKill) => {
        const killer = spawn(
          win32.join(systemRoot, "System32", "taskkill.exe"),
          ["/PID", String(pid), "/T", "/F"],
          { windowsHide: true, stdio: "ignore", shell: false },
        );
        killer.once("error", () => resolveKill());
        killer.once("close", () => resolveKill());
      });
    }
    await exited;
  };
  const close = () => {
    if (!closed && !exit) stopRequested = true;
    shutdown ??= killTree()
      .finally(() => hostProxy?.close().catch(() => undefined))
      .catch((error) => {
        shutdown = undefined;
        throw error;
      });
    return shutdown;
  };
  const diagnose = async (): Promise<ConnectorServerDiagnosis> => {
    if (!spawnFailed) await settleWithin(exited, EXIT_SETTLE_MS);
    const own = exit?.own === true;
    return {
      exited: own,
      exitCode: own ? (exit?.code ?? null) : null,
      signal: own ? (exit?.signal ?? null) : null,
      hostFailed: false,
      spawnFailed,
      outsideSandbox: false,
      stderrTail: stderr.tail().slice(-DIAGNOSIS_STDERR_CHARS),
      stderrFirstLine: stderr.firstLine(),
      denials: [],
    };
  };

  const abort = () => {
    void close().catch(() => undefined);
  };
  options.signal.addEventListener("abort", abort, { once: true });
  try {
    await new Promise<void>((resolveSpawn, rejectSpawn) => {
      child.once("spawn", resolveSpawn);
      child.once("error", () => rejectSpawn(new Error("connector_process_unavailable")));
    });
    options.signal.throwIfAborted();
  } catch (error) {
    await close().catch(() => undefined);
    if (options.signal.aborted) throw error;
    throw new ConnectorStartError("process_spawn_failed", await diagnose());
  } finally {
    options.signal.removeEventListener("abort", abort);
  }

  return {
    write(message, signal) {
      const pending = writes.then(async () => {
        signal.throwIfAborted();
        if (closed || failed) throw new Error("connector_process_unavailable");
        if (Buffer.byteLength(message) > MAX_FRAME_BYTES || /[\r\n]/.test(message))
          throw new Error("connector_invalid_frame");
        await new Promise<void>((resolveWrite, rejectWrite) =>
          child.stdin.write(`${message}\n`, (error) =>
            error ? rejectWrite(new Error("connector_process_write_failed")) : resolveWrite(),
          ),
        );
      });
      writes = pending.catch(() => undefined);
      return pending;
    },
    onMessage(listener) {
      messages.add(listener);
      for (const message of queued.splice(0)) listener(message);
      queuedBytes = 0;
      return () => messages.delete(listener);
    },
    onClose(listener) {
      closes.add(listener);
      if (closed) listener();
      return () => closes.delete(listener);
    },
    close,
    stderrTail: stderr.tail,
    stderrFirstLine: stderr.firstLine,
    diagnose,
  };
}
