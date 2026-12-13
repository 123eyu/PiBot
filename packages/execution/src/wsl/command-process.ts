import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Writable } from "node:stream";
import { CommandOutput } from "../command/output.ts";
import { ExecError, type ExecRedactor } from "../core/types.ts";
import type { WslHost, WslRegistration } from "./host.ts";

// The Windows client and the guest do not share a process table. The private stdin pipe stops
// the guest supervisor; terminating its bubblewrap child tears down the whole PID namespace.
// The in-guest deadline also bounds the tree if the Windows client disappears.
const supervise = `
set +e
PATH=/usr/bin:/bin
export PATH
seconds=$1
proof=$2
launcher=$3
shift 3
state=$(mktemp -d /tmp/pibot-wsl-XXXXXX) || exit 1
info=$state/info
trap 'rm -f "$info"; rmdir "$state"' EXIT
exec 3<&0
/usr/bin/timeout -k 2 "$seconds" "$launcher" --info-fd 4 "$@" 4>"$info" </dev/null &
worker=$!
pid_for_namespace() {
  awk '/"child-pid":/ { sub(/^.*:/, ""); gsub(/[^0-9]/, ""); print; exit }' "$info"
}
stop_namespace() {
  attempts=0
  while kill -0 "$worker" 2>/dev/null && test "$attempts" -lt 100; do
    namespace=$(pid_for_namespace)
    if test -n "$namespace" && test "$namespace" -gt 1; then
      kill -KILL "$namespace" 2>/dev/null
      return
    fi
    attempts=$((attempts + 1))
    sleep 0.05
  done
  kill -KILL "$worker" 2>/dev/null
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
namespace=$(pid_for_namespace)
if test -n "$namespace" && test "$namespace" -gt 1; then
  attempts=0
  while test -e "/proc/$namespace/stat" &&
        test "$(awk '{ print $3 }' "/proc/$namespace/stat" 2>/dev/null)" != Z; do
    test "$attempts" -lt 40 || exit 1
    kill -KILL "$namespace" 2>/dev/null
    attempts=$((attempts + 1))
    sleep 0.05
  done
fi
printf '\\n%s\\n' "$proof" >&2
exit "$status"
`;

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
  onOutput?: (text: string) => void;
  onExit?: (code: number | null) => void;
}) {
  const { host, registration, signal, redactor, log } = input;
  signal.throwIfAborted();
  const started = randomUUID(),
    drained = randomUUID();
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
      ...input.args,
      "--",
      "/bin/sh",
      "-c",
      'printf "%s" "$1" >&2; exec /bin/sh -c "$2"',
      "pibot-wsl-command",
      started,
      input.command,
    ],
    {
      shell: false,
      cwd: input.cwd,
      windowsHide: true,
      env: { ...process.env, WSLENV: "", WSL_UTF8: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let forced = false;
  let force: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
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
  let entered = false,
    exited = false;
  const extractProof = (text: string, done = false) => {
    proof += text;
    if (proof.includes(started)) {
      entered = true;
      proof = proof.replace(started, "");
    }
    if (proof.includes(drained)) {
      exited = true;
      proof = proof.replace(drained, "");
    }
    const end = done ? proof.length : Math.max(0, proof.length - (drained.length - 1));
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
    if (forced || !exited) throw new ExecError("command_failed", "cleanup_failed");
    if (!entered && !signal.aborted) throw new ExecError("isolation_unavailable");
    return { exitCode, truncatedOutput, isolationBackend: entered ? ("wsl" as const) : undefined };
  } finally {
    clearTimeout(force);
    signal.removeEventListener("abort", stop);
    log.off("drain", resume);
    child.stdin.destroy();
    output.dispose();
  }
}
