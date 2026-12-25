import type { Call, ServiceContext } from "../core/context.ts";
import { windowKey } from "../core/context.ts";
import { ComputerError } from "../core/errors.ts";
import type { Point, RawElement, Rect, WindowInfo } from "../core/types.ts";
import { ownerOf } from "./field-guard.ts";
import { isSecureElement, ownLabel } from "./tree.ts";

/** What a read keeps of each element, to tell afterwards which part of a window a wheel moved. */
export interface ViewPart {
  index: number;
  parent?: number;
  role: string;
  /** Its label, or what a plain text says; never what a field holds. */
  name?: string;
  frame?: Rect;
  /** A vertical scroll bar's place, 0 to 1. */
  bar?: number;
}

/** Which part of the window a wheel step moved, in points; down is positive. */
export interface ScrolledPart {
  role: string;
  name?: string;
  /** How far the content of the part under the pointer moved in it. */
  inside: number;
  /** How far the part itself moved with what is around it: the page, not the list. */
  around: number;
  end?: "top" | "bottom";
}

interface Turned {
  /** A wheel step went out and the view after it has not been read. */
  sent?: { at: Point; down: boolean; before: readonly ViewPart[]; when: number };
  /** Parts seen to scroll by themselves: a frame that content sticks out of may be no such part. */
  own: Set<string>;
  /** The part that this conversation scrolled to its end last. */
  ended?: { path: string; down: boolean };
  /** Parts a step was held back on once. The same step again is meant, and goes out. */
  told: Set<string>;
}
export type ScrollLog = Map<string, Turned>;

const AREA = /^AXScrollArea$/;
const LISTS = /^(?:AX(?:Table|Outline|List|Grid|Browser)|Table|DataGrid|List|Tree|list(?: box)?)$/;
/** A page. The one a window shows is its main content and no part of it. */
const WEB = /^(?:AXWebArea|Document|document web)$/;
const TEXT = /^(?:AXStaticText|Text|label|static)$/;
/** Smaller frames with content outside are buttons and lines of text, not lists. */
const LEAST = 40;
const SENT_MS = 10_000;

export function viewOf(raw: readonly RawElement[]): ViewPart[] {
  return raw.map((e) => {
    const name = isSecureElement(e)
      ? undefined
      : (ownLabel(e) ?? (TEXT.test(e.role) ? e.value : ""));
    const upright = e.role === "AXScrollBar" && !!e.frame && e.frame.height > e.frame.width;
    const bar = upright && e.enabled !== false && e.value?.trim() ? Number(e.value) : Number.NaN;
    return {
      index: e.index,
      role: e.role,
      ...(e.parentIndex === undefined ? {} : { parent: e.parentIndex }),
      ...(name?.trim() ? { name: name.replace(/\s+/g, " ").trim().slice(0, 200) } : {}),
      ...(e.frame ? { frame: e.frame } : {}),
      ...(bar >= 0 && bar <= 1 ? { bar } : {}),
    };
  });
}

type Framed = ViewPart & { frame: Rect };
interface Part {
  of: Framed;
  /** Its place in the tree by role and order: it often has no name. */
  path: string;
  inside: Framed[];
  bar?: number;
  /** Scrolls by itself for certain. */
  sure: boolean;
}

