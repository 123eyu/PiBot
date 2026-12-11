import { stat } from "node:fs/promises";
import { join } from "node:path";

export type KnownFolder = "downloads" | "desktop";

/**
 * Where the folder dialog opens for "tidy Downloads / Desktop". Only a starting point: the person
 * still picks, so a moved or renamed folder (Windows OneDrive desktop, a localized Linux name)
 * simply opens the dialog wherever the system would.
 */
export async function knownFolderPath(
  folder: KnownFolder,
  home: string,
  platform: "darwin" | "linux" | "win32",
  signal: AbortSignal,
): Promise<string | undefined> {
  const candidates =
    folder === "downloads"
      ? [join(home, "Downloads")]
      : [
          join(home, "Desktop"),
          ...(platform === "win32" ? [join(home, "OneDrive", "Desktop")] : []),
        ];
  for (const path of candidates) {
    signal.throwIfAborted();
    try {
      if ((await stat(path)).isDirectory()) return path;
    } catch {
      // Missing or unreadable: try the next spelling, else the dialog's own default.
    }
  }
  return undefined;
}
