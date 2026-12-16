import { lstat, opendir, realpath } from "node:fs/promises";
import { win32 } from "node:path";
import type { SandboxRuntimeConfig } from "@anthropic-ai/sandbox-runtime";
import { type AliasFileSystem, ExecError, type RunCommandOptions } from "../core/types.ts";
import { windowsPathName, windowsWithin } from "../core/windows-paths.ts";
import { verifyCommandAliases } from "../sandbox/workspace.ts";
import { wslAppDataPathAllowed, wslPath } from "./paths.ts";
import { hardLinkMounts, privateLinkNames, wslGitMounts } from "./protected-mounts.ts";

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
  "--ro-bind-try",
  "/etc/ssl",
  "/etc/ssl",
  "--ro-bind-try",
  "/etc/ca-certificates",
  "/etc/ca-certificates",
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
type WslManifest = FsManifest & {
  hiddenDirectories: ReadonlySet<string>;
  /** Guest paths that do not exist yet and must stay empty. */
  emptyDirectories: readonly string[];
};
type Mount = { path: string; access: "write" | "read" | "hide" | "empty" };

function literalMounts(manifest: WslManifest): Mount[] {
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
  for (const path of manifest.emptyDirectories)
    byPath.set(path.toLowerCase(), { path, access: "empty" });
  return [...byPath.values()].sort((a, b) => a.path.length - b.path.length);
}

/** A work folder, or the single existing file an approval opened for writing. */
async function rootIdentity(path: string, fileAllowed: boolean) {
  const info = await lstat(path);
  if (
    !(info.isDirectory() || (fileAllowed && info.isFile())) ||
    info.isSymbolicLink() ||
    windowsPathName(path, []).key !== windowsPathName(await realpath(path), []).key
  )
    throw new ExecError("outside_workplace", "workspace_identity_changed");
  return info.isDirectory();
}

/** The same literal read/write/deny manifest used by Linux, with a synthetic root filesystem. */
export async function wslCommandManifest(
  input: Pick<RunCommandOptions, "rootIdentities" | "denyWriteRoots" | "writeRoots" | "readGrants">,
  cwd: string,
  policy: { dataDir: string; botHome: string; privateRoots: string[]; privateReads: string[] },
  signal: AbortSignal,
  /** Physical file access: Electron's own shows `.asar` files as folders with changing identities. */
  filesystem?: AliasFileSystem,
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
    throw new ExecError("outside_workplace", "workspace_protected");
  const declaredRoots = new Set(declared.map((root) => root.canonicalPath));
  const directories: string[] = [];
  for (const path of mounted)
    if (await rootIdentity(path, !declaredRoots.has(path))) directories.push(path);
  const denied = [...new Set(input.denyWriteRoots ?? [])].filter((path) =>
    mounted.some((root) => within(root, path)),
  );
  if (write.some((root) => denied.some((path) => within(path, root))))
    throw new ExecError("isolation_unavailable", "write_path_protected");
  // Nothing outside the work folders exists in the guest, so a path policy opened for this call has
  // to be mounted. One that overlaps a protected tree is left out and simply stays invisible.
  const grants: string[] = [];
  for (const path of input.readGrants ?? []) {
    signal.throwIfAborted();
    if (
      !wslAppDataPathAllowed(policy.dataDir, path, policy.botHome) ||
      [...policy.privateRoots, ...policy.privateReads].some(
        (entry) => within(path, entry) || within(entry, path),
      )
    )
      continue;
    const info = await lstat(path).catch(() => undefined);
    if (!info || info.isSymbolicLink() || !(info.isFile() || info.isDirectory())) continue;
    grants.push(path);
  }
  const git = await gitMetadata(directories, signal);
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
    if (info.isSymbolicLink()) throw new ExecError("isolation_unavailable", "workspace_link");
    if (info.isDirectory()) hiddenDirectories.add(wslPath(path).toLowerCase());
    hidden.add(path);
  }
  const aliases = await verifyCommandAliases(
    mounted,
    [...denied, ...git, ...hidden],
    signal,
    filesystem,
    true,
  );
  const secret = await privateLinkNames(aliases, policy.privateReads, signal, filesystem);
  const secrets = new Set(secret);
  const linked = hardLinkMounts(
    aliases.filter((path) => !secrets.has(path)),
    mounted,
  );
  // Only a repository the command may write in gets writable metadata.
  const closed = [...denied, ...read, ...hidden];
  const open = git.filter(
    (path) =>
      write.some((root) => within(root, path)) && !closed.some((root) => within(root, path)),
  );
  const repositories = await wslGitMounts(open, signal);
  const opened = new Set(open);
  const literal = (path: string) => ({ path, literal: true as const });
  return {
    allowRead: [...read, ...grants].map(literal),
    allowWrite: [...write, ...repositories.writable].map(literal),
    denyRead: [...hidden, ...secret].map(literal),
    hiddenDirectories,
    emptyDirectories: repositories.empty.map(wslPath),
    denyWrite: [
      ...denied,
      ...git.filter((path) => !opened.has(path)),
      ...repositories.readonly,
      ...linked,
    ].map(literal),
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
      const metadata = entry.name.toLowerCase() === ".git";
      if (entry.isSymbolicLink()) {
        // The metadata behind such a link has another name here, so it could not be protected.
        if (metadata) throw new ExecError("isolation_unavailable", "workspace_link");
        // Any other link is safe to leave: the guest resolves it itself, and only the work folders
        // exist there. One that stays inside them reaches a path this scan visits under its real
        // name. Refusing them all stopped every command after `npm install` or a Python venv.
        continue;
      }
      if (metadata) protectedPaths.add(path);
      else if (entry.isDirectory()) queue.push(path);
    }
  }
  return [...protectedPaths];
}

