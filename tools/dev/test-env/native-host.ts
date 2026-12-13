import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathLib } from "./paths.ts";
import type {
  NativeBrowserKind,
  NativeHostMode,
  NativeHostPlan,
  StagedApp,
  SupportedPlatform,
} from "./types.ts";

// Kept in sync with apps/desktop/src/main/browser-extension/native-registration.ts.
export const NATIVE_HOST_NAME = "com.pibot.browser";

export const CHROME_EXTENSION_IDS = [
  "pnjdgninncjgoedhbaiollbhkhfmlngl",
  "jfaelafpdicbnlnbngicngehehafpmbk",
  "epolfpffabplnhnkpjlckibfckdfeeib",
] as const;

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const cmdQuote = (value: string) => `"${value.replaceAll('"', "")}"`;
const cmdEnvValue = (value: string) => value.replaceAll('"', "").replaceAll("%", "%%");

/**
 * Derives a Chromium unpacked extension ID from its manifest `key` (sha256 first 16 bytes mapped
 * to a-p), so locally built extensions are always permitted in `allowed_origins`.
 */
export async function extensionIdFromManifest(extensionDir: string): Promise<string | undefined> {
  try {
    const raw = JSON.parse(await readFile(`${extensionDir}/manifest.json`, "utf8")) as {
      key?: unknown;
    };
    if (typeof raw.key !== "string" || !raw.key.trim()) return undefined;
    const hex = createHash("sha256")
      .update(Buffer.from(raw.key, "base64"))
      .digest("hex")
      .slice(0, 32);
    return [...hex].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");
  } catch {
    // Manifest not built yet (e.g. during --dry-run); the known Pi Bot IDs still cover the built-in key.
    return undefined;
  }
}

export function windowsNativeHostRegistryKey(browser: NativeBrowserKind): string {
  const vendor: Record<NativeBrowserKind, string> = {
    chrome: "Google\\Chrome",
    edge: "Microsoft\\Edge",
    brave: "BraveSoftware\\Brave-Browser",
    chromium: "Chromium",
  };
  return `HKCU\\Software\\${vendor[browser]}\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`;
}

/**
 * Builds the native-messaging launcher script and manifest matching Pi Bot's packaged bridge
 * (bundled helper Node + unpacked `browser-native-host.js`, falling back to the app executable with
 * `--pibot-browser-native-host`). Never writes into the user's real browser profile or registry
 * unless Windows opt-in is explicitly requested.
 */
export function buildNativeHostPlan(options: {
  platform: SupportedPlatform;
  envDir: string;
  dataDir: string;
  browserKind: NativeBrowserKind;
  browserProfileDir: string;
  stagedApp: StagedApp;
  extraExtensionId?: string;
  allowWinNativeHostRegistry: boolean;
}): NativeHostPlan {
  const lib = pathLib(options.platform);
  const useHelper = Boolean(options.stagedApp.helperNode && options.stagedApp.nativeHostEntry);
  const execBin = useHelper
    ? (options.stagedApp.helperNode as string)
    : options.stagedApp.executable;
  const entry = useHelper ? options.stagedApp.nativeHostEntry : undefined;
  const extraFlags = useHelper ? [] : ["--pibot-browser-native-host"];

  const launcherPath = lib.join(
    options.envDir,
    "browser",
    options.platform === "win32" ? "native-host.cmd" : "native-host.sh",
  );
  const launcherContent =
    options.platform === "win32"
      ? [
          "@echo off",
          "chcp 65001 >nul 2>&1",
          `set "PIBOT_DATA_DIR=${cmdEnvValue(options.dataDir)}"`,
          `${[cmdQuote(execBin), ...(entry ? [cmdQuote(entry)] : []), ...extraFlags.map(cmdQuote)].join(" ")} %*`,
          "",
        ].join("\r\n")
      : [
          "#!/bin/sh",
          `PIBOT_DATA_DIR=${shellQuote(options.dataDir)} exec ${[
            shellQuote(execBin),
            ...(entry ? [shellQuote(entry)] : []),
            ...extraFlags.map(shellQuote),
          ].join(" ")} "$@"`,
          "",
        ].join("\n");

  const ids = [
    ...new Set([
      ...CHROME_EXTENSION_IDS,
      ...(options.extraExtensionId ? [options.extraExtensionId] : []),
    ]),
  ];
  const manifestObj = {
    name: NATIVE_HOST_NAME,
    description: "Pi Bot browser bridge (isolated test-env)",
    path: launcherPath,
    type: "stdio",
    allowed_origins: ids.map((id) => `chrome-extension://${id}/`),
  };
  const manifestContent = `${JSON.stringify(manifestObj, null, 2)}\n`;

  if (options.platform === "win32") {
    const manifestPath = lib.join(
      options.envDir,
      "browser",
      "NativeMessagingHosts",
      `${NATIVE_HOST_NAME}.json`,
    );
    const winRegistryKey = windowsNativeHostRegistryKey(options.browserKind);
    const mode: NativeHostMode = options.allowWinNativeHostRegistry
      ? "windows-hkcu-opt-in"
      : "isolated-unregistered";
    const warning = options.allowWinNativeHostRegistry
      ? `Windows Chromium/Edge discovers native hosts via shared per-user registry (${winRegistryKey}). Opt-in enabled: test-env will refuse to overwrite any existing non-test value and will remove only its own key on --stop.`
      : `Windows Chromium/Edge ignores <user-data-dir>\\NativeMessagingHosts and reads ${winRegistryKey} (shared per Windows account). Manifest was staged at ${manifestPath} without modifying HKCU. Re-run with --allow-win-native-host-registry on a clean test account/VM to register it safely (refuses to overwrite existing non-test keys and cleans up on --stop).`;
    return {
      hostName: NATIVE_HOST_NAME,
      launcherPath,
      launcherContent,
      manifestPath,
      manifestContent,
      mode,
      winRegistryKey,
      warning,
    };
  }

  // On macOS and Linux, Chromium reads `<user-data-dir>/NativeMessagingHosts/<name>.json`,
  // keeping the user's real ~/Library/Application Support/... and ~/.config/... untouched.
  const manifestPath = lib.join(
    options.browserProfileDir,
    "NativeMessagingHosts",
    `${NATIVE_HOST_NAME}.json`,
  );
  return {
    hostName: NATIVE_HOST_NAME,
    launcherPath,
    launcherContent,
    manifestPath,
    manifestContent,
    mode: "isolated-profile",
  };
}
