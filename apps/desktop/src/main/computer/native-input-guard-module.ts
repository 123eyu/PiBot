import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { app } from "electron";

/**
 * The optional native input guard module. Development builds may point at a local build with
 * PIBOT_INPUT_GUARD_MODULE; a packaged app only loads the copy inside its own signed bundle,
 * never a path from the environment.
 */
export function inputGuardModule(env: NodeJS.ProcessEnv): string | undefined {
  if (app.isPackaged) {
    const path = join(process.resourcesPath, "native", "input-guard.node");
    return existsSync(path) ? path : undefined;
  }
  const path = env.PIBOT_INPUT_GUARD_MODULE;
  return path && isAbsolute(path) && existsSync(path) ? path : undefined;
}