export function wslBubblewrapArgs(manifest: WslManifest, cwd: string, proxy?: { url: string }) {
  const args = [...wslBubblewrap];
  for (const { path, access } of literalMounts(manifest)) {
    if (access === "hide" && manifest.hiddenDirectories.has(path.toLowerCase()))
      args.push("--tmpfs", path);
    else if (access === "hide") args.push("--ro-bind", "/dev/null", path);
    else if (access === "empty") args.push("--tmpfs", path, "--remount-ro", path);
    else args.push(access === "write" ? "--bind" : "--ro-bind", path, path);
  }
  args.push(
    "--setenv",
    "HOME",
    "/tmp/pibot-home",
    "--setenv",
    "TMPDIR",
    "/tmp",
    "--setenv",
    "DO_NOT_TRACK",
    "1",
    "--setenv",
    "NEXT_TELEMETRY_DISABLED",
    "1",
    "--setenv",
    "NPM_CONFIG_UPDATE_NOTIFIER",
    "false",
    "--setenv",
    "PIP_DISABLE_PIP_VERSION_CHECK",
    "1",
    "--setenv",
    "DOTNET_CLI_TELEMETRY_OPTOUT",
    "1",
  );
  if (proxy) {
    args.push(
      "--setenv",
      "HTTP_PROXY",
      proxy.url,
      "--setenv",
      "HTTPS_PROXY",
      proxy.url,
      "--setenv",
      "http_proxy",
      proxy.url,
      "--setenv",
      "https_proxy",
      proxy.url,
      "--setenv",
      "ALL_PROXY",
      proxy.url,
      "--setenv",
      "all_proxy",
      proxy.url,
      "--setenv",
      "NO_PROXY",
      "localhost,127.0.0.1",
      "--setenv",
      "no_proxy",
      "localhost,127.0.0.1",
      "--setenv",
      "NODE_USE_ENV_PROXY",
      "1",
      "--setenv",
      "npm_config_proxy",
      proxy.url,
      "--setenv",
      "npm_config_https_proxy",
      proxy.url,
      "--setenv",
      "PIP_PROXY",
      proxy.url,
    );
  }
  args.push("--chdir", wslPath(cwd));
  return args;
}
