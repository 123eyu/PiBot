import type { Call, ServiceContext } from "../core/context.ts";
import { notDelivered } from "../core/errors.ts";
import type { AppInfo, WindowInfo } from "../core/types.ts";
import { normalizedKeys } from "../guard/foreground.ts";
import { knownFields, wasAmong } from "./list-focus.ts";
import { FINDER } from "./rename-field.ts";
import { near, TEXT_ROLE } from "./secure-input.ts";

/**
 * A new folder's name or a path to go to is asked for in a field that opens a moment later, or, in
 * the small save panel, not at all. Until then the keyboard is in the field that was used before:
 * in a save panel the file's own name, which a text sent too early replaces and a return saves.
 */

const OPENS_MS = 1000;
const POLL_MS = 30;
const OPENS_BY_NAME =
  /^(?:new folder|go to (?:the )?folder|rename|新建文件夹|前往文件夹|重新命名|重命名|新增檔案夾|前往檔案夾)(?:\s*(?:…|\.\.\.))?$/i;

const time = (ctx: ServiceContext) => ctx.now?.() ?? Date.now();

export const keysOpenField = (combo: readonly string[] | undefined) =>
  /^cmd\+[gn]\+shift$/.test(
    normalizedKeys(combo ?? [])
      .sort()
      .join("+"),
  );
export const nameOpensField = (name: string | undefined) => OPENS_BY_NAME.test(name?.trim() ?? "");

type Focus = Awaited<ReturnType<NonNullable<ServiceContext["driver"]["focusedInput"]>>>;

/** Finder has its own rule (rename-field.ts): its name field can be told from any other. */
const readerFor = (ctx: ServiceContext, app: AppInfo) =>
  app.id.toLowerCase() === FINDER ? undefined : ctx.driver.focusedInput?.bind(ctx.driver);

/** Reads what has the keyboard before such a command; the answer notes the command once it is out. */
export async function beforeOpening(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  window: WindowInfo,
): Promise<() => void> {
  const read = readerFor(ctx, app);
  if (!read) return () => {};
  const before = await read(window.pid, call.signal).catch(() => "unknown" as const);
  call.signal.throwIfAborted();
  const fields = knownFields(ctx, window);
  return () => {
    ctx.opening = { pid: window.pid, at: time(ctx), before, fields };
  };
}

/**
 * Whether this is a field from before a command that opens another one: the one that had the
 * keyboard, or any the window had, since the keyboard can go from a list back to the file's name.
 */
export function isOldField(ctx: ServiceContext, window: WindowInfo, focus: Focus) {
  const asked = ctx.opening;
  if (!asked || !focus || asked.pid !== window.pid) return false;
  const { before, fields } = asked;
  if (before === "unknown" || (before && near(before.frame, focus.frame))) return true;
  // Without a read, only a field that had the keyboard itself tells the old one from the new.
  if (fields === "unknown" && before && TEXT_ROLE.test(before.role)) return false;
  return wasAmong(fields, focus);
}

/**
 * Holds a text without a field of its own until the field that command opens has the keyboard, and
 * refuses it when none does.
 */
export async function awaitOpenedField(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  window: WindowInfo,
) {
  const asked = ctx.opening;
  const read = readerFor(ctx, app);
  if (!asked || !read || asked.pid !== window.pid) return;
  for (;;) {
    const focus = await read(window.pid, call.signal).catch(() => null);
    call.signal.throwIfAborted();
    if (focus && TEXT_ROLE.test(focus.role) && !isOldField(ctx, window, focus)) return;
    if (time(ctx) - asked.at >= OPENS_MS) break;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw notDelivered("unsupported", "no_new_field_opened");
}
