import type { Call, ServiceContext } from "../core/context.ts";
import type { RawElement, Rect, WindowInfo } from "../core/types.ts";

/**
 * A row being named keeps its name in the field that is open for it: the row itself then has none,
 * and a plan waiting for it by name waits in vain.
 */
export async function openNameField(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  elements: RawElement[],
  /** Also when the row looks as usual: some apps leave the field in it. */
  anyRow: boolean,
): Promise<{ name?: string } | undefined> {
  const { driver } = ctx;
  if (!driver.focusedInput) return undefined;
  const rows = elements.filter((e) => e.selected && e.frame && /^AX(?:Row|Cell)$/.test(e.role));
  if (!rows.length || !(anyRow || rows.some((row) => nameless(row, elements)))) return undefined;
  const focus = await (
    driver.focusedValue?.(window, call.signal) ?? driver.focusedInput(window.pid, call.signal)
  ).catch(() => null);
  call.signal.throwIfAborted();
  // What has the keyboard decides, never the look of the row.
  if (!focus || focus.secure || focus.role !== "AXTextField") return undefined;
  // A sheet opens over the list, and its field can lie right on a selected row: only a list in that
  // same sheet can be naming something there.
  const sheet = elements.findLast(
    (e) => SHEET.test(e.role) && e.frame && holds(e.frame, focus.frame),
  );
  const naming = rows.filter((row) => !sheet || isIn(row, sheet, elements));
  if (!naming.some((row) => row.frame && holds(row.frame, focus.frame))) return undefined;
  const name = focus.editing?.name ?? ("value" in focus ? focus.value : undefined);
  return name === undefined ? {} : { name };
}

/** A cell that says nothing, neither itself nor in a text inside it. */
const nameless = (cell: RawElement, elements: RawElement[]) =>
  cell.role === "AXCell" &&
  !cell.label &&
  !cell.value &&
  !elements.some(
    (e) => e.parentIndex === cell.index && /^AX(?:TextField|StaticText)$/.test(e.role),
  );

const SHEET = /^AX(?:Sheet|Dialog|SystemDialog|Popover)$/;

function isIn(row: RawElement, sheet: RawElement, elements: RawElement[]) {
  const byIndex = new Map(elements.map((e) => [e.index, e]));
  let at: RawElement | undefined = row;
  for (let i = 0; at && i < 64; i++) {
    if (at.index === sheet.index) return true;
    at = at.parentIndex === undefined ? undefined : byIndex.get(at.parentIndex);
  }
  return false;
}

const holds = (row: Rect, field: Rect) => {
  const x = field.x + field.width / 2;
  const y = field.y + field.height / 2;
  return x >= row.x && y >= row.y && x <= row.x + row.width && y <= row.y + row.height;
};

/** Whether what has the keyboard is a text being edited, and not a list or a page. */
export async function textHasKeyboard(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const focus = await ctx.driver.focusedInput?.(window.pid, call.signal).catch(() => null);
  call.signal.throwIfAborted();
  return (
    !!focus && !focus.secure && /^AX(?:TextField|TextArea|SearchField|ComboBox)$/.test(focus.role)
  );
}
