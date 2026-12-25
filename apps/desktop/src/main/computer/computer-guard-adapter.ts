import { createComputerGuard as createGuard } from "@pibot/computer-use/host";
import { globalShortcut, systemPreferences } from "electron";

export function createComputerGuard(
  options: Pick<
    Parameters<typeof createGuard>[0],
    | "logger"
    | "outputDir"
    | "platform"
    | "createWindow"
    | "createOverlay"
    | "visibilityChanged"
    | "liveCaptureChanged"
  >,
) {
  return createGuard({
    ...options,
    globalShortcut,
    reducedMotion: () => systemPreferences.getAnimationSettings().prefersReducedMotion,
  });
}
