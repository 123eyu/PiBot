import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { posix, win32 } from "node:path";
import { headlessShellExecutable, headlessShellRelease } from "./chromium-download.ts";

/** Where the browser a resident host drives comes from. */
export interface ChromiumInstall {
  executable: string;
  /** `operator`: PIBOT_CHROMIUM_PATH; `system`: an installed Chromium/Chrome; `downloaded`: the pinned shell. */
  source: "operator" | "system" | "downloaded";
  /** Full version ("159.0.8154.59") when known; the user agent only carries the major. */
  version?: string;
  /** chrome-headless-shell is headless by itself and takes no `--headless=` mode. */
  shell: boolean;
}

export type ChromiumMissingReason =
  /** Nothing installed and no pinned build for this platform/CPU. */
  | "chromium_unsupported_platform"
  /** Only a Snap Chromium: it cannot write Pi Bot's hidden data folder. */
  | "chromium_snap_only"
  /** PIBOT_CHROMIUM_PATH does not name an executable file. */
  | "chromium_operator_path_invalid";

const LINUX_NAMES = ["chromium", "chromium-browser", "google-chrome-stable", "google-chrome"];

async function executableFile(path: string, windows: boolean) {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, windows ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    // Missing or not executable: the next candidate is tried.
    return false;
  }
}

function candidates(platform: NodeJS.Platform, env: Readonly<NodeJS.ProcessEnv>) {
  if (platform === "darwin")
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      ...(env.HOME && posix.isAbsolute(env.HOME)
        ? [posix.join(env.HOME, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome")]
        : []),
    ];
  if (platform === "win32") {
    // Never a hard-coded drive: the program folders come from the environment.
    const roots = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
      .map((name) => Object.entries(env).find(([key]) => key.toUpperCase() === name.toUpperCase()))
      .map((entry) => entry?.[1])
      .filter((value): value is string => !!value && win32.isAbsolute(value));
    return roots.flatMap((root) => [
      win32.join(root, "Google", "Chrome", "Application", "chrome.exe"),
      win32.join(root, "Chromium", "Application", "chrome.exe"),
    ]);
  }
  const dirs = (env.PATH ?? "").split(posix.delimiter).filter((dir) => posix.isAbsolute(dir));
  return LINUX_NAMES.flatMap((name) => dirs.map((dir) => posix.join(dir, name)));
}

/** `--version` of an installed browser; undefined when it does not answer (Windows prints nothing). */
export function chromiumVersion(
  executable: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      executable,
      ["--version"],
      { timeout: 10_000, signal, env: { PATH: "/usr/bin:/bin" }, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(undefined);
          return;
        }
        resolve(/\b(\d+\.\d+\.\d+\.\d+)\b/.exec(String(stdout))?.[1]);
      },
    );
  });
}

/**
 * The browser to drive, in the operator's order: PIBOT_CHROMIUM_PATH, an installed
 * Chromium/Chrome, then the pinned chrome-headless-shell if it was already downloaded. Only reads
 * files and asks `--version`; it never downloads or opens a profile.
 */
export async function findChromium(options: {
  platform: NodeJS.Platform;
  arch: string;
  dataDir: string;
  env: Readonly<NodeJS.ProcessEnv>;
  /** Already read by the entry point (PIBOT_CHROMIUM_PATH). */
  operatorPath?: string;
  signal: AbortSignal;
}): Promise<{ install: ChromiumInstall } | { missing: ChromiumMissingReason | "download" }> {
  const windows = options.platform === "win32";
  if (options.operatorPath) {
    const path = options.operatorPath;
    if (!(windows ? win32 : posix).isAbsolute(path) || !(await executableFile(path, windows)))
      return { missing: "chromium_operator_path_invalid" };
    const version = await chromiumVersion(path, options.signal);
    return {
      install: {
        executable: path,
        source: "operator",
        ...(version ? { version } : {}),
        shell: /headless[-_]shell/i.test(path),
      },
    };
  }
  let snapOnly = false;
  for (const path of candidates(options.platform, options.env)) {
    options.signal.throwIfAborted();
    if (!(await executableFile(path, windows))) continue;
    // Snap confinement cannot write a hidden data folder or take extra pipes; skip it.
    const real = await realpath(path).catch(() => path);
    if (real.startsWith("/snap/") || path.startsWith("/snap/")) {
      snapOnly = true;
      continue;
    }
    if (options.platform === "linux" && (await snapWrapper(real))) {
      snapOnly = true;
      continue;
    }
    const version = await chromiumVersion(path, options.signal);
    return {
      install: {
        executable: path,
        source: "system",
        ...(version ? { version } : {}),
        shell: false,
      },
    };
  }
  const release = headlessShellRelease(options.platform, options.arch);
  if (release) {
    const path = headlessShellExecutable(options.dataDir, release);
    if (await executableFile(path, windows))
      return {
        install: { executable: path, source: "downloaded", version: release.version, shell: true },
      };
    return { missing: "download" };
  }
  return { missing: snapOnly ? "chromium_snap_only" : "chromium_unsupported_platform" };
}

/** Ubuntu's /usr/bin/chromium-browser is a small script that only starts the Snap. */
async function snapWrapper(path: string) {
  try {
    const info = await stat(path);
    if (info.size > 64 * 1024) return false;
    return (await readFile(path, "utf8")).includes("/snap/bin/");
  } catch {
    // Unreadable: treat as a real binary and let the launch report what happens.
    return false;
  }
}
