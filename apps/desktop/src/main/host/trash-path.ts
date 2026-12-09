import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, parse } from "node:path";
import { matchesPathSpelling, samePathSpelling, within } from "@pibot/execution";
import { type HostParams, type HostResults, RpcError, RpcErrorCodes } from "@pibot/protocol";
import { selectedFolder } from "./host-paths.ts";

function validPath(path: string) {
  if (!isAbsolute(path) || /[\0\r\n]/.test(path))
    throw new RpcError(RpcErrorCodes.invalidParams, "invalid_path");
}

function unavailablePath(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(String(error.code))
  );
}

async function availableRoot(root: string): Promise<string | null> {
  try {
    return await selectedFolder(root);
  } catch (error) {
    // An offline or removed root grants no access, without invalidating other roots.
    if (
      unavailablePath(error) ||
      (error instanceof RpcError &&
        error.code === RpcErrorCodes.invalidParams &&
        ["path_unavailable", "invalid_folder"].includes(error.message))
    )
      return null;
    throw error;
  }
}

/**
 * Re-verifies an approved target on the desktop host (exists, not a symlink, canonical spelling,
 * strictly inside an approved root, never filesystem root or home) and moves it to the OS Trash.
 * Never falls back to permanent unlink when OS Trash is unavailable.
 */
export async function trashHostPath(
  input: HostParams["host.trashPath"],
  signal: AbortSignal,
  home: string,
  moveToTrash: (path: string) => Promise<void>,
  fallback?: (path: string) => Promise<void>,
): Promise<HostResults["host.trashPath"]> {
  signal.throwIfAborted();
  validPath(input.path);
  for (const root of input.allowedRoots) validPath(root);

  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(input.path, { bigint: true });
  } catch (error) {
    signal.throwIfAborted();
    if (unavailablePath(error)) throw new RpcError(RpcErrorCodes.invalidParams, "path_unavailable");
    throw error;
  }
  if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory()))
    throw new RpcError(RpcErrorCodes.invalidParams, "path_not_allowed");

  let canonical: string;
  try {
    canonical = await realpath(input.path);
  } catch (error) {
    signal.throwIfAborted();
    if (unavailablePath(error)) throw new RpcError(RpcErrorCodes.invalidParams, "path_unavailable");
    throw error;
  }
  if (!(await matchesPathSpelling(input.path, canonical)))
    throw new RpcError(RpcErrorCodes.invalidParams, "path_not_allowed");

  // Defense-in-depth: never trash a filesystem/drive root or the user's home directory.
  if (parse(canonical).root === canonical || dirname(canonical) === canonical)
    throw new RpcError(RpcErrorCodes.invalidParams, "path_not_allowed");
  const canonicalHome = await realpath(home).catch(() => home);
  if (within(canonical, home) || within(canonical, canonicalHome))
    throw new RpcError(RpcErrorCodes.invalidParams, "path_not_allowed");

  const roots = await Promise.all(input.allowedRoots.map(availableRoot));
  signal.throwIfAborted();
  const strictlyInside = roots.some(
    (root) => root !== null && within(root, canonical) && !samePathSpelling(root, canonical),
  );
  const containsAnyRoot = roots.some((root) => root !== null && within(canonical, root));
  if (!strictlyInside || containsAnyRoot)
    throw new RpcError(RpcErrorCodes.invalidParams, "path_not_allowed");

  try {
    await moveToTrash(canonical).catch(async (error: unknown) => {
      if (!fallback) throw error;
      signal.throwIfAborted();
      // Re-verify the exact file/directory identity before attempting the Linux freedesktop fallback.
      let current: Awaited<ReturnType<typeof lstat>>;
      try {
        current = await lstat(canonical, { bigint: true });
      } catch {
        throw new RpcError(RpcErrorCodes.invalidParams, "path_unavailable");
      }
      if (current.isSymbolicLink() || current.dev !== info.dev || current.ino !== info.ino)
        throw new RpcError(RpcErrorCodes.invalidParams, "path_not_allowed");
      await fallback(canonical);
    });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof RpcError) throw error;
    // The OS can refuse Trash on a volume or in a headless session; there is no unlink fallback.
    throw new RpcError(RpcErrorCodes.unsupported, "trash_unavailable");
  }
  return { trashed: true as const };
}
