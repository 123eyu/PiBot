import { posix } from "node:path";
import type { RunCommandOptions } from "../core/types.ts";

type Roots = NonNullable<RunCommandOptions["rootIdentities"]>;

/** Linux protects a managed worktree by making only its checkout writable on a read-only
 * filesystem view and binding explicit denies read-only. Native Windows has no such backend. */
export function supportsReadonlyWorkspaceCommands(platform: NodeJS.Platform) {
  return platform === "darwin" || platform === "linux";
}

function within(root: string, target: string) {
  const relative = posix.relative(root, target);
  return (
    relative === "" ||
    (!posix.isAbsolute(relative) && relative !== ".." && !relative.startsWith("../"))
  );
}

/**
 * Keep Linux admission scoped to the verified nested managed-worktree layout. Other readonly
 * workplace combinations retain their previous command gate. The containing repository is not
 * an explicit deny (which would also deny the nested checkout); every other readonly reference is.
 */
export function readonlyWorkspaceCommands(
  platform: NodeJS.Platform,
  identities: Roots = [],
  denied: readonly string[] = [],
  writes: readonly string[] = [],
) {
  if (platform === "darwin") return true;
  if (platform !== "linux") return false;
  const primary = identities.find((root) => root.role === "primary")?.canonicalPath;
  if (!primary) return false;
  const references = identities.filter((root) => root.role === "readonly");
  const sources = references.filter(
    (root) =>
      !denied.includes(root.canonicalPath) &&
      root.canonicalPath !== primary &&
      within(root.canonicalPath, primary),
  );
  const source = sources[0]?.canonicalPath;
  if (sources.length !== 1 || !source) return false;
  return (
    references.every(
      (root) => root.canonicalPath === source || denied.includes(root.canonicalPath),
    ) &&
    writes.every(
      (root) => (!within(source, root) && !within(root, source)) || within(primary, root),
    ) &&
    writes.every((root) =>
      denied.every((reference) => !within(reference, root) && !within(root, reference)),
    )
  );
}
