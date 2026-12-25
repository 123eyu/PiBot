import { setTimeout as sleep } from "node:timers/promises";
import type { Call, ServiceContext } from "../core/context.ts";
import { ComputerError } from "../core/errors.ts";
import type { Platform } from "../core/types.ts";
import { normalizedKeys } from "../guard/foreground.ts";

/**
 * Cut and copy with nothing selected: some apps empty the clipboard then, and the step still
 * reports that it was done. What is on the clipboard is never read and never put back; only
 * whether it changed and whether it holds anything is looked at.
 */

/** Apps write the clipboard shortly after the key; before this an empty one says nothing. */
const FILLS_MS = 500;
const POLL_MS = 25;
/** Without a count a look opens the clipboard itself (Windows), which can make the app's own copy
 * fail: so not at once, and seldom. */
const SELDOM_MS = 175;

const CUTS =
  /^(?:cut|copy|剪切|拷贝|复制|剪下|拷貝|複製|切り取り|カット|コピー|잘라내기|복사|ausschneiden|kopieren|couper|copier|cortar|copiar|taglia|copia)$/i;

export const cutsItem = (path: readonly string[]) => CUTS.test(path.at(-1)?.trim() ?? "");
export function cutsKeys(platform: Platform, combo: readonly string[] | undefined) {
  const keys = normalizedKeys(combo ?? []);
  // On macOS Control+C is another key; elsewhere it is the copy key.
  return (
    keys.length === 2 &&
    keys.includes(platform === "darwin" ? "cmd" : "ctrl") &&
    (keys.includes("c") || keys.includes("x"))
  );
}

const nothing = (detail: string) =>
  new ComputerError("unsupported", detail, undefined, undefined, undefined, {
    delivered: "yes",
    retry: "after_check",
  });

/**
 * Called before the key or the menu item goes out. The answer is called once it has: true when
 * something was cut or copied, false when that cannot be told; it throws where nothing was.
 */
export async function watchCut(ctx: ServiceContext, call: Call): Promise<() => Promise<boolean>> {
  const look = async () => {
    const seen = await Promise.resolve(ctx.driver.clipboardLook?.(call.signal)).catch(() => null);
    call.signal.throwIfAborted();
    return seen ?? null;
  };
  const before = await look();
  return async () => {
    const since = performance.now();
    // Without a first look nothing can be said about what the step changed.
    if (!before) return false;
    const pause = before.count === undefined ? SELDOM_MS : POLL_MS;
    for (;;) {
      await sleep(pause, undefined, { signal: call.signal });
      const now = await look();
      if (!now) return false;
      if (before.count === undefined) {
        // A clipboard that held something and still does says nothing here.
        if (!now.empty) return before.empty;
      } else if (!now.empty && now.count !== before.count) return true;
      if (performance.now() - since < FILLS_MS) continue;
      throw nothing(
        now.empty && !before.empty ? "nothing_was_copied_clipboard_empty" : "nothing_was_copied",
      );
    }
  };
}
