// Expose the platform-neutral computer driver factory.
import type { ComputerDriver, NativeInputGuard, Platform, SessionState } from "./core/types.ts";
import type { Cua } from "./cua/loader.ts";
import { createLinuxDriver } from "./drivers/linux.ts";
import { createMacDriver } from "./drivers/mac.ts";
import type { AccessibilityNotes } from "./drivers/mac-accessibility.ts";
import { withNativeInput } from "./drivers/native-steps.ts";
import { createWindowsDriver } from "./drivers/win.ts";
import type { WindowsAppListSource } from "./drivers/win-app-list.ts";

export { compressToBudget, type ImageCodec, type RawImage } from "./actions/image.ts";
export { launchCommand, runLaunch } from "./actions/launch.ts";
export type { ComputerActedTarget, DisplayCapture, ScreenAccess } from "./core/context.ts";
export { bounded, ComputerError, DEFAULT_CALL_TIMEOUT_MS, scrubDriverText } from "./core/errors.ts";
export type * from "./core/types.ts";
export { CUA_TOOL_WHITELIST, fromThrown } from "./cua/client.ts";
export { createCuaLoader, resolveCuaEntry, unpackedEntry } from "./cua/loader.ts";
export { waylandSession } from "./drivers/linux.ts";
export {
  type NativeBatchReport,
  NativeBatchReportSchema,
  NativeInputActionSchema,
  nativeInputFailure,
} from "./drivers/native-input.ts";
export type { WindowsAppListSource } from "./drivers/win-app-list.ts";
export { isAlwaysBlocked, isBlockedWindow } from "./guard/blocklist.ts";
export {
  createGrantRegistry,
  type GrantScope,
  type GrantVerifier,
  grantCovers,
} from "./guard/grants.ts";
export {
  type AuditEntry,
  type ComputerService,
  type ComputerServiceOptions,
  createComputerService,
  type GrantedMethod,
} from "./service/service.ts";

export function isSupportedPlatform(platform: string): platform is Platform {
  return platform === "darwin" || platform === "win32" || platform === "linux";
}

/** The platform's driver (drivers/{mac,win,linux}.ts); one interface for all three. */
export function createPlatformDriver(options: {
  platform: Platform;
  load(): Promise<Cua>;
  connect?(module: Cua): Promise<import("@trycua/cua-driver").CuaDriverLike>;
  /** Idle seconds and lock state on Windows / Linux (macOS reads them itself). */
  session(signal?: AbortSignal): Promise<SessionState>;
  timeoutMs?: number;
  windowsProgramFiles?: string;
  windowsAppList?: WindowsAppListSource;
  /** Linux: the desktop session is Wayland (`waylandSession`). */
  wayland?: boolean;
  /** Optional native input with a physical-input guard (drivers/native-steps.ts). */
  inputGuard?: NativeInputGuard;
  /** macOS: where apps whose accessibility tree is switched on are noted. */
  accessibilityNotes?: AccessibilityNotes;
}): ComputerDriver {
  switch (options.platform) {
    case "darwin":
      return createMacDriver(options);
    case "win32":
      return withNativeInput(
        createWindowsDriver({
          ...options,
          ...(options.windowsAppList ? { appList: options.windowsAppList } : {}),
        }),
        options.inputGuard,
      );
    case "linux":
      // No guard under Wayland: computer use is unavailable there, and the engine is X11-only.
      return withNativeInput(
        createLinuxDriver(options),
        options.wayland ? undefined : options.inputGuard,
      );
  }
}

export type { AccessibilityNotes } from "./drivers/mac-accessibility.ts";
