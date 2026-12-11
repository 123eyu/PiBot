import { posix } from "node:path";
import type { RunCommandOptions } from "../core/types.ts";
import { windowsPathName, windowsWithin } from "../core/windows-paths.ts";

type Roots = NonNullable<RunCommandOptions["rootIdentities"]>;
interface PathRules {
  within(root: string, target: string): boolean;
  same(left: string, right: string): boolean;
}

/** Linux protects a managed worktree by making only its checkout writable on a read-only
 * filesystem view and binding explicit denies read-only. Native Windows has no such backend. */
export function supportsReadonlyWorkspaceCommands(platform: NodeJS.Platform) {
  return platform === "darwin" || platform === "linux";
}

const posixRules: PathRules = {
  within(root, target) {
    const relative = posix.relative(root, target);
    return (
      relative === "" ||
      (!posix.isAbsolute(relative) && relative !== ".." && !relative.startsWith("../"))
    );
  },
  same: (left, right) => left === right,
};

// Canonical Windows identities can differ in drive-letter case, separators or a local
// admin-share alias; every alias of one folder must compare as that folder.
const windowsRules: PathRules = {
  within: (root, target) => windowsWithin(windowsPathName(root), windowsPathName(target)),
  same(left, right) {
    const a = windowsPathName(left);
    const b = windowsPathName(right);
    return a.kind !== "device" && a.kind === b.kind && a.key === b.key;
  },
};

/**
 * The verified nested managed-worktree layout: the primary root is a checkout nested inside
 * exactly one readonly source (the repository it was created from, which is not an explicit
 * deny because that would also deny the nested checkout); every other readonly reference is an
 * explicit deny, and no write root reaches into the source or a deny outside the checkout.
 */
function nestedWorktreeLayout(
  rules: PathRules,
  identities: Roots,
  denied: readonly string[],
  writes: readonly string[],
) {
  const isDenied = (path: string) => denied.some((root) => rules.same(root, path));
  const primary = identities.find((root) => root.role === "primary")?.canonicalPath;
  if (!primary) return false;
  const references = identities.filter((root) => root.role === "readonly");
  const sources = references.filter(
    (root) =>
      !isDenied(root.canonicalPath) &&
      !rules.same(root.canonicalPath, primary) &&
      rules.within(root.canonicalPath, primary),
  );
  const source = sources[0]?.canonicalPath;
  if (sources.length !== 1 || !source) return false;
  return (
    references.every(
      (root) => rules.same(root.canonicalPath, source) || isDenied(root.canonicalPath),
    ) &&
    writes.every(
      (root) =>
        (!rules.within(source, root) && !rules.within(root, source)) || rules.within(primary, root),
    ) &&
    writes.every((root) =>
      denied.every((reference) => !rules.within(reference, root) && !rules.within(root, reference)),
    )
  );
}

/**
 * Keep Linux admission scoped to the verified nested managed-worktree layout. Other readonly
 * workplace combinations retain their previous command gate.
 */
export function readonlyWorkspaceCommands(
  platform: NodeJS.Platform,
  identities: Roots = [],
  denied: readonly string[] = [],
  writes: readonly string[] = [],
) {
  if (platform === "darwin") return true;
  if (platform !== "linux") return false;
  return nestedWorktreeLayout(posixRules, identities, denied, writes);
}

/**
 * Native Windows has no command sandbox, so nothing there can keep a readonly reference
 * read-only. Group plan steps still work in parallel in their own managed worktrees (maintainers
 * accepted that risk): a command in exactly that layout is admitted on the ordinary unisolated
 * path, which still needs the person's per-command approval (or their explicit unisolated YOLO
 * consent). The readonly references and denies travel with it as policy information only; they
 * are not enforced. Any other readonly combination on Windows keeps its refusal.
 */
export function unisolatedWorktreeCommands(
  platform: NodeJS.Platform,
  identities: Roots = [],
  denied: readonly string[] = [],
  writes: readonly string[] = [],
  cwd?: string,
) {
  if (platform !== "win32" || !nestedWorktreeLayout(windowsRules, identities, denied, writes))
    return false;
  // Nothing stops an unisolated command from writing where it starts: it starts in the checkout.
  const primary = identities.find((root) => root.role === "primary")?.canonicalPath;
  return cwd === undefined || (!!primary && windowsRules.within(primary, cwd));
}
