import { type Call, type ServiceContext, type WindowFacts, windowKey } from "../core/context.ts";
import { ComputerError, notDelivered } from "../core/errors.ts";
import type { Point, WindowInfo } from "../core/types.ts";
import { type Frame, inside, toPixel } from "./frames.ts";
import { movedInList, verifyAtActionTime } from "./reidentify.ts";
import { near, TEXT_ROLE } from "./secure-input.ts";
import type { ElementFacts } from "./tree.ts";
import { DEFAULT_TREE_LIMITS, readWindow } from "./tree-read.ts";

/**
 * A point names what the picture showed there. A page can move after it was taken (a banner comes
 * up, an image loads, a list gains a row), and the click then lands on the neighbour. So the thing
 * under the point has to be there still in a read taken right before; if it is not, nothing is
 * sent, and the answer says where it went.
 */
export interface Shown {
  facts: Map<string, ElementFacts>;
  limits: WindowFacts["limits"];
  /** When that read began. */
  at: number;
  /** It was still under way when the picture was asked for. */
  during?: boolean;
}

/** How long before a picture was asked for a read may have ended to say what is on it. */
const SAME_VIEW_MS = 300;
const CONTROL =
  /button|link|menu ?item|check ?box|radio|pop ?up|combo|tab$|tab ?item|text ?(?:field|area|box)|^edit$|^entry$/i;
const THING = /row$|cell|list ?item|tree ?item|data ?item|image|heading|static|^label$|^text$/i;

export const clock = (ctx: ServiceContext) => (ctx.now ?? Date.now)();

/**
 * What the last read showed, if nothing was done since and it ended right before the picture was
 * asked for. An older one says nothing: the window may have changed by itself, and a click on what
 * the picture does show would be refused.
 */
export function shownNow(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  asked: number,
): Shown | undefined {
  const last = ctx.elements.get(windowKey(window));
  if (last?.at === undefined || last.ended === undefined) return undefined;
  if (last.grantKey !== call.grantKey || last.at < (ctx.steppedAt ?? 0)) return undefined;
  if (asked - last.ended > SAME_VIEW_MS) return undefined;
  const { facts, limits, at } = last;
  return { facts, limits, at, during: last.ended >= asked };
}

interface Entry {
  token: string;
  facts: ElementFacts;
}

const holds = ({ frame: f }: ElementFacts, at: Point) =>
  !!f && at.x >= f.x && at.y >= f.y && at.x < f.x + f.width && at.y < f.y + f.height;

/** The control with a name under a point, or else the smallest other thing with one. */
function under(facts: Map<string, ElementFacts>, at: Point): Entry | undefined {
  const size = ({ facts: { frame } }: Entry) => (frame ? frame.width * frame.height : 0);
  const here = [...facts]
    .map(([token, f]) => ({ token, facts: f }))
    .filter(({ facts: f }) => !!f.label?.trim() && holds(f, at))
    .sort((a, b) => size(a) - size(b));
  return (
    here.find(({ facts: f }) => CONTROL.test(f.role)) ??
    here.find(({ facts: f }) => THING.test(f.role))
  );
}

const alike = (a: ElementFacts, b: ElementFacts) =>
  a.role === b.role && a.label?.trim() === b.label?.trim();
const placed = (a: ElementFacts, b: ElementFacts) =>
  !!a.frame && !!b.frame && near(a.frame, b.frame);

/** "Inbox 3" became "Inbox 4" where it was, and nothing else is called like it but for the number. */
function counted(was: ElementFacts, now: ElementFacts, facts: Map<string, ElementFacts>) {
  const bare = (f: ElementFacts) => f.label?.replace(/\d+/g, "").trim();
  const name = bare(was);
  if (!name || was.role !== now.role || !placed(was, now) || bare(now) !== name) return false;
  return [...facts.values()].filter((f) => f.role === was.role && bare(f) === name).length === 1;
}

