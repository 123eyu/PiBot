import { execFile, spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BrowserExtensionPlatform } from "./types.ts";

const quote = (value: string) => `"${value.replaceAll('"', "")}"`;
const batchEnv = (value: string) => value.replaceAll('"', "").replaceAll("%", "%%");

export function windowsBrowserExtensionPlatform(): BrowserExtensionPlatform {
  return {
    launch(browser, signal) {
      // Not detected on Windows yet, so never the browser to start there.
      if (browser === "ego") return Promise.reject(new Error("browser_unsupported"));
      const names = {
        chrome: "chrome.exe",
        edge: "msedge.exe",
        brave: "brave.exe",
        chromium: "chrome.exe",
        firefox: "firefox.exe",
      } as const;
      return new Promise((resolve, reject) => {
        const query = (root: "HKCU" | "HKLM") =>
          new Promise<string | undefined>((done) =>
            execFile(
              "reg.exe",
              [
                "query",
                `${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${names[browser]}`,
                "/ve",
              ],
              { signal, timeout: 3000, windowsHide: true },
              (error, stdout) =>
                done(error ? undefined : /REG_SZ\s+(.+)/i.exec(stdout)?.[1]?.trim()),
            ),
          );
        void (async () => {
          const exe = (await query("HKCU")) ?? (await query("HKLM"));
          if (!exe) {
            reject(new Error("browser_executable_missing"));
            return;
          }
          const child = spawn(exe, [], { detached: true, stdio: "ignore", windowsHide: true });
          child.once("error", reject);
          child.once("spawn", () => {
            child.unref();
            resolve();
          });
        })().catch(reject);
      });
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
