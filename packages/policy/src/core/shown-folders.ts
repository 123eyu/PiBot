// Which folders of the person's home a command would list or read. The file tools ask about these
// (`BROAD_LISTING_CONFIRM`); a command must not be the way around that question.
import type { ScriptInputs } from "../commands/scripts.ts";
import { windowsShownPaths } from "../commands/shown-words.ts";
import { canonicalPath, containsPath, expandHome, pathApi } from "../paths/paths.ts";
import { PolicyTargetError } from "./errors.ts";
import { containedIn, isBroadFolder } from "./outside-read.ts";
import type { CommandAnalysis, EvaluationInput, PathContext, Platform } from "./types.ts";

/**
 * Programs, libraries, caches and settings in home, which builds and package managers open all
 * the time. So is every folder in home whose name starts with a dot,
 * except the bin.
 */
const TOOL_FOLDERS: Record<Platform, readonly string[]> = {
  darwin: [
    "Applications",
    "go",
    "miniconda3",
    "anaconda3",
    "miniforge3",
    "Library/Android",
    "Library/Caches",
    "Library/Developer",
    "Library/Java",
    "Library/Python",
    "Library/pnpm",
  ],
  linux: ["bin", "go", "snap", "miniconda3", "anaconda3", "miniforge3", "Android/Sdk"],
  win32: [
    "go",
    "scoop",
    "miniconda3",
    "anaconda3",
    "miniforge3",
    "AppData/Local/Android",
    "AppData/Local/Microsoft/WindowsApps",
    "AppData/Local/NuGet",
    "AppData/Local/Programs",
    "AppData/Local/Temp",
    "AppData/Local/Yarn",
    "AppData/Local/go-build",
    "AppData/Local/npm-cache",
    "AppData/Local/pip",
    "AppData/Local/pnpm",
    "AppData/Local/uv",
    "AppData/Roaming/Python",
    "AppData/Roaming/npm",
    "AppData/Roaming/nvm",
  ],
};

function isToolFolder(path: string, home: string, platform: Platform) {
  const api = pathApi(platform);
  const inside = api.relative(home, path);
  return (
    /^\.(?!Trash(?:[\\/]|$))[^.\\/]/i.test(inside) ||
    TOOL_FOLDERS[platform].some((name) =>
      containsPath(api.join(home, ...name.split("/")), path, platform),
    )
  );
}

/** Nothing in it names a place other than the folder the command runs in. */
const STAYS = /^[^~$/\\:]*$/;

/**
 * Home, a folder above it, a disk root and folders inside home that the command would list or
 * read, outside the work folders. Not single files (the file tools read those without this
 * question), tool folders, or closed places. What cannot be worked out is left out: the command
 * then keeps the answer it had. `startedIn`: those of them something other than a look runs in.
 */
export async function shownFolders(
  command: string,
  input: EvaluationInput,
  context: PathContext,
  analyze: (command: string, inputs?: ScriptInputs) => CommandAnalysis,
  known: {
    /** Folders this run may read in any case: skills, environments, the Bot's own. */
    readable: readonly string[];
    protectedRoots: readonly string[];
    files?: ScriptInputs["files"];
  },
): Promise<{ shown: string[]; startedIn: string[] }> {
  const { platform } = context;
  const home = context.protectionHome ?? context.home;
  const inWork = (path: string) => containedIn(context.roots, path, platform);
  if (STAYS.test(command) && !command.includes("..") && !known.files?.size && inWork(context.cwd))
    return { shown: [], startedIn: [] };
  const user = pathApi(platform).basename(home);
  let paths: readonly string[];
  let startedIn: readonly string[];
  if (platform === "win32" && !input.wslCommand)
    ({ shown: paths, startedIn } = windowsShownPaths(command, { home, username: user }));
  else
    ({ reads: paths, startedIn = [] } = analyze(command, {
      ...(known.files ? { files: known.files } : {}),
      // The shell's own home is the Bot's folder. In WSL it is the guest's and stays unknown.
      names: input.wslCommand
        ? {}
        : { HOME: context.home, PWD: context.cwd, USER: user, LOGNAME: user },
    }));
  const found: string[] = [];
  const worked = new Set<string>();
  for (const value of new Set([...paths, ...startedIn])) {
    let path: string;
    let exists: boolean;
    let written: string;
    try {
      ({ path, exists } = await canonicalPath(value, context));
      written = pathApi(platform).resolve(context.cwd, expandHome(value, context.home));
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof PolicyTargetError || (error instanceof Error && "code" in error))
        continue;
      throw error;
    }
    if (startedIn.includes(value)) worked.add(path);
    if (!exists || found.includes(path) || inWork(path)) continue;
    // `cd sub; npm test; cd ..; npm test`: running something above the work folder lists nothing.
    if (!paths.includes(value) && context.roots.some((root) => containsPath(path, root, platform)))
      continue;
    const broad = isBroadFolder(path, home, platform) || isBroadFolder(written, home, platform);
    if (!broad) {
      // Both spellings, as for the file tools: a link in home may lead elsewhere.
      if (!containsPath(home, path, platform) && !containsPath(home, written, platform)) continue;
      if (
        containedIn(known.readable, path, platform) ||
        containedIn(known.protectedRoots, path, platform) ||
        (isToolFolder(path, home, platform) &&
          !containedIn(input.outsideReads?.personalRoots ?? [], path, platform)) ||
        (await context.fs.isFile?.(path, context.signal))
      )
        continue;
    }
    found.push(path);
  }
  return { shown: found, startedIn: found.filter((path) => worked.has(path)) };
}
