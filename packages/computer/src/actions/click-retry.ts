import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import { notDelivered } from "../core/errors.ts";
import type { Point, WindowInfo } from "../core/types.ts";
import type { ElementFacts } from "./tree.ts";

/**
 * One foreground click where a background click seems to have reached nothing. A page can ignore
 * a background click that the OS reports as delivered, and nothing tells the two apart for
 * certain, so Pi Bot never clicks again by itself: the model asks, after looking at the window,
 * and gets it once per place. A second click on "Buy" is worse than a missing one.
 */

export interface ClickLog {
  runId: string;
  last?: SentClick;
  spent: SentClick[];
}
interface SentClick {
  window: string;
  at: Point;
  label?: string;
  /** It landed on a file in a list, where one click selects and does nothing else. */
  selects?: boolean;
}

const RUNS = 16;
/** How far apart two clicks on the same thing may be, in points. */
const SAME_PLACE = 16;

/** Labels of buttons whose second press can cost something. An unknown label counts as one. */
const CONSEQUENCE =
  /buy|pay|purchase|order|checkout|submit|send|post|publish|delete|remove|erase|confirm|approve|transfer|book|sign|agree|购买|付款|支付|下单|结算|提交|发送|发布|删除|移除|清空|确认|确定|批准|同意|转账|预订|报名|签/i;

function logOf(ctx: ServiceContext, call: Call): ClickLog {
  ctx.clicks ??= new Map();
  const { runId } = call.scope;
  let log = ctx.clicks.get(runId);
  if (!log) {
    log = { runId, spent: [] };
    ctx.clicks.set(runId, log);
    while (ctx.clicks.size > RUNS) ctx.clicks.delete(ctx.clicks.keys().next().value as string);
  }
  return log;
}

const samePlace = (a: SentClick, b: SentClick) =>
  a.window === b.window &&
  Math.abs(a.at.x - b.at.x) <= SAME_PLACE &&
  Math.abs(a.at.y - b.at.y) <= SAME_PLACE;

/** What the last read of the window names at the point: the smallest pressable element there. */
export function labelAt(ctx: ServiceContext, window: WindowInfo, at: Point): string | undefined {
  let best: { label: string; area: number } | undefined;
  for (const facts of ctx.elements.get(windowKey(window))?.facts.values() ?? []) {
    const f = facts.frame;
    if (!f || !pressable(facts) || !facts.label?.trim()) continue;
    if (at.x < f.x || at.y < f.y || at.x >= f.x + f.width || at.y >= f.y + f.height) continue;
    const area = f.width * f.height;
    if (!best || area < best.area) best = { label: facts.label, area };
  }
  return best?.label;
}
const pressable = (facts: ElementFacts) =>
  /button|link|menuitem|tab$|checkbox|check box/i.test(facts.role);

/**
 * Whether a click at the point can only put the cursor into an app's own text: the smallest thing
 * there is a text area, no button, link or menu is, and it is no web page. Asked of a read taken
 * right now; clicking such a place twice costs nothing, so it needs no look by the model first.
 */
export function onlyPlacesCursor(facts: Map<string, ElementFacts>, at: Point): boolean {
  const here = [...facts.values()].filter(({ frame: f }) => {
    return !!f && at.x >= f.x && at.y >= f.y && at.x < f.x + f.width && at.y < f.y + f.height;
  });
  if (here.some((f) => pressable(f) || f.secure || /menu|web ?area/i.test(f.role))) return false;
  const size = (f: ElementFacts) => (f.frame ? f.frame.width * f.frame.height : 0);
  const [on] = here.sort((a, b) => size(a) - size(b));
  return (
    !!on?.chain && /^AXTextArea$/.test(on.role) && !on.chain.some((up) => /web ?area/i.test(up))
  );
}

/** A background click or press went out. */
export function noteClick(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  at: Point,
  label: string | undefined,
  selects = false,
) {
  logOf(ctx, call).last = {
    window: windowKey(window),
    at,
    ...(label?.trim() ? { label } : {}),
    ...(selects ? { selects } : {}),
  };
}

/** The foreground click went out, or may have: the place has had its one. */
export function spendRetry(ctx: ServiceContext, call: Call, window: WindowInfo, at: Point) {
  const log = logOf(ctx, call);
  log.spent.push({
    window: windowKey(window),
    at,
    ...(log.last?.label ? { label: log.last.label } : {}),
  });
}

/**
 * Refuses a foreground click that is not the one retry of the last background click there.
 * `freshRead`: the model has read the window or taken a screenshot since that click, not only
 * been given the view attached to it.
 */
export function assertRetry(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  at: Point,
  freshRead: boolean,
) {
  const { last, spent } = logOf(ctx, call);
  const here = { window: windowKey(window), at };
  if (!last || !samePlace(last, here))
    throw notDelivered("unsupported", "foreground_click_needs_background_click_first");
  if (spent.some((click) => samePlace(click, here) && click.label === last.label))
    throw notDelivered("unsupported", "foreground_click_already_used");
  // Selecting the same file twice costs nothing, so it needs no look first.
  if (!freshRead && !last.selects && (last.label === undefined || CONSEQUENCE.test(last.label)))
    throw notDelivered("unsupported", "foreground_click_read_again_first");
}
