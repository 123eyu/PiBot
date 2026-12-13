import { lstat, opendir, realpath } from "node:fs/promises";
import { win32 } from "node:path";
import type { SandboxRuntimeConfig } from "@anthropic-ai/sandbox-runtime";
import { ExecError, type RunCommandOptions } from "../core/types.ts";
import { windowsPathName, windowsWithin } from "../core/windows-paths.ts";
import { verifyCommandAliases } from "../sandbox/workspace.ts";
import { wslAppDataPathAllowed, wslPath } from "./paths.ts";

const within = (parent: string, child: string) =>
  windowsWithin(windowsPathName(parent, []), windowsPathName(child, []));

const staticGuestBinds = [
  "--ro-bind",
  "/usr",
  "/usr",
  "--ro-bind",
  "/bin",
  "/bin",
  "--ro-bind",
  "/lib",
  "/lib",
  "--ro-bind-try",
  "/lib64",
  "/lib64",
  "--dev",
  "/dev",
  "--proc",
  "/proc",
  "--tmpfs",
  "/tmp",
  "--dir",
  "/tmp/pibot-home",
];

/** Shared by the readiness probe and actual launch so the host interop boundary stays aligned. */
export const wslBubblewrap = [
  "/usr/bin/bwrap",
  "--unshare-all",
  "--unshare-user",
  "--disable-userns",
  "--die-with-parent",
  "--new-session",
  "--cap-drop",
  "ALL",
  "--clearenv",
  "--setenv",
  "PATH",
  "/usr/bin:/bin",
  ...staticGuestBinds,
];

type FsManifest = Pick<
  NonNullable<SandboxRuntimeConfig["filesystem"]>,
  "allowRead" | "allowWrite" | "denyRead" | "denyWrite"
>;
type WslManifest = FsManifest & { hiddenDirectories: ReadonlySet<string> };
type Mount = { path: string; access: "write" | "read" | "hide" };

function literalMounts(manifest: FsManifest): Mount[] {
  const byPath = new Map<string, Mount>();
  const append = (items: FsManifest["allowRead"], access: Mount["access"]) => {
    for (const item of items ?? []) {
      if (typeof item === "string" || !item.literal) throw new ExecError("isolation_unavailable");
      const path = wslPath(item.path);
      const key = path.toLowerCase();
      byPath.set(key, { path, access });
    }
  };
  append(manifest.allowWrite, "write");
  append(manifest.allowRead, "read");
  append(manifest.denyWrite, "read");
  append(manifest.denyRead, "hide");
  return [...byPath.values()].sort((a, b) => a.path.length - b.path.length);
}

async function rootIdentity(path: string) {
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    windowsPathName(path, []).key !== windowsPathName(await realpath(path), []).key
  )
    throw new ExecError("outside_workplace", "workspace_identity_changed");
}

/** The same literal read/write/deny manifest used by Linux, with a synthetic root filesystem. */
export async function wslCommandManifest(
  input: Pick<RunCommandOptions, "rootIdentities" | "denyWriteRoots" | "writeRoots">,
  cwd: string,
  policy: { dataDir: string; botHome: string; privateRoots: string[]; privateReads: string[] },
  signal: AbortSignal,
): Promise<WslManifest> {
  const declared = input.rootIdentities ?? [];
  const write = input.writeRoots;
  const read = declared
    .filter((root) => root.role === "readonly")
    .map((root) => root.canonicalPath);
  const mounted = [...new Set([...write, ...read])];
  if (!mounted.some((root) => within(root, cwd))) throw new ExecError("outside_workplace");
  if (
    mounted.some(
      (root) =>
        !wslAppDataPathAllowed(policy.dataDir, root, policy.botHome) ||
        policy.privateRoots.some((path) => within(root, path) || within(path, root)) ||
        policy.privateReads.some((path) => within(path, root)),
    )
  )
    throw new ExecError("outside_workplace");
  await Promise.all(mounted.map(rootIdentity));
  const denied = [...new Set(input.denyWriteRoots ?? [])].filter((path) =>
    mounted.some((root) => within(root, path)),
  );
  if (write.some((root) => denied.some((path) => within(path, root))))
    throw new ExecError("isolation_unavailable");
  const git = await gitMetadata(mounted, signal);
  const hiddenDirectories = new Set<string>();
  const hidden = new Set<string>();
  for (const path of policy.privateReads) {
    if (!mounted.some((root) => within(root, path))) continue;
    signal.throwIfAborted();
    const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      return undefined;
    });
    if (!info) continue;
    if (info.isSymbolicLink()) throw new ExecError("isolation_unavailable");
    if (info.isDirectory()) hiddenDirectories.add(wslPath(path).toLowerCase());
    hidden.add(path);
  }
  const aliases = await verifyCommandAliases(
    mounted,
    [...denied, ...git, ...hidden],
    signal,
    undefined,
    true,
  );
  if (aliases.length > 256) throw new ExecError("isolation_scan_limit");
  const literal = (path: string) => ({ path, literal: true as const });
  return {
    allowRead: read.map(literal),
    allowWrite: write.map(literal),
    denyRead: [...hidden, ...aliases].map(literal),
    hiddenDirectories,
    denyWrite: [...denied, ...git].map(literal),
  };
}

async function gitMetadata(roots: string[], signal: AbortSignal) {
  const queue = [...roots];
  const protectedPaths = new Set<string>();
  const seen = new Set<string>();
  let entries = 0;
  for (const root of queue) {
    signal.throwIfAborted();
    if (seen.has(root)) continue;
    seen.add(root);
    const dir = await opendir(root);
    for await (const entry of dir) {
      signal.throwIfAborted();
      if (++entries > 100_000 || protectedPaths.size > 256)
        throw new ExecError("isolation_scan_limit");
      const path = win32.join(root, entry.name);
      if (entry.isSymbolicLink()) throw new ExecError("isolation_unavailable");
      if (entry.name.toLowerCase() === ".git") protectedPaths.add(path);
      else if (entry.isDirectory()) queue.push(path);
    }
  }
  return [...protectedPaths];
}

export function wslBubblewrapArgs(manifest: WslManifest, cwd: string) {
  // The host proxy enforces private-address and DNS rules even when every public domain is
  // allowed. Until it has an isolated guest transport, keep all direct WSL egress closed.
  const args = [...wslBubblewrap];
  for (const { path, access } of literalMounts(manifest)) {
    if (access === "hide" && manifest.hiddenDirectories.has(path.toLowerCase()))
      args.push("--tmpfs", path);
    else if (access === "hide") args.push("--ro-bind", "/dev/null", path);
    else args.push(access === "write" ? "--bind" : "--ro-bind", path, path);
  }
  args.push(
    "--setenv",
    "HOME",
    "/tmp/pibot-home",
    "--setenv",
    "TMPDIR",
    "/tmp",
    "--chdir",
    wslPath(cwd),
  );
  return args;
}
