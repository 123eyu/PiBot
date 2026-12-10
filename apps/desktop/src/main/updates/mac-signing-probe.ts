import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const MAC_SIGNING_STATE_FILE = "mac-signing-state.json";

/** True when a version string like "0.2.1" or "0.2.1:<hash>" is at most 0.2.1. */
function isVersionAtMost021(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(version);
  if (!match) return true;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  return major === 0 && (minor < 2 || (minor === 2 && patch <= 1));
}

/**
 * Lightweight pre-prelaunch check (zero heavy imports) for macOS packaged GUI startup:
 * before the background owner creates `pibot.db`, detect whether `dataDir` already holds files
 * from a previous run of <= 0.2.1 (which had no `mac-signing-state.json` record yet).
 */
export function hasPriorPreNotarizedData(dataDir: string): boolean {
  if (existsSync(join(dataDir, MAC_SIGNING_STATE_FILE))) return false;
  const hadData =
    existsSync(join(dataDir, "pibot.db")) ||
    existsSync(join(dataDir, "desktop-state.json")) ||
    existsSync(join(dataDir, "update-daily.json"));
  if (!hadData) return false;
  // If a running or retiring owner descriptor records a version > 0.2.1, do not treat it as <= 0.2.1.
  try {
    const raw = readFileSync(join(dataDir, "background-runtime", "owner.json"), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === "string" && !isVersionAtMost021(parsed.version)) return false;
  } catch {
    // Missing or unreadable owner descriptor is expected when the previous app quit cleanly.
  }
  return true;
}
