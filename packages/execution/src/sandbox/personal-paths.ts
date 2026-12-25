// Personal folders a sandboxed command cannot see unless its own line named them. Reading them is
// harmless by itself; a script that reads them unasked and then uses an allowed site is not.
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { within } from "../core/paths.ts";

const COMMON = [
  "Documents",
  "Desktop",
  "Downloads",
  "Pictures",
  "Music",
  "Public",
  "Dropbox",
  "OneDrive",
  "Google Drive",
] as const;

const PERSONAL_PATHS: Readonly<Partial<Record<NodeJS.Platform, readonly string[]>>> = {
  darwin: [
    ...COMMON,
    "Movies",
    "Library/Mobile Documents",
    "Library/CloudStorage",
    "Library/Calendars",
    "Library/Application Support/AddressBook",
    "Library/Group Containers/group.com.apple.notes",
    "Library/Containers/com.tencent.xinWeChat",
  ],
  linux: [...COMMON, "Videos"],
  win32: [...COMMON, "Videos"],
};

/** Whether a refused read hit one of the fixed personal folders, for the note the model gets. */
export function personalRootOf(path: string, homes: readonly string[], platform: NodeJS.Platform) {
  for (const home of homes)
    for (const entry of PERSONAL_PATHS[platform] ?? COMMON) {
      const root = join(home, ...entry.split("/"));
      if (within(root, path)) return root;
    }
  return undefined;
}

/** Localized folder names (`~/文档`), as the desktop itself records them. */
async function xdgUserDirs(home: string, env: Readonly<NodeJS.ProcessEnv>) {
  const config =
    env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME
      : join(home, ".config");
  const text = await readFile(join(config, "user-dirs.dirs"), "utf8").catch(() => "");
  const paths: string[] = [];
  for (const line of text.slice(0, 16_384).split("\n")) {
    const value = /^\s*XDG_[A-Z]+_DIR="(.{1,1024})"\s*$/.exec(line)?.[1];
    if (!value) continue;
    const path = value.startsWith("$HOME/") ? join(home, value.slice(6)) : value;
    // A disabled entry points at the home folder itself; hiding that would hide every tool.
    if (isAbsolute(path) && resolve(path) !== resolve(home)) paths.push(path);
  }
  return paths;
}

const real = (path: string) => realpath(path).catch(() => undefined);

/** Existing personal folders of these homes, canonical. Missing ones have nothing to hide. */
export async function personalReadRoots(
  platform: NodeJS.Platform,
  homes: readonly string[],
  env: Readonly<NodeJS.ProcessEnv>,
): Promise<string[]> {
  const names = [...new Set(homes)].flatMap((home) =>
    (PERSONAL_PATHS[platform] ?? COMMON).map((entry) => join(home, ...entry.split("/"))),
  );
  if (platform === "linux")
    for (const home of new Set(homes)) names.push(...(await xdgUserDirs(home, env)));
  const canonicalHomes = await Promise.all([...new Set(homes)].map(real));
  const found = await Promise.all([...new Set(names)].map(real));
  return [
    ...new Set(
      found.filter(
        (path): path is string =>
          // A link to the home folder or above it is not a personal folder to hide.
          !!path && !canonicalHomes.some((home) => !!home && within(path, home)),
      ),
    ),
  ];
}

/** The repository a work folder belongs to, and a worktree's main repository. */
async function repositoryRoots(root: string, personal: string) {
  const found: string[] = [];
  let current = root;
  for (let depth = 0; depth < 32 && within(personal, current) && current !== personal; depth++) {
    const git = join(current, ".git");
    const info = await lstat(git).catch(() => undefined);
    if (info?.isDirectory()) {
      found.push(current);
      break;
    }
    if (info?.isFile()) {
      found.push(current);
      const pointer = /^gitdir: (.+?)\s*$/m.exec(
        await readFile(git, "utf8")
          .then((text) => text.slice(0, 4096))
          .catch(() => ""),
      )?.[1];
      const gitDir = pointer ? await real(resolve(current, pointer)) : undefined;
      // `<main>/.git/worktrees/<name>`: Git needs the common directory, not the main checkout.
      const common = gitDir && /^(.*[\\/]\.git)(?:[\\/]|$)/.exec(gitDir)?.[1];
      if (common) found.push(common);
      break;
    }
    current = dirname(current);
  }
  return found;
}

/** More entries than this in one folder are not worth a mount each. */
const SPLIT_MAX = 500;
/**
 * A readable folder around a writable one, as its other parts. Linux puts readable folders back
 * as read-only mounts after the writable ones, so mounting the whole would cover the work folder.
 */
async function aroundWritable(folder: string, writable: readonly string[]): Promise<string[]> {
  if (writable.some((root) => within(root, folder))) return [];
  if (!writable.some((root) => within(folder, root))) return [folder];
  const names = await readdir(folder).catch((): string[] => []);
  // Git still works without the siblings of a huge folder.
  const kept =
    names.length > SPLIT_MAX
      ? names.filter(
          (name) => name === ".git" || writable.some((root) => within(join(folder, name), root)),
        )
      : names;
  const parts = await Promise.all(
    kept.map(async (name) => {
      const path = join(folder, name);
      // A link is not followed: what it points at may be what is being hidden.
      const info = await lstat(path).catch(() => undefined);
      return info && !info.isSymbolicLink() ? aroundWritable(path, writable) : [];
    }),
  );
  return parts.flat();
}

/**
 * What to hide from one command and what inside it stays readable: its own folders, the
 * repository around them, tools on PATH, and the paths policy opened for this call.
 */
export async function personalReadBoundary(input: {
  platform: NodeJS.Platform;
  homes: readonly string[];
  env: Readonly<NodeJS.ProcessEnv>;
  roots: readonly string[];
  pathEntries?: readonly string[];
  grants?: readonly string[];
}): Promise<{ denyRead: string[]; allowRead: string[] }> {
  // The person may have been asked about a file that is not there: nothing to open, and Linux
  // cannot mount it.
  const found = await Promise.all((input.grants ?? []).map(async (path) => !!(await real(path))));
  const grants = input.grants?.filter((_path, at) => found[at]);
  // Opening a whole personal folder leaves nothing in it to hide.
  const denyRead = (await personalReadRoots(input.platform, input.homes, input.env)).filter(
    (deny) => !grants?.some((grant) => within(grant, deny)),
  );
  if (!denyRead.length) return { denyRead, allowRead: [] };
  const inside = (path: string) => denyRead.find((deny) => within(deny, path));
  const tools = [...(input.env.PATH ?? "").split(delimiter), ...(input.pathEntries ?? [])].filter(
    (path) => isAbsolute(path),
  );
  const candidates = (await Promise.all([...new Set([...input.roots, ...tools])].map(real))).filter(
    (path): path is string => !!path && !!inside(path),
  );
  const repositories = await Promise.all(
    input.roots.map(async (root) => {
      const personal = inside(root);
      return personal ? repositoryRoots(root, personal) : [];
    }),
  );
  const readable = [
    ...new Set([...candidates, ...repositories.flat(), ...(grants ?? []).filter(inside)]),
  ];
  if (input.platform !== "linux") return { denyRead, allowRead: readable };
  const roots = (await Promise.all(input.roots.map(real))).filter((path) => path !== undefined);
  const around = await Promise.all(
    readable.map((path) => (roots.includes(path) ? [path] : aroundWritable(path, roots))),
  );
  return { denyRead, allowRead: [...new Set(around.flat())] };
}
