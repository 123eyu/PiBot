import { posix, win32 } from "node:path";
import type { SupportedPlatform } from "./types.ts";

/**
 * Unix domain sockets cap sun_path at 104 bytes on macOS and 108 on Linux; Pi Bot enforces 100
 * bytes for `<dataDir>/background-runtime/owner.sock` (see background-directory.ts).
 */
export const UNIX_SOCKET_MAX_BYTES = 100;

export function pathLib(platform: SupportedPlatform) {
  return platform === "win32" ? win32 : posix;
}

export function sanitizeEnvName(raw: string): string {
  const trimmed = raw.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(trimmed)) {
    throw new Error(
      `Invalid environment name "${raw}". Use 1-48 letters, digits, dots, underscores, or hyphens.`,
    );
  }
  return trimmed;
}

/**
 * macOS/Linux default under `/tmp/pibot-test-env/<name>` so the data dir stays well under the
 * 70-byte Unix domain socket budget (macOS `os.tmpdir()` resolves to `/private/var/folders/...`,
 * which already eats ~50 bytes). Windows uses loopback TCP and reads `%TEMP%` without hard-coding
 * any drive letter.
 */
export function defaultEnvRoot(
  platform: SupportedPlatform,
  env: Readonly<NodeJS.ProcessEnv>,
  homedir: string,
  name: string,
): string {
  if (platform === "win32") {
    const tempBase =
      env.TEMP || env.TMP || env.LOCALAPPDATA
        ? env.TEMP || env.TMP || win32.join(env.LOCALAPPDATA as string, "Temp")
        : win32.join(homedir, "AppData", "Local", "Temp");
    return win32.join(tempBase, "pibot-test-env", name);
  }
  return posix.join("/tmp", "pibot-test-env", name);
}

/**
 * Resolves candidate unpacked builds under `apps/desktop/dist` when neither `--build` nor
 * `--package` is provided.
 */
export function defaultBuildCandidates(platform: SupportedPlatform, projectRoot: string): string[] {
  const lib = pathLib(platform);
  const dist = lib.join(projectRoot, "apps", "desktop", "dist");
  if (platform === "darwin") {
    return [
      lib.join(dist, "mac-arm64", "Pi Bot.app"),
      lib.join(dist, "mac", "Pi Bot.app"),
      lib.join(dist, "mac-universal", "Pi Bot.app"),
    ];
  }
  if (platform === "win32") {
    return [lib.join(dist, "win-unpacked"), lib.join(dist, "win-arm64-unpacked")];
  }
  return [lib.join(dist, "linux-unpacked"), lib.join(dist, "linux-arm64-unpacked")];
}

function normalizeForCompare(platform: SupportedPlatform, value: string): string {
  const lib = pathLib(platform);
  const normalized = lib.normalize(value).replace(/[\\/]+$/, "");
  if (platform === "win32") {
    // Normalize Windows drive letters and path comparisons case-insensitively.
    return normalized.toLowerCase();
  }
  // Treat /tmp and /private/tmp identically on macOS so symlink aliases cannot bypass guards.
  if (
    platform === "darwin" &&
    (normalized === "/private/tmp" || normalized.startsWith("/private/tmp/"))
  ) {
    return normalized.slice("/private".length);
  }
  return normalized;
}

function pathsOverlap(platform: SupportedPlatform, a: string, b: string): boolean {
  const sep = platform === "win32" ? "\\" : "/";
  const left = normalizeForCompare(platform, a);
  const right = normalizeForCompare(platform, b);
  if (!left || !right) return false;
  return left === right || left.startsWith(`${right}${sep}`) || right.startsWith(`${left}${sep}`);
}

/**
 * Returns every production install location, real Pi Bot data directory, and real user browser
 * profile/native-host root that `test-env` must never read/write or delete.
 */
