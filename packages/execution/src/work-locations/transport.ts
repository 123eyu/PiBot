import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, mkdtemp, open, readFile, rm } from "node:fs/promises";
import { join, posix, win32 } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { installedWindowsRoot } from "../core/windows-environment.ts";
import { localWslDrives, MANAGED_WSL_DISTRIBUTION, wslHost } from "../wsl/host.ts";
import { wslPath } from "../wsl/paths.ts";

export type LocationEndpoint = { kind: "ssh" | "wsl"; address: string };
export type LocationOperation =
  | "discover"
  | "check"
  | "install"
  | "connect"
  | "trust"
  | "remove"
  | "drives";
export type LocationAudit = (entry: {
  kind: LocationEndpoint["kind"];
  operation: LocationOperation;
  outcome: "started" | "completed" | "failed" | "cancelled";
}) => void;
export interface LocationHost {
  platform: NodeJS.Platform;
  env: Readonly<NodeJS.ProcessEnv>;
  userHome: string;
  tempDir: string;
  audit: LocationAudit;
}

const sshTarget = /^(?:[a-z\d_][a-z\d_.-]{0,63}@)?(?:[a-z\d][a-z\d_.-]{0,252}|\[[\da-f:.]+\])$/i;
const distro = /^(?!-)[^\p{Cc}\p{Cf}]{1,128}$/u;
const fingerprint = /\bSHA256:[a-zA-Z0-9+/]{43}\b/;
const maxOutput = 64 * 1024;

function allowedDistro(name: string) {
  return (
    distro.test(name) &&
    ![
      MANAGED_WSL_DISTRIBUTION,
      "docker-desktop",
      "docker-desktop-data",
      "rancher-desktop",
      "rancher-desktop-data",
    ].includes(name.toLowerCase())
  );
}

export type LocationFailure =
  | "invalid_address"
  | "ssh_missing"
  | "wsl_missing"
  | "unknown_host"
  | "host_changed"
  | "login_required"
  | "offline"
  | "unsupported"
  | "asset_unavailable"
  | "install_failed";

export class LocationProcessError extends Error {
  readonly reason: LocationFailure;
  readonly fingerprint?: string;
  constructor(reason: LocationFailure, fingerprint?: string) {
    super(reason);
    this.reason = reason;
    this.fingerprint = fingerprint;
    this.name = "LocationProcessError";
  }
}

function program(host: LocationHost, kind: LocationEndpoint["kind"]) {
  if (kind === "ssh" && host.platform !== "win32") return join("/usr", "bin", "ssh");
  const root = host.platform === "win32" && installedWindowsRoot(host.env);
  return root
    ? win32.join(root, "System32", ...(kind === "ssh" ? ["OpenSSH", "ssh.exe"] : ["wsl.exe"]))
    : undefined;
}

function environment(host: LocationHost): NodeJS.ProcessEnv {
  const names =
    /^(PATH|HOME|USER|LOGNAME|SSH_AUTH_SOCK|LANG|LC_ALL|TMPDIR|SYSTEMROOT|SYSTEMDRIVE|WINDIR|USERPROFILE|LOCALAPPDATA|APPDATA|TEMP|TMP|USERNAME)$/i;
  return {
    ...Object.fromEntries(Object.entries(host.env).filter(([name]) => names.test(name))),
    ...(host.platform === "win32" ? { WSLENV: "", WSL_UTF8: "1" } : { LC_ALL: "C" }),
  };
}

