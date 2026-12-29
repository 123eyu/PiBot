import { realpathSync } from "node:fs";
import { join } from "node:path";

/**
 * A macOS test package opened by double click must not open the person's own Pi Bot data: it keeps
 * its own folder. Someone who wants another folder still names it (PIBOT_DATA_DIR, --user-data-dir).
 */
export function testPackageDataDir(homedir: string, version?: string): string {
  // Opt-in device builds share the same directory as the version's test launcher.
  const name = version?.match(/^\d+\.\d+\.\d+$/)?.[0];
  const suffix = name ? ` ${name.length === 5 ? name.replaceAll(".", "") : name}` : "";
  return join(homedir, "Library", "Application Support", `Pi Bot Test${suffix}`);
}

export function releasedDataDir(homedir: string): string {
  return join(homedir, "Library", "Application Support", "Pi Bot");
}

/**
 * macOS files the key that encrypts saved secrets under the app's name. A test package takes the
 * released app's name, and with it that key, only when it was told to open the released app's folder.
 */
export function testPackageName(homedir: string, dataDir: string): string {
  try {
    return realpathSync(releasedDataDir(homedir)) === realpathSync(dataDir)
      ? "Pi Bot"
      : "Pi Bot Test";
  } catch {
    // One of the folders does not exist, so this cannot be the released app's data.
    return "Pi Bot Test";
  }
}