export function forbiddenProductionPaths(
  platform: SupportedPlatform,
  env: Readonly<NodeJS.ProcessEnv>,
  homedir: string,
): { label: string; path: string }[] {
  const entries: { label: string; path: string }[] = [];
  const add = (label: string, path: string | undefined) => {
    if (path) entries.push({ label, path });
  };
  if (platform === "darwin") {
    const appSupport = posix.join(homedir, "Library", "Application Support");
    add("production app (/Applications/Pi Bot.app)", "/Applications/Pi Bot.app");
    add("user app (~/Applications/Pi Bot.app)", posix.join(homedir, "Applications", "Pi Bot.app"));
    add("real Pi Bot data dir", posix.join(appSupport, "Pi Bot"));
    add("real Pi Bot Dev data dir", posix.join(appSupport, "Pi Bot Dev"));
    add("real pi directory (~/.pi)", posix.join(homedir, ".pi"));
    add("real Chrome profile/NativeMessagingHosts", posix.join(appSupport, "Google", "Chrome"));
    add("real Edge profile/NativeMessagingHosts", posix.join(appSupport, "Microsoft Edge"));
    add(
      "real Brave profile/NativeMessagingHosts",
      posix.join(appSupport, "BraveSoftware", "Brave-Browser"),
    );
    add("real Chromium profile/NativeMessagingHosts", posix.join(appSupport, "Chromium"));
  } else if (platform === "win32") {
    const roaming = env.APPDATA || win32.join(homedir, "AppData", "Roaming");
    const local = env.LOCALAPPDATA || win32.join(homedir, "AppData", "Local");
    add(
      "production install (%LOCALAPPDATA%\\Programs\\Pi Bot)",
      win32.join(local, "Programs", "Pi Bot"),
    );
    if (env.ProgramFiles)
      add("production install (%ProgramFiles%\\Pi Bot)", win32.join(env.ProgramFiles, "Pi Bot"));
    add("real Pi Bot data dir", win32.join(roaming, "Pi Bot"));
    add("real Pi Bot Dev data dir", win32.join(roaming, "Pi Bot Dev"));
    add("real pi directory (%USERPROFILE%\\.pi)", win32.join(homedir, ".pi"));
    add(
      "real Pi Bot Windows NativeMessagingHosts",
      win32.join(local, "PiBot", "NativeMessagingHosts"),
    );
    add("real Chrome user data", win32.join(local, "Google", "Chrome", "User Data"));
    add("real Edge user data", win32.join(local, "Microsoft", "Edge", "User Data"));
    add("real Brave user data", win32.join(local, "BraveSoftware", "Brave-Browser", "User Data"));
    add("real Chromium user data", win32.join(local, "Chromium", "User Data"));
  } else {
    const xdgData = env.XDG_DATA_HOME || posix.join(homedir, ".local", "share");
    const xdgConfig = env.XDG_CONFIG_HOME || posix.join(homedir, ".config");
    add("production install (/opt/Pi Bot)", "/opt/Pi Bot");
    add("real Pi Bot data dir", posix.join(xdgData, "pi-bot"));
    add("real Pi Bot Dev data dir", posix.join(xdgData, "pi-bot-dev"));
    add("real Pi Bot config dir", posix.join(xdgConfig, "Pi Bot"));
    add("real Pi Bot Dev config dir", posix.join(xdgConfig, "Pi Bot Dev"));
    add("real pi directory (~/.pi)", posix.join(homedir, ".pi"));
    add("real Chrome config/NativeMessagingHosts", posix.join(xdgConfig, "google-chrome"));
    add("real Edge config/NativeMessagingHosts", posix.join(xdgConfig, "microsoft-edge"));
    add("real Chromium config/NativeMessagingHosts", posix.join(xdgConfig, "chromium"));
    add(
      "real Brave config/NativeMessagingHosts",
      posix.join(xdgConfig, "BraveSoftware", "Brave-Browser"),
    );
  }
  return entries;
}

export function assertSafeTestPaths(options: {
  platform: SupportedPlatform;
  env: Readonly<NodeJS.ProcessEnv>;
  homedir: string;
  envDir: string;
  appDir: string;
  dataDir: string;
  browserProfileDir?: string;
}): void {
  const lib = pathLib(options.platform);
  const targets = [
    { role: "envDir", path: options.envDir },
    { role: "appDir", path: options.appDir },
    { role: "dataDir", path: options.dataDir },
    ...(options.browserProfileDir
      ? [{ role: "browserProfileDir", path: options.browserProfileDir }]
      : []),
  ];
  const homeNorm = normalizeForCompare(options.platform, options.homedir);
  for (const target of targets) {
    if (!lib.isAbsolute(target.path)) {
      throw new Error(`${target.role} must be an absolute path: ${target.path}`);
    }
    const norm = normalizeForCompare(options.platform, target.path);
    if (!norm || norm === "/" || /^[a-z]:$/.test(norm) || norm === homeNorm) {
      throw new Error(`Refusing to use broad root directory for ${target.role}: ${target.path}`);
    }
  }
  const forbidden = forbiddenProductionPaths(options.platform, options.env, options.homedir);
  for (const target of targets) {
    if (options.platform === "win32" && /^[A-Za-z]:[^\\/]/.test(target.path)) {
      throw new Error(`Refusing drive-relative Windows path for ${target.role}: ${target.path}`);
    }
    for (const entry of forbidden) {
      if (pathsOverlap(options.platform, target.path, entry.path)) {
        throw new Error(
          `Refusing ${target.role}="${target.path}": overlaps protected ${entry.label} ("${entry.path}").`,
        );
      }
    }
    if (options.platform === "win32") {
      const lower = normalizeForCompare("win32", target.path);
      const protectedPatterns = [
        { label: "Windows AppData Pi Bot", re: /\\appdata\\roaming\\pi bot(?: dev)?(?:\\|$)/ },
        { label: "Windows installed Pi Bot", re: /\\appdata\\local\\programs\\pi bot(?:\\|$)/ },
        {
          label: "Windows Pi Bot NativeMessagingHosts",
          re: /\\appdata\\local\\pibot\\nativemessaginghosts(?:\\|$)/,
        },
      ];
      for (const pattern of protectedPatterns) {
        if (pattern.re.test(lower)) {
          throw new Error(
            `Refusing ${target.role}="${target.path}": overlaps protected ${pattern.label}.`,
          );
        }
      }
    }
  }
}

export function assertSocketBudget(platform: SupportedPlatform, dataDir: string): void {
  if (platform === "win32") return;
  const socketPath = posix.join(dataDir, "background-runtime", "owner.sock");
  const bytes = Buffer.byteLength(socketPath, "utf8");
  if (bytes > UNIX_SOCKET_MAX_BYTES) {
    const budget =
      UNIX_SOCKET_MAX_BYTES - Buffer.byteLength("/background-runtime/owner.sock", "utf8");
    throw new Error(
      `Test data directory path is too long for Pi Bot's Unix socket (${bytes} > ${UNIX_SOCKET_MAX_BYTES} bytes for "${socketPath}"). ` +
        `Keep --dir / --data-dir under ${budget} bytes (e.g. /tmp/pibot-test-env/<short-name>).`,
    );
  }
}