export async function openLocationProcess(
  host: LocationHost,
  kind: LocationEndpoint["kind"],
  args: readonly string[],
  operation: LocationOperation,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const executable = program(host, kind);
  const usable =
    executable &&
    (await access(executable, constants.X_OK).then(
      () => true,
      () => false,
    ));
  if (!executable || !usable)
    throw new LocationProcessError(kind === "ssh" ? "ssh_missing" : "wsl_missing");
  host.audit({ kind, operation, outcome: "started" });
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(executable, args, {
      env: environment(host),
      shell: false,
      windowsHide: true,
      stdio: "pipe",
    });
  } catch {
    host.audit({ kind, operation, outcome: "failed" });
    throw new LocationProcessError("offline");
  }
  let stderr = Buffer.alloc(0);
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = Buffer.concat([stderr, chunk]).subarray(-maxOutput);
  });
  // Cancellation may close stdin while an upload is still flushing.
  child.stdin.on("error", () => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  let forced = false;
  const close = () => {
    if (timer || child.exitCode !== null || child.signalCode !== null) return;
    forced = true;
    // EOF lets the guest drain its own jobs before terminating the local transport.
    child.stdin.end();
    timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    timer.unref();
  };
  const done = new Promise<{ code: number | null; stderr: string }>((resolve) => {
    child.once("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", close);
      host.audit({
        kind,
        operation,
        outcome: forced || signal.aborted ? "cancelled" : code === 0 ? "completed" : "failed",
      });
      resolve({ code, stderr: stderr.toString("utf8") });
    });
  });
  child.on("error", () => {
    // close owns error and exit accounting. Native error messages can carry local paths.
  });
  signal.addEventListener("abort", close, { once: true });
  if (signal.aborted) close();
  return { stdin: child.stdin, stdout: child.stdout, done, close };
}

function sshArgs(address: string, options: readonly string[]) {
  if (!sshTarget.test(address)) throw new LocationProcessError("invalid_address");
  return [
    "-T",
    "-x",
    "-a",
    "-v",
    "-oBatchMode=yes",
    "-oFingerprintHash=sha256",
    "-oPasswordAuthentication=no",
    "-oKbdInteractiveAuthentication=no",
    "-oNumberOfPasswordPrompts=0",
    "-oClearAllForwardings=yes",
    "-oPermitLocalCommand=no",
    "-oControlMaster=no",
    "-oControlPath=none",
    "-oUpdateHostKeys=no",
    "-oConnectTimeout=8",
    "-oServerAliveInterval=5",
    "-oServerAliveCountMax=2",
    ...options,
    "--",
    address,
  ];
}

const shellWord = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

export function locationCommand(
  host: LocationHost,
  endpoint: LocationEndpoint,
  argv: readonly string[],
  op: LocationOperation,
  signal: AbortSignal,
) {
  const { kind, address } = endpoint;
  if (kind === "wsl" && !allowedDistro(address)) throw new LocationProcessError("invalid_address");
  const args =
    kind === "ssh"
      ? // OpenSSH joins the remote words itself. Quote each word for the remote POSIX shell.
        [...sshArgs(address, ["-oStrictHostKeyChecking=yes"]), argv.map(shellWord).join(" ")]
      : ["--distribution", address, "--cd", "/", "--exec", ...argv];
  return openLocationProcess(host, kind, args, op, signal);
}

export function locationFailure(endpoint: LocationEndpoint, stderr: string) {
  if (endpoint.kind === "ssh") {
    if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Offending .* key/i.test(stderr))
      return new LocationProcessError("host_changed");
    if (/No [^\n]+ host key is known|Host key verification failed/i.test(stderr)) {
      const key = stderr.split("\n").findLast((line) => line.includes("Server host key:"));
      const hash = key?.match(fingerprint)?.[0];
      return new LocationProcessError(hash ? "unknown_host" : "host_changed", hash);
    }
    if (/permission denied \(|authentication failed|Too many authentication failures/i.test(stderr))
      return new LocationProcessError("login_required");
  }
  return new LocationProcessError("offline");
}

export async function collectLocation(
  transport: Awaited<ReturnType<typeof openLocationProcess>>,
  signal: AbortSignal,
  contents?: Readable,
) {
  let output = Buffer.alloc(0);
  let overflow = false;
  transport.stdout.on("data", (chunk: Buffer) => {
    if (output.length + chunk.length > maxOutput) {
      overflow = true;
      transport.close();
    } else output = Buffer.concat([output, chunk]);
  });
  const upload = contents
    ? pipeline(contents, transport.stdin, { signal }).then(
        () => true,
        () => false,
      )
    : Promise.resolve(true);
  const [result, sent] = await Promise.all([transport.done, upload]);
  signal.throwIfAborted();
  if (overflow) throw new LocationProcessError("install_failed");
  // The guest can reject before reading stdin. Prefer its actual exit code in this case.
  return { ...result, code: sent || result.code !== 0 ? result.code : null, output };
}