/** The parts of a view that may scroll by themselves. */
function partsOf(view: readonly ViewPart[]): Part[] {
  const byIndex = new Map(view.map((e) => [e.index, e]));
  const paths = new Map<number, string>();
  const counts = new Map<string, number>();
  const inside = new Map<number, Framed[]>();
  const bars = new Map<number, number>();
  for (const e of view) {
    // Parents come first in a read; one that is missing leaves a path that matches nothing else.
    const up = e.parent === undefined ? "" : (paths.get(e.parent) ?? `?${e.parent}`);
    const same = `${up}/${e.role}`;
    const nth = counts.get(same) ?? 0;
    counts.set(same, nth + 1);
    paths.set(e.index, `${same}${nth}`);
    if (e.bar !== undefined && e.parent !== undefined) bars.set(e.parent, e.bar);
    if (!e.frame || e.role === "AXScrollBar") continue;
    let at = e.parent;
    for (let i = 0; at !== undefined && i < 64; i++) {
      const list = inside.get(at) ?? [];
      inside.set(at, list);
      list.push(e as Framed);
      at = byIndex.get(at)?.parent;
    }
  }
  return view.flatMap((e) => {
    // The window itself is not a part of it.
    if (!e.frame || e.parent === undefined || e.frame.height < LEAST) return [];
    const of = e as Framed;
    const within = inside.get(e.index) ?? [];
    const bar = bars.get(e.index);
    const sure = bar !== undefined || AREA.test(e.role);
    const { y, height } = of.frame;
    const out = (f: Rect) => f.height > 1 && (f.y >= y + height || f.y + f.height <= y);
    if (!sure && !within.some((d) => out(d.frame))) return [];
    const path = paths.get(e.index) ?? "";
    return [{ of, path, inside: within, sure, ...(bar === undefined ? {} : { bar }) }];
  });
}

const holds = (f: Rect, p: Point) =>
  p.x >= f.x && p.y >= f.y && p.x < f.x + f.width && p.y < f.y + f.height;
const contains = (outer: Part, inner: Part) => inner.path.startsWith(`${outer.path}/`);

/** The innermost part at a point, if the window has another that a wheel could move as well. */
function partAt(parts: readonly Part[], at: Point) {
  const here = parts.filter((p) => !WEB.test(p.of.role) && holds(p.of.frame, at));
  const part = here.find((p) => !here.some((other) => contains(p, other)));
  // A page inside a page has another part around it.
  if (part?.inside.some((e) => e.parent === part.of.index && WEB.test(e.role)) && here.length === 1)
    return undefined;
  return part && parts.some((p) => p !== part && !contains(part, p)) ? part : undefined;
}

/** Nothing that was read lies past that edge of the part, and its scroll bar does not deny it. */
function atEnd({ of, inside, bar }: Part, down: boolean) {
  // A scroll area whose bar was not read may hold back rows that it does not show.
  if (bar === undefined && AREA.test(of.role)) return false;
  if (bar !== undefined && (down ? bar < 0.999 : bar > 0.001)) return false;
  const { y, height } = of.frame;
  return !inside.some(
    ({ frame: f }) => f.height > 1 && (down ? f.y + f.height > y + height + 1 : f.y < y - 1),
  );
}

/** How far the content went inside its part: by name, since a list may use its rows again. */
function insideShift(before: Part, after: Part) {
  const places = ({ of, inside }: Part) => {
    const map = new Map<string, Rect | undefined>();
    for (const e of inside) {
      if (!e.name) continue;
      const key = `${e.role} ${e.name}`;
      // The same name twice says nothing about either.
      map.set(key, map.has(key) ? undefined : { ...e.frame, y: e.frame.y - of.frame.y });
    }
    return map;
  };
  const now = places(after);
  const shifts = new Map<number, number>();
  let all = 0;
  for (const [key, was] of places(before)) {
    const is = now.get(key);
    if (!was || !is || Math.abs(was.height - is.height) > 1) continue;
    all++;
    const by = Math.round(was.y - is.y);
    shifts.set(by, (shifts.get(by) ?? 0) + 1);
  }
  const most = [...shifts].sort((a, b) => b[1] - a[1])[0];
  return most && most[1] * 2 > all ? most[0] : undefined;
}

