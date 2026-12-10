import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { posix, win32 } from "node:path";

export interface PinkyLocation {
  platform: NodeJS.Platform;
  env: Readonly<NodeJS.ProcessEnv>;
  userHome: string;
}

/**
 * Where Pinky's installers put its program (docs/mcp.md "By hand"), then `pinkyctl` on PATH.
 * Pinky's app executable takes the same `mcp` argument as `pinkyctl`. A bare `pinky` is never
 * used: on many computers that name is coreutils' command. Nothing is run to check; a candidate
 * only has to be an executable file.
 */
function candidates({ platform, env, userHome }: PinkyLocation): string[] {
  const windows = platform === "win32";
  const path = windows ? win32 : posix;
  const pathEntries = (
    Object.entries(env).find(([name]) => (windows ? name.toUpperCase() : name) === "PATH")?.[1] ??
    ""
  )
    .split(path.delimiter)
    .filter((entry) => path.isAbsolute(entry));
  if (windows) {
    const local =
      env.LOCALAPPDATA && win32.isAbsolute(env.LOCALAPPDATA)
        ? env.LOCALAPPDATA
        : win32.join(userHome, "AppData", "Local");
    return [
      win32.join(local, "Programs", "Pinky", "Pinky.exe"),
      ...pathEntries.map((entry) => win32.join(entry, "pinkyctl.exe")),
    ];
  }
  if (platform === "darwin")
    return [
      "/Applications/Pinky.app/Contents/MacOS/Pinky",
      posix.join(userHome, "Applications", "Pinky.app", "Contents", "MacOS", "Pinky"),
      "/opt/homebrew/bin/pinkyctl",
      "/usr/local/bin/pinkyctl",
      ...pathEntries.map((entry) => posix.join(entry, "pinkyctl")),
    ];
  if (platform === "linux")
    return [
      "/opt/pinky/pinky",
      posix.join(userHome, ".local", "pinky.app", "pinky"),
      "/usr/bin/pinkyctl",
      "/usr/local/bin/pinkyctl",
      ...pathEntries.map((entry) => posix.join(entry, "pinkyctl")),
    ];
  return [];
}

/** The first installed Pinky program, or undefined when Pinky is not installed here. */
export async function locatePinky(
  location: PinkyLocation,
  signal: AbortSignal,
): Promise<string | undefined> {
  for (const candidate of [...new Set(candidates(location))]) {
    signal.throwIfAborted();
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, location.platform === "win32" ? constants.F_OK : constants.X_OK);
      return candidate;
    } catch {
      // Not installed at this place (or not executable by this user): try the next one.
    }
  }
  return undefined;
}

/** Pinky ships for macOS, Windows and Linux only. */
export const pinkySupported = (platform: NodeJS.Platform) =>
  platform === "darwin" || platform === "win32" || platform === "linux";
