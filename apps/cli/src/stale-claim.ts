// Decide whether a leftover headless claim belongs to a brain that is gone.

import { constants } from "node:fs";
import { lstat, open, unlink } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { sameFile } from "@pibot/execution/file-identity";
import { z } from "zod";

const CLAIM_LIMIT = 4096;
const Claim = z.strictObject({
  pid: z.number().int().positive().max(0x7fffffff),
  version: z.literal(1),
  container: z.literal(true).optional(),
});

function processGone(pid: number) {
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
    if (!(await lstat(path)).isSocket()) return false;
  } catch (error) {
    // No socket file at all: nothing can be listening.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
  if (signal.aborted) return false;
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
 * the owner is gone and nobody answers on the data directory's control socket. Docker claims have
 * a separate lifetime flock, because the old PID can refer to an unrelated new process.
 */
export async function removeStaleClaim(root: string, path: string, volumeLocked: boolean) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const { before, claim } = await (async () => {
      try {
        const before = await file.stat({ bigint: true });
        if (!before.isFile() || before.size > CLAIM_LIMIT) return { before };
        const buffer = Buffer.alloc(CLAIM_LIMIT + 1);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        const claim = Claim.parse(JSON.parse(buffer.subarray(0, bytesRead).toString("utf8")));
        return { before, claim };
      } finally {
        await file.close();
      }
    })();
    if (!claim) return false;
    // A legacy Docker claim may name this PID again. Otherwise an unmarked live PID remains
    // ambiguous, since old native and container installations wrote the same record format.
    const ownerGone = claim.container
      ? volumeLocked
      : processGone(claim.pid) || (volumeLocked && claim.pid === process.pid);
    if (!ownerGone) return false;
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
