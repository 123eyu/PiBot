import { createLinuxAdapter } from "./linux.ts";
import { createMacAdapter } from "./mac.ts";
import type { PlatformAdapter, SupportedPlatform } from "./types.ts";
import { createWinAdapter } from "./win.ts";

export function currentSupportedPlatform(
  raw: NodeJS.Platform = process.platform,
): SupportedPlatform {
  if (raw === "darwin" || raw === "win32" || raw === "linux") return raw;
  throw new Error(`Unsupported platform "${raw}". Supported: darwin, win32, linux.`);
}

export function createPlatformAdapter(platform: SupportedPlatform): PlatformAdapter {
  switch (platform) {
    case "darwin":
      return createMacAdapter();
    case "win32":
      return createWinAdapter();
    case "linux":
      return createLinuxAdapter();
  }
}
