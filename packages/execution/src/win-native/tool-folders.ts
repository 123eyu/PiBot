import { execFile } from "node:child_process";
import { readdir, realpath } from "node:fs/promises";
import { win32 } from "node:path";
import { promisify } from "node:util";
import { installedWindowsRoot } from "../core/windows-environment.ts";
import {
  isProfileOrTempRoot,
  isSystemOwnedWindowsPath,
  isWindowsSameOrAncestor,
  normalizeLocalWindowsPath,
} from "./paths.ts";

const execFileAsync = promisify(execFile);
const ACCOUNT = "srt-sandbox";
const PROGRAM = /\.(?:exe|cmd|bat|com)$/iu;
/** The person's own folders: a tool search path never justifies opening one of them whole. */
const PERSONAL =
  /^(?:desktop|documents|downloads|music|pictures|videos|contacts|favorites|links|saved games|searches|onedrive.*|\.ssh|\.aws|\.gnupg|\.config|\.docker|\.kube)$/iu;
const MAX_FOLDERS = 24;

function envValue(env: NodeJS.ProcessEnv, name: string) {
  return Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1];
}

async function icacls(
  env: NodeJS.ProcessEnv,
  args: string[],
  timeout: number,
  signal?: AbortSignal,
) {
  const systemRoot = installedWindowsRoot(env);
  if (!systemRoot) throw new Error("windows_root_missing");
  const { stdout } = await execFileAsync(win32.join(systemRoot, "System32", "icacls.exe"), args, {
    windowsHide: true,
    timeout,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    signal,
  });
  return stdout;
}

/**
 * Git for Windows puts only small starters on the search path (`…\\cmd`); the programs they start
 * are in the folders beside it.
 */
async function programTree(path: string): Promise<string> {
  if (win32.basename(path).toLowerCase() !== "cmd") return path;
  const around = await readdir(win32.dirname(path)).catch(() => []);
  return around.some((name) => /^(?:mingw64|mingw32|ucrt64|clangarm64)$/iu.test(name))
    ? win32.dirname(path)
    : path;
}

/**
 * Which folders of installed programs the sandbox account cannot read although commands look for
 * programs there: those inside the user's profile (Pi Bot's own Git and Node, Python's default
 * location, npm's global folder, nvm, …). Everything outside it is readable for every account.
 */
export async function closedToolFolders(options: {
  env: NodeJS.ProcessEnv;
  folders: readonly string[];
  denyRead: readonly string[];
}): Promise<string[]> {
  const profile = envValue(options.env, "USERPROFILE");
  if (!profile) return [];
  const found = new Map<string, string>();
  for (const folder of options.folders) {
    if (found.size >= MAX_FOLDERS) break;
    // A version manager puts a link on the search path; the entry belongs on the real folder.
    const real = await realpath(folder).catch(() => undefined);
    const path = real && normalizeLocalWindowsPath(await programTree(real));
    if (!path || found.has(path.toLowerCase())) continue;
    if (!isWindowsSameOrAncestor(profile, path)) continue;
    if (isProfileOrTempRoot(path, options.env) || isSystemOwnedWindowsPath(path, options.env))
      continue;
    const inside = win32.relative(normalizeLocalWindowsPath(profile) ?? profile, path).split("\\");
    if (inside.length === 1 && PERSONAL.test(inside[0] ?? "")) continue;
    if (
      options.denyRead.some(
        (denied) => isWindowsSameOrAncestor(denied, path) || isWindowsSameOrAncestor(path, denied),
      )
    )
      continue;
    const entries = await readdir(real).catch(() => []);
    if (entries.some((name) => PROGRAM.test(name))) found.set(path.toLowerCase(), path);
  }
  return [...found.values()];
}

/**
 * Lets the sandbox account read and start the programs in one folder. A single inheritable entry
 * covers the tree and stays until the folder is replaced, so it is made once instead of around
 * every command. Writing stays impossible: the account has no other access inside the profile.
 * `finished` says an earlier grant is on record as complete: an interrupted one leaves the entry
 * on the folder itself but not on everything below it.
 */
export async function grantToolFolder(
  env: NodeJS.ProcessEnv,
  folder: string,
  finished: boolean,
): Promise<void> {
  if (finished && /srt-sandbox:\(OI\)\(CI\)\(RX\)/iu.test(await icacls(env, [folder], 10_000)))
    return;
  await icacls(env, [folder, "/grant", `${ACCOUNT}:(OI)(CI)RX`, "/Q"], 120_000);
}

/** Takes a grant back while the account still exists; afterwards its name no longer resolves. */
export async function revokeToolFolder(
  env: NodeJS.ProcessEnv,
  folder: string,
  signal: AbortSignal,
): Promise<void> {
  await icacls(env, [folder, "/remove:g", ACCOUNT, "/Q"], 120_000, signal);
}
