import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import { ComputerError, notDelivered } from "../core/errors.ts";
import type { Rect, WindowInfo } from "../core/types.ts";
import type { ElementFacts } from "./tree.ts";

/** Roles of fields that take text: AX names say so, UIA calls one "Edit" and AT-SPI "entry". */
export const TEXT_ROLE = /text|combo|search|^(?:edit|entry)$/i;
export const near = (a: Rect, b: Rect) =>
  Math.abs(a.x - b.x) <= 2 &&
  Math.abs(a.y - b.y) <= 2 &&
  Math.abs(a.width - b.width) <= 2 &&
  Math.abs(a.height - b.height) <= 2;

/** A negative scan cannot authorize input; retaining it avoids another doomed full walk. */
export function invalidateSecureScans(ctx: ServiceContext) {
  for (const [key, scan] of ctx.secureScans ?? []) if (scan.complete) ctx.secureScans?.delete(key);
}

const incomplete = () =>
  new ComputerError(
    "secure_scan_incomplete",
    "无法确认实际输入焦点不是密码框，请重新读取指定窗口或请用户接管 / " +
      "Cannot verify the actual input focus is not a password field; read the specific window again or ask the user to take over",
  );

/**
 * Typing on a list of the app's own picks a row by its name and reaches no field. The list can be
 * taller than the window that scrolls it (a Finder folder), so it only has to reach into the
 * window. A list in a web page, or one the OS could not place, is not taken for one.
 */
const listInWindow = (
  focus: { secure: boolean; frame: Rect; nativeList?: boolean },
  { bounds }: WindowInfo,
) =>
  !focus.secure &&
  focus.nativeList === true &&
  focus.frame.x < bounds.x + bounds.width &&
  focus.frame.y < bounds.y + bounds.height &&
  focus.frame.x + focus.frame.width > bounds.x &&
  focus.frame.y + focus.frame.height > bounds.y;

/** Whether a list of this window has the keyboard, so that typed text reaches no field at all. */
export async function listHasKeyboard(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const focus = await ctx.driver.focusedInput?.(window.pid, call.signal).catch(() => null);
  call.signal.throwIfAborted();
  return !!focus && listInWindow(focus, window);
}

/** A partial tree cannot certify a receiver: focus it first, then ask the OS about that focus. */
export async function confirmUnscannedInput(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  elementId?: string,
  facts?: ElementFacts,
) {
  // A token that survived re-reads carries its own verdict (see ElementFacts.secureUnverified);
  // the window-wide flag only speaks for input that names no element.
  const snapshot = ctx.elements.get(windowKey(window));
  if (
    facts ? !TEXT_ROLE.test(facts.role) || !facts.secureUnverified : !snapshot?.secureScanIncomplete
  )
    return;
  if (facts?.secure) throw new ComputerError("secure_field");
  if (!ctx.driver.focusedInput || (facts && !facts.frame)) throw incomplete();
  // The names in a file list look like text fields and take the keyboard only while one is renamed.
  let list = false;
  const isSecure = (focus: { secure: boolean; role: string; subrole: string }) =>
    focus.secure || focus.role === "AXSecureTextField" || focus.subrole === "AXSecureTextField";
  try {
    if (elementId && facts?.frame) {
      // A field that already has the keyboard needs no focus step. Finder's rename and new
      // folder fields sit in a window of their own that the focus step refuses to reach
      // (element_outside_target_window), and that refusal read as secure_scan_incomplete for
      // a field the OS reported focused at that very place (F3 of a bench batch, three times).
      const already = await ctx.driver.focusedInput(window.pid, call.signal);
      call.signal.throwIfAborted();
      if (already && isSecure(already)) throw new ComputerError("secure_field");
      if (already && near(already.frame, facts.frame)) return;
      list = !!already && listInWindow(already, window);
    }
    if (elementId) await ctx.driver.uiAction(window, elementId, "focus", undefined, call.signal);
    call.signal.throwIfAborted();
    const focus = await ctx.driver.focusedInput(window.pid, call.signal);
    call.signal.throwIfAborted();
    if (focus && isSecure(focus)) throw new ComputerError("secure_field");
    list = !!facts && !!focus && listInWindow(focus, window);
    if (!focus) throw incomplete();
    const frame = focus.frame;
    const bounds = window.bounds;
    const matches = facts?.frame
      ? near(frame, facts.frame)
      : listInWindow(focus, window) ||
        (frame.x >= bounds.x &&
          frame.y >= bounds.y &&
          frame.x + frame.width <= bounds.x + bounds.width &&
          frame.y + frame.height <= bounds.y + bounds.height);
    if (!matches) throw incomplete();
  } catch (error) {
    call.signal.throwIfAborted();
    if (
      error instanceof ComputerError &&
      (error.code === "secure_field" || error.code === "cancelled")
    )
      throw error;
    if (list) throw notDelivered("unsupported", "rename_field_not_open");
    // Native diagnostics may include UI text; failed confirmation has only a fixed refusal.
    throw incomplete();
  }
}
