import { execFile, spawn } from "node:child_process";
import { access, chmod, constants, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import type { PersonBrowser } from "@pibot/protocol-base";
import { browserNotStarted, startBrowserWith } from "./start.ts";
import type { BrowserExtensionPlatform } from "./types.ts";

const shell = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const BUNDLES: Record<PersonBrowser, string> = {
  chrome: "com.google.Chrome",
  edge: "com.microsoft.edgemac",
  brave: "com.brave.Browser",
  chromium: "org.chromium.Chromium",
  firefox: "org.mozilla.firefox",
  safari: "com.apple.Safari",
  ego: "com.citrolabs.ego.lite",
};
/** The commands a package installs, then the ones Flatpak exports. Safari and ego have none. */
const COMMANDS: Record<PersonBrowser, readonly string[]> = {
  chrome: ["google-chrome", "google-chrome-stable", "com.google.Chrome"],
  edge: ["microsoft-edge", "microsoft-edge-stable", "com.microsoft.Edge"],
  brave: ["brave-browser", "brave", "com.brave.Browser"],
  chromium: ["chromium", "chromium-browser", "org.chromium.Chromium"],
  firefox: ["firefox", "firefox-esr", "org.mozilla.firefox"],
  safari: [],
  ego: [],
};

/** An app started from the desktop may have a short PATH, so the usual folders are looked in too. */
async function linuxProgram(browser: PersonBrowser): Promise<string | undefined> {
  const folders = new Set([
    ...(process.env.PATH ?? "").split(delimiter).filter((folder) => isAbsolute(folder)),
    "/usr/local/bin",
    "/usr/bin",
    "/snap/bin",
    "/var/lib/flatpak/exports/bin",
    join(homedir(), ".local", "share", "flatpak", "exports", "bin"),
  ]);
  for (const command of COMMANDS[browser])
    for (const folder of folders) {
      const path = join(folder, command);
      const there = await access(path, constants.X_OK).then(
        () => true,
        () => false,
      );
      if (there) return path;
    }
  return undefined;
}

export function unixBrowserExtensionPlatform(): BrowserExtensionPlatform {
  return {
    launch(browser, signal) {
      if (process.platform === "darwin") {
        return run("open", ["-g", "-b", BUNDLES[browser]], signal);
      }
      // ego lite has no Linux build.
      if (browser === "ego") return Promise.reject(new Error("browser_unsupported"));
      const commands = {
        chrome: "google-chrome",
        edge: "microsoft-edge",
        brave: "brave-browser",
        chromium: "chromium",
        firefox: "firefox",
      } as const;
      return run(commands[browser], [], signal);
    },
    async open(browser, url, signal) {
      signal?.throwIfAborted();
      if (process.platform === "darwin") {
        // `open -b` fails when no app has this id, and never falls back to another one.
        await new Promise<void>((resolve, reject) => {
          execFile("/usr/bin/open", ["-b", BUNDLES[browser], url], { timeout: 15_000 }, (error) =>
            error ? reject(browserNotStarted()) : resolve(),
          );
        });
        return;
      }
      const program = await linuxProgram(browser);
      if (!program) throw browserNotStarted();
      signal?.throwIfAborted();
      await startBrowserWith(program, url);
    },
    async createLauncher({ dataDir, executable, entry, args: extraArgs }) {
      const path = join(dataDir, "browser-extension", "native-host.sh");
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const flags = extraArgs ?? ["--pibot-browser-native-host"];
      const args = [shell(executable), ...(entry ? [shell(entry)] : []), ...flags.map(shell)];
      await writeFile(
        path,
        `#!/bin/sh\nPIBOT_DATA_DIR=${shell(dataDir)} exec ${args.join(" ")} "$@"\n`,
        { mode: 0o700 },
      );
      await chmod(path, 0o700);
      return path;
    },
    removeLauncher: (path) => rm(path, { force: true }),
  };
}

function run(file: string, args: string[], signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const child = spawn(file, args, { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
