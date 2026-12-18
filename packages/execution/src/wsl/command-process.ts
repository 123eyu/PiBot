import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { connect as connectTcp } from "node:net";
import type { Writable } from "node:stream";
import { CommandOutput } from "../command/output.ts";
import { ProcessCleanupError } from "../command/process.ts";
import { ExecError, type ExecRedactor, IsolationStartError } from "../core/types.ts";
import { type WslHost, type WslRegistration, wslHostCode } from "./host.ts";

export interface WslCommandProxyBridge {
  mode: "direct" | "hvsocket";
  host: string;
  port: number;
  guestPort: number;
}

const MAX_HVSOCKET_BRIDGES = 24;
const CTL_PATH_RE = /^\/tmp\/pibot-wsl-[A-Za-z0-9]{6}\/ctl$/;
const BRIDGE_SOCK_RE = /^\/tmp\/pibot-wsl-[A-Za-z0-9]{6}\/b-\d+-\d+\.sock$/;

// The Windows client and the guest do not share a process table. The private stdin pipe stops
// the guest supervisor; terminating its bubblewrap child tears down the whole PID namespace.
// The in-guest deadline also bounds the tree if the Windows client disappears.
// When proxy_mode is "direct" or "hvsocket", an outside-bwrap socat listens on $state/proxy.sock
// (bind-mounted into bwrap at /run/pibot-proxy.sock) while bwrap stays under --unshare-net.
// Not under /tmp: bubblewrap mounts in order, and the empty /tmp that follows would cover it.
const supervise = `
set +e
PATH=/usr/bin:/bin
export PATH
seconds=$1
proof=$2
proxy_mode=$3
proxy_host=$4
proxy_port=$5
ctl_marker=$6
launcher=$7
shift 7
state=$(mktemp -d /tmp/pibot-wsl-XXXXXX) || exit 1
info=$state/info
proxy_pid=""
cleanup() {
  if test -n "$proxy_pid"; then kill "$proxy_pid" 2>/dev/null; wait "$proxy_pid" 2>/dev/null; fi
  rm -rf "$state"
}
trap cleanup EXIT
exec 3<&0
if test "$proxy_mode" = "direct"; then
  /usr/bin/socat UNIX-LISTEN:"$state/proxy.sock",mode=600,fork TCP:"$proxy_host":"$proxy_port" </dev/null >/dev/null 2>&1 &
  proxy_pid=$!
  i=0
  while test ! -S "$state/proxy.sock" && test "$i" -lt 100; do i=$((i + 1)); sleep 0.01; done
  test -S "$state/proxy.sock" || exit 1
  set -- --bind "$state/proxy.sock" /run/pibot-proxy.sock "$@"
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
  set -- --bind "$state/proxy.sock" /run/pibot-proxy.sock "$@"
fi
/usr/bin/timeout -k 2 "$seconds" "$launcher" --info-fd 4 "$@" 4>"$info" </dev/null &
worker=$!
namespace_metadata() {
  awk -v field="$1" 'BEGIN { q = sprintf("%c", 34) } index($0, q field q) { sub(/^.*:/, ""); gsub(/[^0-9]/, ""); print; exit }' "$info"
}
namespace_identity() {
  # 0 is the exact namespace init, 1 is gone/replaced, and 2 cannot be certified.
  test -n "$namespace" && test -n "$identity" && test "$namespace" -gt 1 || return 2
  if ! test -e "/proc/$namespace"; then return 1; fi
  current=$(readlink "/proc/$namespace/ns/pid" 2>/dev/null) || {
    if ! test -e "/proc/$namespace"; then return 1; fi
    return 2
  }
  test "$current" = "pid:[$identity]"
}
stop_namespace() {
  attempts=0
  while kill -0 "$worker" 2>/dev/null && test "$attempts" -lt 100; do
    namespace=$(namespace_metadata child-pid)
    identity=$(namespace_metadata pid-namespace)
    if namespace_identity; then
      kill -KILL "$namespace" 2>/dev/null
      return
    fi
    attempts=$((attempts + 1))
    sleep 0.05
  done
}
(IFS= read -r request; stop_namespace) <&3 3<&- &
watcher=$!
interrupted=0
trap 'interrupted=1; stop_namespace' HUP INT TERM
wait "$worker"
status=$?
while test "$interrupted" -eq 1; do
  interrupted=0
  wait "$worker"
  status=$?
done
kill "$watcher" 2>/dev/null
wait "$watcher" 2>/dev/null
namespace=$(namespace_metadata child-pid)
identity=$(namespace_metadata pid-namespace)
attempts=0
while :; do
  namespace_identity
  proof_status=$?
  if test "$proof_status" -eq 1; then break; fi
  if test "$proof_status" -eq 2; then exit 1; fi
  if test "$(awk '{ print $3 }' "/proc/$namespace/stat" 2>/dev/null)" = Z; then break; fi
  test "$attempts" -lt 40 || exit 1
  namespace_identity && kill -KILL "$namespace" 2>/dev/null
  attempts=$((attempts + 1))
  sleep 0.05
done
printf '\\n%s\\n' "$proof" >&2
exit "$status"
`;

