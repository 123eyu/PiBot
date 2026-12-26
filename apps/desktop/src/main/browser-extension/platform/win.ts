import { execFile, spawn } from "node:child_process";
import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, win32 } from "node:path";
import type { PersonBrowser } from "@pibot/protocol-base";
import { browserNotStarted, startBrowserWith } from "./start.ts";
import type { BrowserExtensionPlatform } from "./types.ts";

const quote = (value: string) => `"${value.replaceAll('"', "")}"`;
const batchEnv = (value: string) => value.replaceAll('"', "").replaceAll("%", "%%");

const PROGRAMS = {
  chrome: "chrome.exe",
  edge: "msedge.exe",
  brave: "brave.exe",
  chromium: "chrome.exe",
  firefox: "firefox.exe",
} as const;

/** Where Windows itself looks for a program by name (App Paths), the person's own entry first. */
async function appPath(name: string, signal?: AbortSignal): Promise<string | undefined> {
  const query = (root: "HKCU" | "HKLM") =>
    new Promise<string | undefined>((done) =>
      execFile(
        "reg.exe",
        [
          "query",
          `${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${name}`,
          "/ve",
        ],
        { signal, timeout: 3000, windowsHide: true },
        (error, stdout) => done(error ? undefined : /REG_SZ\s+(.+)/i.exec(stdout)?.[1]?.trim()),
      ),
    );
  return (await query("HKCU")) ?? (await query("HKLM"));
}

/** Where a browser is that was installed for this person only, below their local app data. */
const OWN_FOLDERS = {
  chrome: ["Google", "Chrome", "Application"],
  edge: ["Microsoft", "Edge", "Application"],
  brave: ["BraveSoftware", "Brave-Browser", "Application"],
  chromium: ["Chromium", "Application"],
  firefox: ["Mozilla Firefox"],
} as const;

/** The program of this very browser. Chromium has Chrome's file name, so App Paths would mix them up. */
async function windowsProgram(
  browser: PersonBrowser,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (browser === "safari" || browser === "ego") return undefined;
  const local = process.env.LOCALAPPDATA;
  const paths = [
    browser === "chromium"
      ? undefined
      : (await appPath(PROGRAMS[browser], signal))?.replace(/^"(.*)"$/, "$1"),
    // reg.exe answers in the console's code page: a path below a Chinese user name comes back
    // unreadable, and these are the installs that lie there.
    local && win32.join(local, ...OWN_FOLDERS[browser], PROGRAMS[browser]),
  ];
  for (const path of paths) {
    if (!path || !win32.isAbsolute(path) || !/\.exe$/i.test(path)) continue;
    const found = await access(path).then(
      () => true,
      () => false,
    );
    if (found) return path;
  }
  return undefined;
}

export function windowsBrowserExtensionPlatform(): BrowserExtensionPlatform {
  return {
    async launch(browser, signal) {
      // Not detected on Windows yet, so never the browser to start there.
      if (browser === "ego") throw new Error("browser_unsupported");
      signal?.throwIfAborted();
      const exe = await windowsProgram(browser, signal);
      signal?.throwIfAborted();
      if (!exe) throw new Error("browser_executable_missing");
      await new Promise<void>((resolve, reject) => {
        const child = spawn(exe, [], { detached: true, stdio: "ignore", windowsHide: true });
        child.once("error", reject);
        child.once("spawn", () => {
          child.unref();
          resolve();
        });
      });
    },
    async open(browser, url, signal) {
      signal?.throwIfAborted();
      const program = await windowsProgram(browser, signal);
      if (!program) throw browserNotStarted();
      signal?.throwIfAborted();
      await startBrowserWith(program, url);
    },
    async createLauncher({ dataDir, executable, entry, args: extraArgs }) {
      const path = join(dataDir, "browser-extension", "native-host.cmd");
      await mkdir(dirname(path), { recursive: true });
      // %* keeps the browser's own arguments (origin and window handle) after ours.
      const flags = extraArgs ?? ["--pibot-browser-native-host"];
      const args = [quote(executable), ...(entry ? [quote(entry)] : []), ...flags.map(quote)];
      // Switch cmd.exe to UTF-8 silently so non-ASCII user profile paths do not corrupt while
      // leaving stdout completely untouched for the binary native-messaging stream.
      await writeFile(
        path,
        `@echo off\r\nchcp 65001 >nul 2>&1\r\nset "PIBOT_DATA_DIR=${batchEnv(dataDir)}"\r\n${args.join(" ")} %*\r\n`,
      );
      return path;
    },
    removeLauncher: (path) => rm(path, { force: true }),
  };
}