function logOf(ctx: ServiceContext, call: Call, window: WindowInfo): Turned {
  ctx.scrolls ??= new Map();
  const key = `${windowKey(window)} ${ownerOf(call)}`;
  const log = ctx.scrolls.get(key) ?? { own: new Set<string>(), told: new Set<string>() };
  ctx.scrolls.delete(key);
  ctx.scrolls.set(key, log);
  while (ctx.scrolls.size > 16) ctx.scrolls.delete(ctx.scrolls.keys().next().value as string);
  return log;
}

const viewNow = (ctx: ServiceContext, call: Call, window: WindowInfo) => {
  const read = ctx.elements.get(windowKey(window));
  return read?.grantKey === call.grantKey ? read.view : undefined;
};

/**
 * A wheel step over a list that this conversation has just scrolled to its end would turn the page
 * around it instead, and a model took that for the list going on. Held back once per part, after a
 * fresh read: who means the page aims beside the list, or sends the step again.
 */
export async function assertPartGoesOn(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  at: Point,
  dx: number,
  dy: number,
  read: () => Promise<unknown>,
) {
  if (!dy || Math.abs(dx) > Math.abs(dy)) return;
  const log = logOf(ctx, call, window);
  const { ended } = log;
  if (!ended || ended.down !== dy > 0 || log.told.has(ended.path)) return;
  const still = () => {
    const view = viewNow(ctx, call, window);
    const part = view && partAt(partsOf(view), at);
    return part?.path === ended.path && atEnd(part, ended.down);
  };
  if (!still()) return;
  await read();
  call.signal.throwIfAborted();
  if (!still()) return;
  log.told.add(ended.path);
  throw new ComputerError("unsupported", ended.down ? "scroll_part_at_end" : "scroll_part_at_top");
}

/** Keeps the view a wheel step starts from. */
export function noteScroll(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  at: Point,
  dx: number,
  dy: number,
) {
  const log = logOf(ctx, call, window);
  const before = viewNow(ctx, call, window);
  delete log.sent;
  if (before && dy && Math.abs(dx) <= Math.abs(dy))
    log.sent = { at, down: dy > 0, before, when: performance.now() };
}

/**
 * What the last wheel step moved, from the views before and after it. Undefined where the window
 * scrolls in one piece or the two views cannot be compared: then nothing is said about parts.
 * `whole`: nothing was cut off this read. `goesOn`: the window says itself that more is to come.
 */
export function scrolledPart(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  view: readonly ViewPart[],
  whole: boolean,
  goesOn: () => boolean,
): ScrolledPart | undefined {
  if (!ctx.scrolls?.has(`${windowKey(window)} ${ownerOf(call)}`)) return undefined;
  const log = logOf(ctx, call, window);
  const { sent } = log;
  delete log.sent;
  if (!sent || performance.now() - sent.when > SENT_MS) return undefined;
  const before = partAt(partsOf(sent.before), sent.at);
  if (!before) return undefined;
  const { path, of } = before;
  // At its end or its top nothing may stick out any more, so it is looked up by its place.
  const after = partsOf(view).find((p) => p.path === path);
  if (!after) return undefined;
  const now = after.of.frame;
  if (Math.abs(now.width - of.frame.width) > 1 || Math.abs(now.height - of.frame.height) > 1)
    return undefined;
  const inside = insideShift(before, after);
  if (inside === undefined) return undefined;
  const around = Math.round(of.frame.y - now.y);
  if (inside) {
    log.own.add(path);
    log.told.delete(path);
  }
  const known = before.sure || log.own.has(path);
  // Content that sticks out of a plain group is common, and such a group moves with its page.
  if (!known && !LISTS.test(of.role)) return undefined;
  const end = known && whole && atEnd(after, sent.down) && !(sent.down && goesOn());
  if (end && log.own.has(path)) log.ended = { path, down: sent.down };
  else delete log.ended;
  return {
    role: of.role.slice(0, 80),
    ...(of.name ? { name: of.name.slice(0, 80) } : {}),
    inside,
    around,
    ...(end ? { end: sent.down ? ("bottom" as const) : ("top" as const) } : {}),
  };
}
