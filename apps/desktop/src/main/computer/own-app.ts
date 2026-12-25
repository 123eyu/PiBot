import { execFileSync } from "node:child_process";
import { basename, join } from "node:path";
import { macBundlePath } from "../updates/mac-signing.ts";

/**
 * The running app's own identifier as the computer drivers report it: the bundle id on macOS, the
 * executable's name elsewhere. A Bot must never operate the app that asks for its approvals, and
 * the built-in never-list only names the released app; a build under another id (a test package)
 * would otherwise be an ordinary app to it.
 *
 * Read once, from the bundle itself: the id is the build's choice, not something the code knows.
 * Undefined when it cannot be read; the built-in names still apply then.
 */
export function ownAppId(platform: NodeJS.Platform, execPath: string): string | undefined {
  if (platform !== "darwin") return basename(execPath) || undefined;
  const bundle = macBundlePath(execPath);
  if (!bundle) return undefined;
  try {
    // `defaults` reads both XML and binary property lists.
    const id = execFileSync(
      "/usr/bin/defaults",
      ["read", join(bundle, "Contents", "Info"), "CFBundleIdentifier"],
      { encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    return id || undefined;
  } catch {
    return undefined;
  }
}