const guestProxyEntry = `
printf "%s" "$1" >&2
/usr/bin/socat TCP-LISTEN:"$3",bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:/run/pibot-proxy.sock </dev/null >/dev/null 2>&1 &
guest_proxy=$!
trap 'kill "$guest_proxy" 2>/dev/null' EXIT
sleep 0.05
/bin/sh -c "$2"
rc=$?
kill "$guest_proxy" 2>/dev/null
wait "$guest_proxy" 2>/dev/null
exit "$rc"
`;

/** bubblewrap's own failures by their fixed beginning; the paths after them are never kept. */
const BWRAP_FAILURE =
  /bwrap: (?:Can't (?:find source path|bind mount|remount|mount|mkdir|create file|chdir|open)|Creating new namespace failed|No permissions to create|Unable to|setting up uid map|execvp)/;
const START_OUTPUT_LIMIT = 4_096;

export async function runWslCommand(input: {
  host: WslHost;
  registration: WslRegistration;
  args: string[];
  command: string;
  timeoutSec: number;
  signal: AbortSignal;
  cwd: string;
  log: Writable;
  redactor: ExecRedactor;
  proxy?: WslCommandProxyBridge;
  onOutput?: (text: string) => void;
  onExit?: (code: number | null) => void;
}) {
  const { host, registration, signal, redactor, log, proxy } = input;
  signal.throwIfAborted();
  const started = randomUUID(),
    drained = randomUUID(),
    ctlMarker = `pibot-wsl-ctl-${randomUUID()}:`;

  const innerCmd = proxy
    ? [
        "/bin/sh",
        "-c",
        guestProxyEntry,
        "pibot-wsl-command",
        started,
        input.command,
        String(proxy.guestPort),
      ]
    : [
        "/bin/sh",
        "-c",
        'printf "%s" "$1" >&2; exec /bin/sh -c "$2"',
        "pibot-wsl-command",
        started,
        input.command,
      ];

  const spawnedAt = Date.now();
  const child = spawn(
    host.program,
    [
      "--distribution",
      registration.name,
      "--cd",
      "/",
      "--exec",
      "/bin/sh",
      "-c",
      supervise,
      "pibot-wsl-run",
      String(Math.ceil(input.timeoutSec)),
      drained,
      proxy?.mode ?? "none",
      proxy?.host ?? "127.0.0.1",
      String(proxy?.port ?? 0),
      ctlMarker,
      ...input.args,
      "--",
      ...innerCmd,
    ],
    {
      shell: false,
      cwd: input.cwd,
      windowsHide: true,
      env: { ...process.env, WSLENV: "", WSL_UTF8: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );

  // Track any hvsocket control reader and per-connection bridge helpers so all exit on teardown.
  let ctlReader: ChildProcess | undefined;
  const bridgeChildren = new Set<ChildProcess>();
  const startHvsocketControl = (ctlPath: string) => {
    if (proxy?.mode !== "hvsocket" || ctlReader || !CTL_PATH_RE.test(ctlPath)) return;
    const reader = spawn(
      host.program,
      ["--distribution", registration.name, "--cd", "/", "--exec", "/bin/cat", ctlPath],
      {
        shell: false,
        windowsHide: true,
        env: { ...process.env, WSLENV: "", WSL_UTF8: "1" },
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
        if (bridgeChildren.size >= MAX_HVSOCKET_BRIDGES || signal.aborted) continue;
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
            env: { ...process.env, WSLENV: "", WSL_UTF8: "1" },
            stdio: ["pipe", "pipe", "ignore"],
          },
        );
        bridgeChildren.add(helper);
        const upstream = connectTcp(proxy.port, "127.0.0.1");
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

  let forced = false;
  let force: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    stopHvsocketBridges();
    if (force) return;
    child.stdin.end("stop\n");
    force = setTimeout(() => {
      forced = true;
      child.kill();
    }, 8_000);
  };
  // The guest can exit while cancellation is crossing the pipe.
  child.stdin.on("error", () => {
    /* A missing drain marker below handles an interrupted pipe. */
  });
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  const output = new CommandOutput(log, input.onOutput, stop);
  const stdout = output.channel(redactor);
  const stderr = output.channel(redactor, true);
  let proof = "";
  // Kept only until the command itself starts, to name why the isolation did not come up.
  let startOutput = "";
  let entered = false,
    exited = false;
  const maxMarker = Math.max(drained.length, ctlMarker.length + 64);
  const extractProof = (text: string, done = false) => {
    proof += text;
    if (!entered && startOutput.length < START_OUTPUT_LIMIT)
      startOutput += text.slice(0, START_OUTPUT_LIMIT - startOutput.length);
    if (proof.includes(started)) {
      entered = true;
      startOutput = "";
      proof = proof.replace(started, "");
    }
    const ctlIndex = proof.indexOf(ctlMarker);
    if (ctlIndex !== -1) {
      const lineEnd = proof.indexOf("\n", ctlIndex);
      if (lineEnd !== -1) {
        const ctlPath = proof.slice(ctlIndex + ctlMarker.length, lineEnd).trim();
        proof = proof.slice(0, ctlIndex) + proof.slice(lineEnd + 1);
        startHvsocketControl(ctlPath);
      }
    }
    if (proof.includes(drained)) {
      exited = true;
      proof = proof.replace(drained, "");
    }
    const end = done ? proof.length : Math.max(0, proof.length - maxMarker);
    const visible = proof.slice(0, end);
    proof = proof.slice(end);
    return stderr.push(visible);
  };
  const channels = [
    [child.stdout, stdout.push],
    [child.stderr, extractProof],
  ] as const;
  const resume = () => {
    for (const [stream] of channels) stream.resume();
  };
  log.on("drain", resume);
  for (const [stream, target] of channels) {
    stream.setEncoding("utf8").on("data", (text: string) => {
      if (!target(text)) stream.pause();
    });
  }
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", () => reject(new ExecError("command_failed")));
      child.once("close", resolve);
    });
    const exitCode = signal.aborted ? null : code;
    input.onExit?.(exitCode);
    extractProof("", true);
    stdout.finish();
    stderr.finish();
    const truncatedOutput = await output.finish();
    if (forced || !exited) {
      // Carry the host wsl.exe pid + spawn time so background drain retry can verify exit and
      // release the run's folder write lock instead of getting permanently stuck on Windows.
      const record = child.pid ? { group: child.pid, processes: [], spawnedAt } : undefined;
      throw new ProcessCleanupError(record, "unconfirmed");
    }
    if (!entered && !signal.aborted) {
      const hostCode =
        BWRAP_FAILURE.exec(startOutput)?.[0] ?? wslHostCode({ stdout: "", stderr: startOutput });
      throw new IsolationStartError("isolation_start_failed", {
        elapsedMs: Date.now() - spawnedAt,
        ...(code === null ? {} : { exitCode: code }),
        ...(hostCode ? { hostCode } : {}),
      });
    }
    return { exitCode, truncatedOutput, isolationBackend: entered ? ("wsl" as const) : undefined };
  } finally {
    stopHvsocketBridges();
    clearTimeout(force);
    signal.removeEventListener("abort", stop);
    log.off("drain", resume);
    child.stdin.destroy();
    output.dispose();
  }
}
