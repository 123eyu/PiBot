// Decide whether a leftover headless claim belongs to a brain that is gone.

import { lstat, readFile, unlink } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { sameFile } from "@pibot/execution/file-identity";

const CLAIM_LIMIT = 4096;

function processGone(pid: number) {
  // Inside a container the brain is usually PID 1 on every start, so a claim naming our own PID
  // was written by an earlier run of this same container, not by a live peer.
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // EPERM means a process with that PID exists under another user: never treat it as gone.
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** A live brain always answers on its control socket; refused or missing means nobody listens. */
async function socketSilent(path: string, signal: AbortSignal) {
  try {
    await lstat(path);
  } catch (error) {
    // No socket file at all: nothing can be listening.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
  return new Promise<boolean>((resolve) => {
    const socket = createConnection(path);
    const done = (silent: boolean) => {
      signal.removeEventListener("abort", onAbort);
      socket.destroy();
      resolve(silent);
    };
    // A socket that accepts but stays quiet past the deadline still counts as alive.
    const onAbort = () => done(false);
    signal.addEventListener("abort", onAbort, { once: true });
    socket.once("connect", () => done(false));
    socket.once("error", (error: NodeJS.ErrnoException) =>
      done(error.code === "ECONNREFUSED" || error.code === "ENOENT"),
    );
  });
}

/**
 * A crash or SIGKILL leaves `headless-owner.lock` behind, and a service manager restarting the
 * brain would otherwise refuse forever with `data_dir_busy`. The claim is removed only when both
 * the PID it names is gone and nobody answers on the data directory's control socket; any doubt
 * (unreadable claim, live PID, answering socket, the file changing underneath) keeps it.
 */
export async function removeStaleClaim(root: string, path: string) {
  try {
    const before = await lstat(path, { bigint: true });
    if (!before.isFile() || before.size > CLAIM_LIMIT) return false;
    const claim = JSON.parse(await readFile(path, "utf8")) as { pid?: unknown };
    if (typeof claim.pid !== "number" || !Number.isSafeInteger(claim.pid) || claim.pid <= 0)
      return false;
    if (!processGone(claim.pid)) return false;
    if (!(await socketSilent(join(root, "brain.sock"), AbortSignal.timeout(1500)))) return false;
    const current = await lstat(path, { bigint: true });
    if (!sameFile(current, before)) return false;
    await unlink(path);
    return true;
  } catch {
    // Unreadable or vanished claims are left for the normal exclusive open to judge.
    return false;
  }
}