/** The list was filled with other rows: a button of the same name now belongs to another entry. */
const refilled = (was: ElementFacts, now: ElementFacts) =>
  !!was.row && !!now.row && !now.row.rows.some((name) => was.row?.rows.includes(name));

function verdict(
  was: ElementFacts,
  at: Point,
  facts: Map<string, ElementFacts>,
  whole: boolean,
): "there" | "other" | Entry {
  const here = under(facts, at);
  const found = movedInList(was, facts) ?? verifyAtActionTime(was, facts);
  if (found?.facts.frame) {
    if (!holds(found.facts, at)) return found;
    // Something that came up over it takes the click.
    const over =
      here &&
      here.token !== found.token &&
      CONTROL.test(here.facts.role) &&
      !alike(here.facts, was);
    return over || refilled(was, found.facts) ? "other" : "there";
  }
  if (here && alike(here.facts, was))
    return placed(here.facts, was) && !refilled(was, here.facts) ? "there" : "other";
  if (here && counted(was, here.facts, facts)) return "there";
  // A field may be called by what it holds.
  if (TEXT_ROLE.test(was.role))
    for (const f of facts.values()) if (f.role === was.role && placed(f, was)) return "there";
  return here || whole ? "other" : "there";
}

/**
 * Whether the window was read after the picture: a plan's drag takes its points from that read. It
 * then says what the points mean, also when the same drag is sent again in the foreground. For a
 * click the picture still decides.
 */
export function readSince(ctx: ServiceContext, call: Call, window: WindowInfo, frame: Frame) {
  const last = ctx.elements.get(windowKey(window));
  if (last?.at === undefined || last.grantKey !== call.grantKey) return false;
  if (last.at <= frame.at || last.at < (ctx.steppedAt ?? 0)) return false;
  const { facts, limits, at } = last;
  frame.dragged = { window: windowKey(window), shown: { facts, limits, at, during: true } };
  return true;
}

/** Refuses a click or drag whose point no longer meets what the picture showed there. */
export async function assertStillThere(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  frame: Frame,
  points: readonly (Point | undefined)[],
  dragging: boolean,
) {
  const by: Pick<Frame, "shown" | "told"> =
    dragging && frame.dragged?.window === windowKey(window) ? frame.dragged : frame;
  const { shown, told } = by;
  if (!shown) return;
  const meant = points.flatMap((at) => {
    if (!at) return [];
    const again = told && Math.hypot(at.x - told.at.x, at.y - told.at.y) <= 4;
    const was = again ? told.facts : under(shown.facts, at)?.facts;
    return was ? [{ at, was }] : [];
  });
  if (!meant.length) return;
  let read: Awaited<ReturnType<typeof readWindow>>;
  try {
    // With the values, which tell the rows of a list apart.
    read = await readWindow(ctx, call, window, shown.limits ?? DEFAULT_TREE_LIMITS, undefined, {
      freshScan: true,
    });
  } catch (error) {
    call.signal.throwIfAborted();
    // A window that cannot be read is judged as it was before.
    if (error instanceof ComputerError) return;
    throw error;
  }
  const { facts } = read.mapped;
  for (const { at, was } of meant) {
    const now = verdict(was, at, facts, !read.raw.truncated || !!read.raw.whole);
    if (now === "there") continue;
    // A read from before the picture may have shown something else than the picture there: then
    // the place it has now is no answer to what was meant.
    const box = now === "other" || !shown.during ? undefined : now.facts.frame;
    if (now !== "other" && box) {
      const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const pixel = toPixel(frame, to);
      if (inside(frame, pixel) && under(facts, to)?.token === now.token) {
        by.told = { at: to, facts: now.facts };
        throw notDelivered("target_moved", `point_moved_to_${pixel.x}_${pixel.y}`);
      }
    }
    throw notDelivered("target_moved", "point_meets_other");
  }
}