function decodeWsl(output: Buffer) {
  return output.toString(output.includes(0) ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
}

export async function discoverWslLocations(host: LocationHost, signal: AbortSignal) {
  if (!program(host, "wsl")) return [];
  try {
    const result = await collectLocation(
      await openLocationProcess(host, "wsl", ["--list", "--quiet"], "discover", signal),
      signal,
    );
    if (result.code !== 0) return [];
    return [
      ...new Set(
        decodeWsl(result.output)
          .split(/\r?\n/)
          .map((name) => name.trim())
          .filter(allowedDistro),
      ),
    ].slice(0, 64);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof LocationProcessError) return [];
    throw error;
  }
}

/** The only SSH file Pi Bot reads for discovery. OpenSSH handles the rest itself. */
export async function discoverSshLocations(host: LocationHost) {
  const path = join(host.userHome, ".ssh", "config");
  const info = await lstat(path).catch(() => undefined);
  if (!info?.isFile() || info.size > 128 * 1024) return [];
  const config = await (async () => {
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const actual = await file.stat();
      if (!actual.isFile() || actual.dev !== info.dev || actual.ino !== info.ino) return "";
      const buffer = Buffer.alloc(128 * 1024 + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      return bytesRead < buffer.length ? buffer.toString("utf8", 0, bytesRead) : "";
    } finally {
      await file.close();
    }
  })().catch(() => "");

  const aliases = new Map<
    string,
    { address: string; host?: string; user?: string; port?: number }
  >();
  let active: string[] = [];
  for (const line of config.split(/\r?\n/)) {
    const pair = /^\s*(Host|Match|HostName|User|Port)[\s=]+([^#]+)/i.exec(line);
    if (!pair?.[1] || !pair[2]) continue;
    const field = pair[1].toLowerCase();
    const value = pair[2].trim();
    if (field === "match") active = [];
    else if (field === "host") {
      active = value
        .split(/\s+/)
        .map((name) => name.replace(/^"|"$/g, ""))
        .filter((name) => sshTarget.test(name) && !name.includes("@"));
      for (const address of active)
        if (aliases.size < 100 && !aliases.has(address)) aliases.set(address, { address });
    } else {
      const valueWithoutQuotes = value.replace(/^"|"$/g, "");
      for (const address of active) {
        const item = aliases.get(address);
        if (!item) continue;
        if (field === "hostname" && !item.host && sshTarget.test(valueWithoutQuotes))
          item.host = valueWithoutQuotes;
        if (field === "user" && !item.user && /^[\w.-]{1,64}$/.test(valueWithoutQuotes))
          item.user = valueWithoutQuotes;
        const port = Number(value);
        if (field === "port" && !item.port && Number.isInteger(port) && port > 0 && port < 65536)
          item.port = port;
      }
    }
  }
  return [...aliases.values()];
}

export async function trustLocationHost(
  host: LocationHost,
  address: string,
  expected: string,
  signal: AbortSignal,
) {
  if (!/^SHA256:[a-zA-Z0-9+/]{43}$/.test(expected)) throw new LocationProcessError("host_changed");
  const endpoint = { kind: "ssh", address } as const;
  const checked = await collectLocation(
    await locationCommand(host, endpoint, ["true"], "trust", signal),
    signal,
  );
  if (checked.code === 0) return;
  const failure = locationFailure(endpoint, checked.stderr);
  if (failure.reason !== "unknown_host" || failure.fingerprint !== expected)
    throw failure.reason === "unknown_host" ? new LocationProcessError("host_changed") : failure;
  const temp = await mkdtemp(join(host.tempDir, "ssh-trust-"));
  try {
    const capture = join(temp, "known_hosts");
    await collectLocation(
      await openLocationProcess(
        host,
        "ssh",
        [
          ...sshArgs(address, [
            "-oStrictHostKeyChecking=accept-new",
            "-oGlobalKnownHostsFile=none",
            "-oHashKnownHosts=yes",
            "-oPreferredAuthentications=none",
            "-oPubkeyAuthentication=no",
            "-oGSSAPIAuthentication=no",
            "-oHostbasedAuthentication=no",
            // OpenSSH's option parser treats whitespace inside one option as separate words.
            `-oUserKnownHostsFile="${capture.replaceAll("\\", "/")}"`,
          ]),
          "false",
        ],
        "trust",
        signal,
      ),
      signal,
    );
    signal.throwIfAborted();
    const saved = await readFile(capture, "utf8").catch(() => "");
    const row = saved.trim();
    const key =
      /^\|1\|[a-z\d+/=]+\|[a-z\d+/=]+ (?:ssh-[\w-]+|ecdsa-[\w-]+|sk-[\w@.-]+) ([a-z\d+/=]+)$/i.exec(
        row,
      )?.[1];
    const actual =
      key &&
      "SHA256:" +
        createHash("sha256").update(Buffer.from(key, "base64")).digest("base64").replace(/=+$/, "");
    if (actual !== expected) throw new LocationProcessError("host_changed");
    const directory = join(host.userHome, ".ssh");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(directory)).isDirectory()) throw new LocationProcessError("host_changed");
    const path = join(directory, "known_hosts");
    const previous = await lstat(path).catch(() => undefined);
    if (previous && !previous.isFile()) throw new LocationProcessError("host_changed");
    const file = await open(
      path,
      constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      signal.throwIfAborted();
      if (!(await file.stat()).isFile()) throw new LocationProcessError("host_changed");
      await file.writeFile(`\n${row}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
  } finally {
    await rm(temp, { force: true, recursive: true });
  }
}

/** WSL can see desktop-mounted drives; keep the desktop's private files out of guest jobs. */
export async function workLocationWslProtection(
  host: LocationHost,
  dataDir: string,
  signal: AbortSignal,
) {
  const { sensitiveReadBoundary } = await import("../sandbox/sensitive-paths.ts");
  const { windowsSystemTrees } = await import("../core/windows-environment.ts");
  const boundary = await sensitiveReadBoundary("win32", [host.userHome], host.env);
  signal.throwIfAborted();
  const paths = [dataDir, ...windowsSystemTrees(host.env), ...boundary.denyRead];
  return [
    ...new Set(
      paths.flatMap((path) => {
        try {
          const mapped = wslPath(path);
          return /^\/mnt\/[a-z]\/.+/.test(mapped) ? [mapped] : [];
        } catch {
          // A UNC, device, or drive-relative path has no implicit mount inside WSL.
          return [];
        }
      }),
    ),
  ];
}

/** Drive mappings are navigation only. The guest execution target still verifies every root. */
export async function workLocationWslPath(host: LocationHost, path: string, signal: AbortSignal) {
  const root = installedWindowsRoot(host.env);
  if (host.platform !== "win32" || !root) throw new LocationProcessError("wsl_missing");
  const native = /^[a-z]:[\\/]/i.test(path)
    ? path
    : /^\/mnt\/[a-z](?:\/|$)/.test(path)
      ? `${path[5]?.toUpperCase()}:\\${path.slice(7).replaceAll("/", "\\")}`
      : "";
  const guest = wslPath(native);
  const drives = await localWslDrives(
    wslHost(root, async (file, args, childSignal) => {
      // The established drive-discovery script runs through execution. Count that query
      // here even though it is a system PowerShell probe and not a guest command.
      host.audit({ kind: "wsl", operation: "drives", outcome: "started" });
      const { runWslProcess } = await import("../wsl/process.ts");
      try {
        const result = await runWslProcess(file, args, childSignal);
        host.audit({
          kind: "wsl",
          operation: "drives",
          outcome: result.code === 0 ? "completed" : "failed",
        });
        return result;
      } catch (error) {
        host.audit({
          kind: "wsl",
          operation: "drives",
          outcome: childSignal.aborted ? "cancelled" : "failed",
        });
        throw error;
      }
    }),
    signal,
  );
  const drive = native[0]?.toUpperCase() ?? "";
  if (!drives.has(drive)) throw new LocationProcessError("unsupported");
  return { guest: posix.normalize(guest), native: drive + win32.normalize(native).slice(1) };
}
