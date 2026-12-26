import { setTimeout } from "node:timers/promises";
import type { HostCall } from "@pibot/brain/kit";
import { COMPUTER_CLOSING } from "@pibot/brain/kit";
import type {
  ComputerElement,
  HostComputerMethods,
  ImageContent,
  Result,
} from "@pibot/computer-use-contract/full";
import { sameAppId } from "@pibot/computer-use-contract/full";
import {
  type AppDialog,
  alertButtons,
  coveredText,
  dialogNews,
  endsText,
  incomplete,
  isPanel,
  noteAlertButtons,
  ownWindow,
  treeText,
  untrusted,
} from "./computer-text.ts";
import { draggedTo, keepPicture, namedPlaces, pictureFrom, pictureOf } from "./picture-places.ts";
import { itemsChanged } from "./plan-closing.ts";
import { DIALOG_LINE, isEntry, selectedWith } from "./plan-target.ts";

type TreeResult = Result<typeof HostComputerMethods, "host.computer.uiTree">;

/**
 * The view returned with a successful action, so the model does not spend a round trip on
 * ui_tree or screenshot just to see what its step did. It comes in the kind the model last used
 * for that app: a tree diff after ui_tree, a fresh screenshot after screenshot.
 *
 * Settle rule, measured on Safari and TextEdit through the host service: a read right after the
 * action and one 100 ms later agreed for every press, setValue and keys sample (2 reads,
 * ~135-150 ms in all). Script-driven changes that land later (250-700 ms) and page loads (~1.1 s)
 * show as "unchanged"; the text says when the check was made so the model can read again then.
 */
export const OBSERVE_SETTLE = { intervalMs: 100, budgetMs: 1200 };

// How long a page that started loading, and a link whose page has not shown up yet, are read again.
const LOAD = { intervalMs: 200, budgetMs: 3000, linkMs: 1500 };

/** What ui_tree reads when the model gives no maxNodes. */
const VIEW_NODES = 200;
/** What it reads of a window of the app's own controls that did not fit into that. */
const WIDE_VIEW_NODES = 600;

/** A diff past this is no cheaper than the tree: say how much changed and point to ui_tree. */
const DIFF_LINES = 60;
const DIFF_CHARS = 4000;
/** A new page replaces the read the model would do next, so it gets about what that read costs. */
const PAGE_CHARS = 9000;

type Baseline =
  | {
      kind: "tree";
      /** What the model asked ui_tree for, so the next read covers the same part of the window. */
      window?: string;
      depth?: number;
      filter?: string;
      maxNodes?: number;
      windowId: string;
      lines: string[];
    }
  | { kind: "shot"; window?: string };

// Per run (the context object lives as long as the run), per app id.
const baselines = new WeakMap<object, Map<string, Baseline>>();

function forRun(context: object) {
  let map = baselines.get(context);
  if (!map) {
    map = new Map();
    baselines.set(context, map);
  }
  return map;
}

const appKey = (app: string) => app.toLowerCase();

export const WEB_ROLE = /^(?:AXWebArea|Document|document web)$/;
// Per run: ids the model was shown, with whether each sits in a web page (bounded, newest last).
const shownElements = new WeakMap<object, Map<string, ShownElement>>();
export interface ShownElement {
  role: string;
  name?: string;
  web: boolean;
  /** A button of an alert that is a window of its own: the window it is in. */
  window?: string;
  /** The window it was read in. */
  seenIn?: string;
}

/** Marks which elements of a read (given in tree order) are inside a web page. */
export function webElements(elements: readonly ComputerElement[]): Set<string> {
  const web = new Set<string>();
  let depth: number | undefined;
  for (const e of elements) {
    if (depth !== undefined && e.depth <= depth) depth = undefined;
    if (depth !== undefined) web.add(e.id);
    else if (WEB_ROLE.test(e.role)) depth = e.depth;
  }
  return web;
}

/** One bot in one conversation; undefined for a run outside a conversation. */
type Shown = { botId?: string; conversationId?: string };
const chatOf = ({ botId, conversationId }: Shown) =>
  botId && conversationId ? `${botId}\n${conversationId}` : undefined;

/** What a conversation was last shown, for its next message; never on disk. */
interface LastShown {
  elements: Map<string, ShownElement>;
  /** The window last read whole. */
  window?: { app: string; id: string; at: number };
}
const CHATS = 16;
const LAST_IDS = 2000;
const lastShown = new Map<string, LastShown>();

function lastOf(chat: string) {
  const held: LastShown = lastShown.get(chat) ?? { elements: new Map() };
  // Last in the map again: the conversation in use is never the one dropped.
  lastShown.delete(chat);
  lastShown.set(chat, held);
  while (lastShown.size > CHATS) lastShown.delete(lastShown.keys().next().value as string);
  return held;
}

/** The window this conversation last worked in, if that was not long ago. */
export function lastWindow(context: Shown, within: number) {
  const chat = chatOf(context);
  const window = chat ? lastShown.get(chat)?.window : undefined;
  return window && performance.now() - window.at < within ? window : undefined;
}

/**
 * What the model was last shown under this id, in this run or for an earlier message: it may use
 * such an id again, and the host decides whether it still leads to the same element.
 */
export function shownElement(context: Shown, id: string) {
  const chat = chatOf(context);
  return (
    shownElements.get(context)?.get(id) ??
    (chat ? lastShown.get(chat)?.elements.get(id) : undefined)
  );
}

/** Whether this run itself was shown the id: only such an id comes back in a later read. */
export const shownInRun = (context: Shown, id: string) =>
  shownElements.get(context)?.has(id) === true;

function rememberShown(
  context: Shown,
  elements: readonly ComputerElement[],
  seenIn: string,
  web = webElements(elements),
  window?: string,
) {
  let map = shownElements.get(context);
  if (!map) {
    map = new Map();
    shownElements.set(context, map);
  }
  const chat = chatOf(context);
  const last = chat ? lastOf(chat).elements : undefined;
  for (const e of elements) {
    const at = window ?? map.get(e.id)?.window;
    const shown = {
      role: e.role,
      ...(e.name ? { name: e.name } : {}),
      web: web.has(e.id),
      seenIn,
      ...(at ? { window: at } : {}),
    };
    for (const held of last ? [map, last] : [map]) {
      held.delete(e.id);
      held.set(e.id, shown);
    }
  }
  for (const id of last?.keys() ?? []) {
    if (!last || last.size <= LAST_IDS) break;
    last.delete(id);
  }
  for (const id of map.keys()) {
    if (map.size <= 6000) break;
    map.delete(id);
  }
}

/** An alert is small; one that is not is read by the model itself. */
export const ALERT_NODES = 200;
const PRESSED = /^(?:AX)?(?:Button|push button)$/i;
/**
 * Looks up the buttons of alerts the model is about to be told of, so that it can press one at
 * once. A read of its own, once per alert: the alert is another window than the one just read.
 */
export async function readAlertButtons(
  options: {
    context: Shown;
    host: HostCall<typeof HostComputerMethods>;
    token: string;
    app: string;
    /** The window just read. */
    from: string;
    signal: AbortSignal;
    elements: Map<string, string>;
  },
  dialogs: readonly AppDialog[],
) {
  const { context, host, token, app, from, signal, elements } = options;
  const unread = dialogs.filter(
    (d) =>
      d.window &&
      d.window !== from &&
      d.buttons.length > 0 &&
      !isPanel(d) &&
      !alertButtons(context, d),
  );
  for (const { window, buttons } of unread.slice(0, 2)) {
    if (!window || signal.aborted) return;
    const seen = await host
      .call(
        "host.computer.uiTree",
        {
          token,
          app,
          window,
          maxNodes: ALERT_NODES,
          settle: { intervalMs: 50, budgetMs: 0 },
        },
        signal,
      )
      .catch(() => undefined);
    // A panel hanging on a window is answered with that window.
    if (!seen?.ok || seen.window.id !== window || incomplete(seen)) continue;
    const found = seen.elements.flatMap((e) => {
      const name = (e.name ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
      return PRESSED.test(e.role) && buttons.includes(name) ? [{ e, name }] : [];
    });
    rememberShown(
      context,
      found.map(({ e }) => e),
      window,
      webElements(seen.elements),
      window,
    );
    for (const { e, name } of found) elements.set(e.id, `${e.role} ${name}`);
    noteAlertButtons(
      context,
      window,
      found.map(({ e, name }) => ({ id: e.id, name })),
    );
  }
}

// Per run, the apps the model has looked at itself since its last action there. The view attached
// to an action does not count: a click that needs a second look needs a look taken for it.
const looked = new WeakMap<object, Set<string>>();

export function noteLook(context: object, app: string, fresh: boolean) {
  let apps = looked.get(context);
  if (!apps) {
    apps = new Set();
    looked.set(context, apps);
  }
  if (fresh) apps.add(appKey(app));
  else apps.delete(appKey(app));
}
export const hasLooked = (context: object, app: string) =>
  looked.get(context)?.has(appKey(app)) === true;

/** Element lines without the per-read ids, which change on every read. */
const lineKey = (line: string) => line.replace(/ \[id=[^\]]*\]/, "");
const withoutBounds = (line: string) => lineKey(line).replace(/ bounds=\S+$/, "");
const withoutValue = (line: string) => line.replace(/ value="(?:[^"\\]|\\.)*"/, "");

/** The last filtered read of an app: how the model found the item it presses next in a large window. */
interface Found {
  filter: string;
  maxNodes?: number;
  windowId: string;
  lines: string[];
}
const lookups = new WeakMap<object, Map<string, Found>>();
/** How long the item is watched for a change, and how many lines of it are shown. */
const FOUND_MS = 600;
const FOUND_LINES = 20;

// Per run: whether the last look without a window named showed further windows, the newest last.
const several = new WeakMap<object, Map<string, boolean>>();
/**
 * Whether a step that names no window could be meant for another one than it would reach. `idOf`
 * gives the app behind a name: one look may have called it "Notes" and the next step its id.
 */
export const severalWindows = (context: object, app: string, idOf: (app: string) => string) =>
  [...(several.get(context) ?? [])].findLast(([name]) => sameAppId(idOf(name), idOf(app)))?.[1] ===
  true;

/** What the model was shown of a window: its last whole view, and a search in it since. */
export interface ShownRead {
  windowId: string;
  title: string;
  filter?: string;
  elements: readonly ComputerElement[];
}
const shownReads = new WeakMap<object, Map<string, readonly ShownRead[]>>();
/** By app, as it is now: a plan compares with what it was written from, whatever is read later. */
export const readsShown = (context: object) => new Map(shownReads.get(context) ?? []);

/** The window of a view: by id, or by what the model called it when the picture says no more. */
export interface Viewed {
  title?: string;
  id?: string;
  named?: string;
}
// Per run: the window of the last view of each app, the newest last, and every window that was
// viewed or listed beside one; `listed`: the apps of which all windows were listed.
const views = new WeakMap<
  object,
  { last: Map<string, Viewed>; ids: Set<string>; listed: Set<string> }
>();
/** Whether a read says which windows the app has: one that names its window does not, a long list is cut. */
export const listsWindows = (
  seen: Extract<TreeResult, { ok: true }>,
  asked: string | undefined,
): boolean => asked === undefined && (seen.otherWindows?.length ?? 0) < 20;
function noteViewed(
  context: object,
  app: string,
  view: Viewed,
  seen?: Extract<TreeResult, { ok: true }>,
  asked?: string,
) {
  const all = views.get(context) ?? {
    last: new Map<string, Viewed>(),
    ids: new Set<string>(),
    listed: new Set<string>(),
  };
  views.set(context, all);
  // Set anew: the newest last, since one app can be read under two names.
  all.last.delete(appKey(app));
  all.last.set(appKey(app), view);
  if (view.id !== undefined) all.ids.add(view.id);
  for (const { id } of seen?.otherWindows ?? []) all.ids.add(id);
  if (seen && listsWindows(seen, asked)) all.listed.add(appKey(app));
}
/** Whether this run ever got all windows of the app: else one it was not shown may be an old one. */
export const windowsListed = (context: object, isApp: (name: string) => boolean) =>
  [...(views.get(context)?.listed ?? [])].some(isApp);
/** The window the model looked at last in the app `isApp` accepts, whichever name it used. */
export const viewedLast = (context: object, isApp: (name: string) => boolean) =>
  [...(views.get(context)?.last ?? [])].findLast(([name]) => isApp(name))?.[1];
export const wasThere = (context: object, windowId: string) =>
  views.get(context)?.ids.has(windowId) === true;

/** The names the last steps of a run typed or set, to tell a list entry that got one of them. */
const typed = new WeakMap<object, string[]>();
export function noteTyped(context: object, text: string | undefined) {
  const name = text?.trim();
  if (!name || name.length > 255 || /[\n\r]/.test(name)) return;
  typed.set(context, [...(typed.get(context) ?? []).filter((one) => one !== name), name].slice(-8));
}

const withoutType = (name: string) => name.normalize("NFC").replace(/(.)\.[a-z0-9]{1,10}$/i, "$1");
/**
 * An entry of the list has a name this run typed: which name went with it, as both reads show it.
 * Told because "the other file is untouched" was said of the very file that had been renamed.
 */
function renamedText(
  context: object,
  app: string,
  base: Extract<Baseline, { kind: "tree" }>,
  tree: Extract<TreeResult, { ok: true }>,
  zh: boolean,
) {
  const names = new Set((typed.get(context) ?? []).map(withoutType));
  if (!names.size || base.filter || base.windowId !== tree.window.id) return "";
  // Another folder in the same window has other names, and nothing was renamed.
  const shown = shownReads
    .get(context)
    ?.get(appKey(app))
    ?.find((one) => !one.filter);
  if (shown?.windowId !== tree.window.id || shown.title !== tree.window.title) return "";
  const lines = treeText(tree.elements).split("\n");
  const changed = itemsChanged(base.lines, lines);
  if (!changed) return "";
  const { went, came, still } = changed;
  const now = came.find((name) => names.has(withoutType(name)));
  if (now === undefined || (!went.length && !incomplete(tree))) return "";
  const [was, another] = went;
  const to = JSON.stringify(now);
  // Another entry of the old name is still there: nobody can tell which one was renamed.
  if (was && !another && came.length === 1 && !incomplete(tree) && !still.has(was)) {
    const from = JSON.stringify(was);
    return zh
      ? `\n列表里的名字变了：${from} → ${to}（操作前后读到的）。原来叫 ${from} 的那一项现在叫 ${to}；如果要改的不是它，就是改错了`
      : `\nA name in the list changed: ${from} → ${to} (as read before and after). The entry that was called ${from} is now called ${to}; if that is not the one to rename, the wrong one was renamed`;
  }
  const lost = went.slice(0, 5).map((name) => JSON.stringify(name));
  return zh
    ? `\n列表里多了 ${to}，但看不出它原来叫什么${lost.length ? `（不见了的名字：${lost.join("、")}）` : ""}。先读列表，再说改的是哪一项、别的有没有变`
    : `\n${to} is new in the list, but what it was called before cannot be told${lost.length ? ` (names no longer there: ${lost.join(", ")})` : ""}. Read the list before you say which entry was renamed or that the others are unchanged`;
}

export function rememberTree(
  context: Shown,
  app: string,
  asked: { window?: string; depth?: number; filter?: string; maxNodes?: number },
  result: Extract<TreeResult, { ok: true }>,
) {
  rememberShown(context, result.elements, result.window.id);
  const { window } = result;
  noteViewed(context, app, { id: window.id, title: window.title }, result, asked.window);
  if (!asked.window) {
    const apps = several.get(context) ?? new Map<string, boolean>();
    several.set(context, apps);
    apps.delete(appKey(app));
    apps.set(appKey(app), !!result.otherWindows?.length);
  }
  const reads = shownReads.get(context) ?? new Map<string, readonly ShownRead[]>();
  shownReads.set(context, reads);
  const { id: windowId, title } = result.window;
  const read = { windowId, title, elements: result.elements };
  const wholeRead = reads.get(appKey(app))?.find((one) => one.filter === undefined);
  // Set anew: the newest last, since one app can be read under two names.
  reads.delete(appKey(app));
  reads.set(
    appKey(app),
    asked.filter ? [...(wholeRead ? [wholeRead] : []), { ...read, filter: asked.filter }] : [read],
  );
  const chat = chatOf(context);
  if (chat && !asked.filter)
    lastOf(chat).window = { app, id: result.window.id, at: performance.now() };
  // A filtered read shows matches only, and kept as the baseline its filter hid the next page:
  // B2 read with filter "2024", followed a link, and was shown an empty view because nothing on
  // the new page said 2024. The last whole read of that window stays the baseline instead.
  if (asked.filter) {
    const map = lookups.get(context) ?? new Map<string, Found>();
    lookups.set(context, map);
    map.set(appKey(app), {
      filter: asked.filter,
      ...(asked.maxNodes !== undefined ? { maxNodes: asked.maxNodes } : {}),
      windowId: result.window.id,
      lines: treeText(result.elements).split("\n"),
    });
    const whole = forRun(context).get(appKey(app));
    if (whole?.kind === "tree" && !whole.filter && whole.windowId === result.window.id) return;
  }
  if (!asked.filter) keepPlaces(context, app, placesOf(result));
  setBaseline(context, app, {
    kind: "tree",
    ...asked,
    windowId: result.window.id,
    lines: treeText(result.elements).split("\n"),
  });
}

/** `seen`: a read taken together with the picture. An older one would give a misleading distance. */
export function rememberShot(
  context: object,
  app: string,
  window: string | undefined,
  seen?: Extract<TreeResult, { ok: true }>,
) {
  keepPlaces(context, app, seen && placesOf(seen));
  // A picture of whatever was in front says nothing new about which window that is.
  if (seen)
    noteViewed(context, app, { id: seen.window.id, title: seen.window.title }, seen, window);
  else if (window) noteViewed(context, app, { named: window });
  setBaseline(context, app, { kind: "shot", ...(window ? { window } : {}) });
}

/**
 * Where everything with a name of its own was in the last view of an app, for how far a scroll
 * step moved it. By name and not by place in the tree: a list that reuses its rows shows other
 * content in the same row afterwards.
 */
interface Places {
  windowId: string;
  frames: Map<string, NonNullable<ComputerElement["bounds"]>>;
}
const places = new WeakMap<object, Map<string, Places>>();

function placesOf(tree: Extract<TreeResult, { ok: true }>): Places {
  const frames: Places["frames"] = new Map();
  const twice = new Set<string>();
  for (const e of tree.elements) {
    // A field is not named after what it holds; plain text is what it says.
    const name = e.name ?? (/^(?:AXStaticText|Text|label|static)$/.test(e.role) ? e.value : "");
    if (!name || !e.bounds || e.depth === 0) continue;
    const key = `${e.role} ${name}`;
    if (frames.has(key)) twice.add(key);
    frames.set(key, e.bounds);
  }
  for (const key of twice) frames.delete(key);
  return { windowId: tree.window.id, frames };
}

function keepPlaces(context: object, app: string, now: Places | undefined) {
  const map = places.get(context) ?? new Map<string, Places>();
  places.set(context, map);
  if (now) map.set(appKey(app), now);
  else map.delete(appKey(app));
}

/** The way most of what moved went, in points; undefined when nothing says so clearly. */
function shift(before: Places, after: Places) {
  if (before.windowId !== after.windowId) return undefined;
  const ways = new Map<string, { count: number; dx: number; dy: number }>();
  let moved = 0;
  let stayed = 0;
  for (const [key, was] of before.frames) {
    const now = after.frames.get(key);
    // Resized is not scrolled.
    if (!now || Math.abs(now.width - was.width) > 1 || Math.abs(now.height - was.height) > 1)
      continue;
    const dx = Math.round(was.x - now.x);
    const dy = Math.round(was.y - now.y);
    if (!dx && !dy) {
      stayed++;
      continue;
    }
    moved++;
    const way = `${dx},${dy}`;
    ways.set(way, { count: (ways.get(way)?.count ?? 0) + 1, dx, dy });
  }
  if (!moved) return stayed ? { dx: 0, dy: 0 } : undefined;
  const [most] = [...ways.values()].sort((a, b) => b.count - a.count);
  return most && most.count * 2 > moved ? most : undefined;
}

/**
 * How far the content is from where the view before the scroll step had it. Measured, not what a
 * wheel line is worth: that differs by app and ends with the content.
 */
function scrolledText({ dx, dy }: { dx: number; dy: number }, pixels: boolean, zh: boolean) {
  if (!dx && !dy)
    return zh
      ? "和上一次的界面相比，读到的元素都没有移动：可能已经到头，或者滚轮落在了别的区域"
      : "Compared with the view before, nothing that was read has moved: this may be the end, or the wheel went to another area";
  const unit = pixels
    ? zh
      ? "截图像素"
      : "screenshot px"
    : zh
      ? "点（和 bounds 同单位）"
      : "points (as in bounds)";
  const ways: string[] = [];
  if (dy)
    ways.push(
      zh
        ? `向${dy > 0 ? "下" : "上"} ${Math.abs(dy)} ${unit}`
        : `${Math.abs(dy)} ${unit} ${dy > 0 ? "down" : "up"}`,
    );
  if (dx)
    ways.push(
      zh
        ? `向${dx > 0 ? "右" : "左"} ${Math.abs(dx)} ${unit}`
        : `${Math.abs(dx)} ${unit} ${dx > 0 ? "right" : "left"}`,
    );
  return zh
    ? `和上一次的界面相比，实测滚动了：${ways.join("，")}。不是固定比例，到头时会更少`
    : `Compared with the view before, it scrolled ${ways.join(", ")}, as measured. This is no fixed rate, and less at the end of the content`;
}

/**
 * The same where a window has several scrolling parts: a model that turned the wheel over a list
 * at its end took the page's movement for the list's and went on.
 */
function partText(
  part: NonNullable<Extract<TreeResult, { ok: true }>["scrolled"]>,
  pixels: number | undefined,
  zh: boolean,
) {
  const scale = pixels ?? 1;
  const unit =
    pixels === undefined
      ? zh
        ? "点（和 bounds 同单位）"
        : "points (as in bounds)"
      : zh
        ? "截图像素"
        : "screenshot px";
  const way = (by: number) => {
    const far = Math.round(Math.abs(by) * scale);
    if (zh) return `向${by > 0 ? "下" : "上"} ${far} ${unit}`;
    return `${far} ${unit} ${by > 0 ? "down" : "up"}`;
  };
  const what = `${part.role}${part.name ? ` ${JSON.stringify(part.name)}` : ""}`;
  const { inside, around, end } = part;
  const lines: string[] = [];
  if (inside)
    lines.push(
      zh
        ? `实测滚动的是指针下的区域（${what}）：${way(inside)}${around ? `；它外面的页面也移动了：${way(around)}` : "；它外面的内容没有动"}`
        : `As measured, the area under the pointer (${what}) scrolled ${way(inside)}${around ? `; the page around it moved as well, ${way(around)}` : "; what is around it did not move"}`,
    );
  else if (around)
    lines.push(
      zh
        ? `注意：滚动的不是指针下的区域（${what}），它的内容没有动；移动的是它外面的页面：${way(around)}`
        : `Note: the area under the pointer (${what}) did not scroll. The page around it moved instead, ${way(around)}`,
    );
  else
    lines.push(
      zh
        ? `指针下的区域（${what}）和它外面的内容都没有移动`
        : `Neither the area under the pointer (${what}) nor what is around it moved`,
    );
  if (end === "bottom")
    lines.push(
      zh
        ? "这个区域已经到底，下面没有更多"
        : "That area is at its end, there is nothing further down in it",
    );
  if (end === "top")
    lines.push(
      zh
        ? "这个区域已经在最上面，上面没有更多"
        : "That area is at its top, there is nothing further up in it",
    );
  return lines.join(zh ? "。" : ". ");
}

/** The last view of an app as plain lines (no ids, no positions), for telling whether it reacted. */
export function viewLines(context: object, app: string): string[] | undefined {
  const base = forRun(context).get(appKey(app));
  return base?.kind === "tree" ? base.lines.map(withoutBounds) : undefined;
}

/** The last view of an app that is kept under more than one name changes under all of them. */
function setBaseline(context: object, app: string, now: Baseline) {
  const all = forRun(context);
  const before = all.get(appKey(app));
  if (before) for (const [key, kept] of all) if (kept === before) all.set(key, now);
  all.set(appKey(app), now);
}

/** From here on both names of an app stand for the same last view. */
export function oneBaseline(context: object, app: string, name: string) {
  const all = forRun(context);
  const view = all.get(appKey(app));
  if (view) all.set(appKey(name), view);
}

export function baselineOf(context: object, app: string): Baseline | undefined {
  return forRun(context).get(appKey(app));
}

/**
 * The window in which the model saw what a step is for, if it has looked at another one of the app
 * since: that is where the step acts, and what it did does not show in the one looked at last.
 */
export function actsElsewhere(context: object, app: string, seenIn: string | undefined) {
  const last = baselineOf(context, app);
  const at = last?.kind === "tree" ? last.windowId : last?.window;
  return seenIn === undefined || at === undefined || at === seenIn ? undefined : seenIn;
}

/**
 * Pairs each added line with a removed one that has the same key; returns what stays unpaired
 * and how many pairs there were.
 */
function pairOff(
  removed: string[],
  added: string[],
  key: (line: string) => string,
  accept: (line: string) => boolean = () => true,
) {
  const open = new Map<string, string[]>();
  for (const line of removed) open.set(key(line), [...(open.get(key(line)) ?? []), line]);
  let paired = 0;
  const unpaired: string[] = [];
  /** Lines that are the same thing under another id. */
  const renumbered: string[] = [];
  for (const line of added) {
    const match = accept(line) ? open.get(key(line)) : undefined;
    if (match?.length) {
      const was = match.pop() as string;
      paired++;
      if (idOf(was) !== idOf(line)) renumbered.push(line);
    } else unpaired.push(line);
  }
  return { removed: [...open.values()].flat(), added: unpaired, paired, renumbered };
}
const idOf = (line: string) => / \[id=([^\]]*)\]/.exec(line)?.[1];

/**
 * What changed between two reads of the same window, as tree lines: gone lines without their
 * (now stale) ids, new lines with the ids to act on, a count of elements that only moved, and a
 * count of text values this read could not show.
 */
export function treeChanges(before: string[], after: string[]) {
  const same = pairOff(before, after, lineKey);
  // A line that differs only in its bounds moved or resized: counted, not listed.
  const shifted = pairOff(same.removed, same.added, withoutBounds);
  // A read that reuses a password-field scan hides text values (the host's privacy rule), so a
  // line that only lost its value is unknown, not changed: on a 70-line page every static text
  // showed as changed after the first step.
  const hidden = pairOff(
    shifted.removed,
    shifted.added,
    (line) => withoutValue(withoutBounds(line)),
    (line) => !/ value="/.test(line),
  );
  return {
    added: hidden.added,
    removed: hidden.removed.map(lineKey),
    moved: shifted.paired,
    renumbered: [...same.renumbered, ...shifted.renumbered, ...hidden.renumbered],
    hidden: hidden.paired,
  };
}

const NEW_IDS = 12;
/** A field to type into is worth telling even without a name. */
const FIELD_LINE = /^\s*- (?:AXTextField|AXTextArea|AXComboBox|Edit|entry|text|text box)(?= |$)/;
/**
 * Things that are still there under another id, as the rows below a new one are. They count as
 * moved, not as new, so without this the model goes on with an id that no longer works.
 */
function newIds(lines: readonly string[], zh: boolean) {
  const named = lines.filter((line) => /^\s*- \S+ "/.test(line) || FIELD_LINE.test(line));
  if (!named.length) return "";
  const rest = named.length - NEW_IDS;
  const list = named.slice(0, NEW_IDS).map((line) => `= ${line.trimStart().slice(2)}`);
  return `\n${
    zh
      ? "还在、但 id 变了（旧 id 不要再用；写进计划时也可以直接用 target 名称）"
      : "still there under a new id (do not use the old one; in a plan the target name works as well)"
  }:\n${list.join("\n")}${rest > 0 ? (zh ? `\n… 另有 ${rest} 项` : `\n… ${rest} more`) : ""}`;
}

const WEB_AREA = /^\s*- (?:AXWebArea|Document|document web)(?= |$)/;
const indent = (line: string) => line.length - line.trimStart().length;

/**
 * The page of a window that holds this element, and the window without its other pages. A page inside
 * a page belongs to the outer one. Undefined unless the way up from the element is known in full and
 * leads through exactly one page.
 */
export function onePage(elements: ComputerElement[], elementId: string) {
  const known = new Map(elements.map((e) => [e.id, e]));
  const element = known.get(elementId);
  if (!element || known.size !== elements.length) return undefined;
  /** The outermost page around it; null when the way up breaks off. */
  const pageOf = (e: ComputerElement): ComputerElement | undefined | null => {
    let page: ComputerElement | undefined;
    let at: ComputerElement | undefined = e;
    for (let steps = 0; at; steps++) {
      if (steps > elements.length) return null;
      if (WEB_ROLE.test(at.role)) page = at;
      if (at.parent === undefined) return page;
      at = known.get(at.parent);
    }
    return null;
  };
  const page = pageOf(element);
  if (!page) return undefined;
  // What cannot be placed stays in and counts.
  const rest = elements.filter((e) => [undefined, null, page].includes(pageOf(e)));
  return { element, page, rest };
}

/** The lines of the page itself (the web area and what it holds), without the browser around it. */
function pageLines(lines: string[]) {
  const start = lines.findIndex((line) => WEB_AREA.test(line));
  if (start < 0) return [];
  const depth = indent(lines[start] as string);
  let end = start + 1;
  while (end < lines.length && indent(lines[end] as string) > depth) end++;
  return lines.slice(start, end);
}

/**
 * Whether the window shows another web page than before: the page has another name, or most of
 * what it held is gone. A page that only grew or changed a field is still the same page.
 */
function newPage(before: string[], after: string[]) {
  const was = pageLines(before);
  const now = pageLines(after);
  if (!was.length || !now.length) return false;
  const name = (line = "") => withoutValue(withoutBounds(line)).trim();
  if (name(was[0]) !== name(now[0])) return true;
  return was.length > 4 && treeChanges(was, now).removed.length > was.length / 2;
}

// The toolbar button browsers show only while a page loads (Safari, Chrome, Edge, Firefox).
const LOADING =
  /^\s*- (?:AXButton|Button|push button) "(?:Stop loading this page|Stop loading|停止载入此页面|停止加载此页|停止加载)"/;

/** Loading by the browser's own sign, or a page that is there but holds nothing yet. */
export function loading(lines: string[]) {
  return lines.some((line) => LOADING.test(line)) || pageLines(lines).length === 1;
}

/** Whole lines from the start, within the budget; how many did not fit. */
function fit(lines: string[], chars: number) {
  let used = 0;
  let count = 0;
  for (const line of lines) {
    used += line.length + 1;
    if (used > chars && count > 0) break;
    count++;
  }
  return { shown: lines.slice(0, count), rest: lines.length - count };
}

const SETTLED_ZH = "操作后界面（已稳定、完整：直接据此继续或回答，不必再读树或截图核对）";
const SETTLED_EN =
  "After this step (settled and complete: act on it or answer, no need to read or capture it again)";
/** The view after a step came to rest, is all there and shows a change. */
export const saysSettled = (view: string) => view.includes(SETTLED_ZH) || view.includes(SETTLED_EN);

/** The model-facing text for a settled read after an action, bounded in size. */
export function observationText(
  baseline: Extract<Baseline, { kind: "tree" }>,
  result: Extract<TreeResult, { ok: true }>,
  zh: boolean,
) {
  const elements: ComputerElement[] = result.elements;
  const lines = treeText(elements).split("\n");
  const when = result.settled
    ? `${result.settled.ms} ms${result.settled.stable ? "" : zh ? "，仍在变化" : ", still changing"}`
    : "";
  // Not for a canvas that is always empty in the tree: "still loading" would ask for another read.
  const still =
    loading(lines) && !loading(baseline.lines)
      ? zh
        ? "，页面仍在加载"
        : ", the page is still loading"
      : "";
  // Said only of a view that came to rest and is all there: only then is a second look wasted.
  const rests = COMPUTER_CLOSING && !!result.settled?.stable && !still && !incomplete(result);
  const headOf = (listed: boolean) =>
    rests && listed
      ? zh
        ? SETTLED_ZH
        : SETTLED_EN
      : zh
        ? `操作后界面（${when}后读取${still}）`
        : `After this step (read ${when} later${still})`;
  // The window's title as this read shows it. The host's window list is cached for a moment, so
  // after a page load its title was the previous page's ("松岭镇" over the index page's content)
  // and the model read the tree again to find out where it was (B2).
  const root = elements.find(
    (e) => e.depth === 0 && /^(?:AXWindow|Window|window|frame)$/.test(e.role),
  );
  const window = root?.name ? { ...result.window, title: root.name } : result.window;
  if (result.window.id !== baseline.windowId) {
    // Another window is in front now (a dialog, a new document): show it whole, bounded.
    const text = whole(lines, DIFF_CHARS);
    const head = headOf(fit(lines, DIFF_CHARS).rest === 0);
    return `${untrusted}\n${head}: ${zh ? "现在是另一个窗口" : "now window"} ${JSON.stringify(window)}${incomplete(result) ? (zh ? "（读取不全）" : " (truncated read)") : ""}\n${text}`;
  }
  if (newPage(baseline.lines, lines))
    return `${untrusted}\n${headOf(fit(pageLines(lines), PAGE_CHARS).rest === 0)}: ${
      zh
        ? `打开了新页面，窗口 ${JSON.stringify(window)}，页面内容如下（原页面已不在；浏览器工具栏未列出）`
        : `a new page opened in window ${JSON.stringify(window)}; its content follows (the old page is gone; the browser's toolbar is not listed)`
    }${incomplete(result) ? (zh ? "（读取不全）" : " (truncated read)") : ""}\n${whole(pageLines(lines), PAGE_CHARS)}`;
  const { added, removed, moved, hidden, renumbered } = treeChanges(baseline.lines, lines);
  const notShown = hidden
    ? zh
      ? `；${hidden} 个文本值这次读取不显示（隐私规则），不代表变化`
      : `; ${hidden} text values not shown in this read (privacy rule), not a change`
    : "";
  if (!added.length && !removed.length)
    return `${untrusted}\n${headOf(false)}: ${
      zh
        ? `界面树没有变化${moved ? `（${moved} 个元素移动或改变大小）` : ""}${notShown}。文本框里输入的值不一定显示在树里${rests ? "" : "；页面加载等较慢的变化可稍后再读"}`
        : `the tree did not change${moved ? ` (${moved} elements moved or resized)` : ""}${notShown}. Typed text may not show in the tree${rests ? "" : "; for slower changes such as a page load, read again later"}`
    }`;
  // What is there now comes first; what went away fills the room that is left. The other way
  // round, a page of removed lines pushed the new content past the cap (B2).
  const listed = [
    ...added.map((l) => `+ ${l.trimStart()}`),
    ...removed.map((l) => `- ${l.trimStart()}`),
  ];
  const { shown } = fit(listed.slice(0, DIFF_LINES), DIFF_CHARS);
  const rest = Math.max(0, added.length - shown.length);
  const gone = listed.length - shown.length - rest;
  return `${untrusted}\n${headOf(rest === 0 && !hidden)}, ${
    zh
      ? `窗口 ${JSON.stringify(window)} 有 ${removed.length} 项消失、${added.length} 项新出现或改变${moved ? `，${moved} 项移动` : ""}（+ 行的 id 可直接使用）${notShown}`
      : `window ${JSON.stringify(window)}: ${removed.length} gone, ${added.length} new or changed${moved ? `, ${moved} moved` : ""} (ids on + lines are current)${notShown}`
  }:\n${shown.join("\n")}${newIds(renumbered, zh)}${
    rest > 0
      ? `\n… ${zh ? `另有 ${rest} 项新内容没列出，用 ui_tree 读取完整窗口` : `${rest} more new lines; call ui_tree for the whole window`}`
      : gone > 0
        ? `\n… ${zh ? `另有 ${gone} 项已消失，未列出` : `${gone} more lines are gone, not listed`}`
        : ""
  }`;

  function whole(all: string[], chars: number) {
    const { shown: part, rest: left } = fit(all, chars);
    return `${part.join("\n")}${
      left > 0
        ? `\n… ${zh ? `已截断，还有 ${left} 行，用 ui_tree 读取完整窗口` : `cut short, ${left} more lines; call ui_tree for the whole window`}`
        : ""
    }`;
  }
}

/** The same window as the model last saw it, on a read that would have shown a change. */
function looksIdle(
  base: Extract<Baseline, { kind: "tree" }>,
  tree: Extract<TreeResult, { ok: true }>,
) {
  if (tree.window.id !== base.windowId || base.filter || base.depth) return false;
  if (!tree.settled?.stable || incomplete(tree) || tree.busy) return false;
  // An app that never says what is selected can have changed that without a sign.
  if (!tree.elements.some((e) => e.selected && isEntry(e.role))) return false;
  const lines = treeText(tree.elements).split("\n");
  const { added, removed, moved, hidden } = treeChanges(base.lines, lines);
  return !loading(lines) && !added.length && !removed.length && !moved && !hidden;
}

/** Whether the window still looks as the model last saw it. Leaves what is remembered as it is. */
export async function stillIdle(options: {
  context: object;
  host: HostCall<typeof HostComputerMethods>;
  token: string;
  app: string;
  signal: AbortSignal;
}) {
  const { context, host, token, app, signal } = options;
  const base = baselineOf(context, app);
  if (base?.kind !== "tree") return false;
  const tree = await host
    .call(
      "host.computer.uiTree",
      {
        token,
        app,
        window: base.windowId,
        ...(base.maxNodes !== undefined ? { maxNodes: base.maxNodes } : {}),
        settle: OBSERVE_SETTLE,
      },
      signal,
    )
    .catch(() => undefined);
  return !!tree?.ok && looksIdle(base, tree);
}

const NAMES_SHOWN = 8;
/** What is selected in the list of this entry now; nothing when the read does not say. */
function selectedText(tree: Extract<TreeResult, { ok: true }>, id: string, zh: boolean) {
  const names = selectedWith(tree.elements, id);
  if (!names?.length) return undefined;
  const shown = names.slice(0, NAMES_SHOWN).map((name) => JSON.stringify(name.slice(0, 80)));
  const rest = names.length - shown.length;
  const list = `${shown.join(zh ? "、" : ", ")}${rest ? (zh ? ` 等 ${names.length} 项` : ` and ${rest} more`) : ""}`;
  if (incomplete(tree))
    return zh
      ? `读到的部分里现在选中的是：${list}`
      : `Selected now, in the part that was read: ${list}`;
  return zh ? `现在选中的只有：${list}` : `Selected now, and nothing else in this list: ${list}`;
}

/**
 * Reads the view after a successful action, in the kind the model last used for the app; returns
 * nothing when the model never looked at the app, or when the read fails (an older host that
 * does not know `settle`, a window that closed): the action's own result stands either way.
 * It goes straight to the host, not through the handoff wrapper: a failed look is no failed step
 * and must not raise a help card or count toward the retry limit.
 */
/** The selected row has its name field open: the row shows no name then, and nothing to wait for. */
export function nameFieldText(naming: { name?: string } | undefined, zh: boolean) {
  if (!naming) return "";
  const now = naming.name ? JSON.stringify(naming.name.slice(0, 100)) : "";
  return zh
    ? `\n选中的那一项里有一个输入框正开着${now && `，现在的内容是 ${now}`}：要起名就直接用 keys 输入 text，不用先选、也不用等它出现，再按 return`
    : `\nA text field is open in the selected row${now && `, now holding ${now}`}: to name the item, type with keys text at once, without selecting or waiting for it, then press return`;
}

export async function observeAfter(options: {
  context: object;
  host: HostCall<typeof HostComputerMethods>;
  token: string;
  app: string;
  window: string | undefined;
  signal: AbortSignal;
  zh: boolean;
  /** The step pressed a link: an unchanged view then means its page has not shown up yet. */
  opensPage?: boolean;
  /** The element the step pressed: shown again when it lies beyond what is read of the window. */
  pressed?: string;
  /** The step was a drag from this place on this picture: say where the item is now. */
  dragged?: { screenshotId: string; x: number; y: number; to?: { x: number; y: number } };
  /** The sheet over the window was named already. */
  sheetNamed?: boolean;
  /** The plan expected this dialog: no news. */
  expected?: (dialog: AppDialog) => boolean;
  /** The step can have opened a panel to fill in: a press, a menu item, a shortcut. */
  opener?: boolean;
  /** The person's own message, for where the things it names are in the picture. */
  request?: string;
  /** The step can have opened a window: when one came up, that one is shown. */
  follow?: boolean;
  /** An entry of a list the step selected: say which entries of that list are selected now. */
  chosen?: string;
  /** The step was a scroll: say how far it went, if this read and the one before it show that. */
  scrolled?: boolean;
  /**
   * A plan's end judges its result on the same read it shows: read this many elements, show the
   * part the model asked for, and hand the whole read back as `tree`.
   */
  nodes?: number;
  /** Such a read of this window, taken after the last action: used instead of reading again. */
  have?: Extract<TreeResult, { ok: true }>;
  /** Step descriptions by element id (role and name only). */
  elements: Map<string, string>;
  screenshot: {
    maxEdge: number;
    maxBytes: number;
    keep: (id: string, image: ImageContent) => void;
  };
}): Promise<
  | {
      text: string;
      images?: ImageContent[];
      /** Only with `nodes`, and only when it covers what a read of its own would: the whole read. */
      tree?: Extract<TreeResult, { ok: true }>;
      /** The read the view was made from, whatever it covers; none where a new window is shown. */
      read?: Extract<TreeResult, { ok: true }>;
      /** The window that read asked for. */
      window?: string;
      /** Alerts and dialogs that were not there before, and the window they were looked for from. */
      dialogs: AppDialog[];
      /** Panels to fill in that are open; no news, but nothing is finished while they are. */
      panels: AppDialog[];
      from: string;
      /** With `chosen`: what is selected in its list now, in words. */
      selected?: string;
      /**
       * The window looks as it did before the step, on a view that would have shown a change: all
       * of it, at rest, in an app that says which entries are selected.
       */
      idle?: true;
    }
  | undefined
> {
  const { context, host, token, app, signal, zh } = options;
  const base = baselineOf(context, app);
  if (!base || signal.aborted) return undefined;
  let window = options.window ?? base.window;
  const before = places.get(context)?.get(appKey(app));
  // Until the read below, nothing is known about where things are after the step.
  keepPlaces(context, app, undefined);
  // A model that asked for a shallow tree is shown one, which is no substitute for a whole read.
  const nodes = base.kind === "tree" && base.depth ? undefined : options.nodes;
  const limit =
    base.kind !== "tree"
      ? VIEW_NODES
      : (base.maxNodes ?? (base.lines.length > VIEW_NODES ? WIDE_VIEW_NODES : VIEW_NODES));
  /** The part of a wider read that the model's own limits would have returned: its beginning. */
  const part = (tree: Extract<TreeResult, { ok: true }>) => {
    if (!nodes || tree.elements.length <= limit) return tree;
    const { whole: _whole, truncation: _truncation, ...rest } = tree;
    return { ...rest, elements: tree.elements.slice(0, limit), truncated: true };
  };
  const unfinished = (whole: Extract<TreeResult, { ok: true }>, waited: number) => {
    const tree = part(whole);
    if (base.kind !== "tree" || tree.window.id !== base.windowId) return false;
    const lines = treeText(tree.elements).split("\n");
    // Only a sign this step brought: a page that never stops loading, or a canvas that is always
    // empty in the tree, must not cost every step the whole wait.
    if (loading(lines) && !loading(base.lines)) return waited < LOAD.budgetMs;
    if (!options.opensPage || waited >= LOAD.linkMs) return false;
    const { added, removed } = treeChanges(base.lines, lines);
    return !added.length && !removed.length;
  };
  const dropped = async (tree: Extract<TreeResult, { ok: true }>) => {
    const picture = options.dragged && pictureOf(context, options.dragged.screenshotId);
    if (!options.dragged || !picture) return "";
    // Read with the model's own limits, the window may end before the item.
    const whole = incomplete(tree)
      ? await host.call(
          "host.computer.uiTree",
          { token, app, window: tree.window.id, settle: { intervalMs: 50, budgetMs: 0 } },
          signal,
        )
      : tree;
    return whole.ok && !incomplete(whole) ? draggedTo(picture, options.dragged, whole, zh) : "";
  };
  /** The same lookup once more, if the pressed element came from it and this view misses it. */
  const pressedItem = async (tree: Extract<TreeResult, { ok: true }>) => {
    const found = lookups.get(context)?.get(appKey(app));
    if (!options.pressed || !found || found.windowId !== tree.window.id || !incomplete(tree))
      return "";
    const id = `[id=${options.pressed}]`;
    if (!found.lines.some((line) => line.includes(id))) return "";
    if (tree.elements.some((e) => e.id === options.pressed)) return "";
    const { filter, maxNodes } = found;
    const since = performance.now();
    for (;;) {
      const now = await host.call(
        "host.computer.uiTree",
        {
          token,
          app,
          window: found.windowId,
          filter,
          ...(maxNodes !== undefined ? { maxNodes } : {}),
          settle: { intervalMs: 50, budgetMs: 0 },
        },
        signal,
      );
      if (!now.ok) return "";
      const { added, removed } = treeChanges(found.lines, treeText(now.elements).split("\n"));
      if (!added.length && !removed.length && performance.now() - since < FOUND_MS) {
        await setTimeout(LOAD.intervalMs, undefined, { signal });
        continue;
      }
      rememberTree(context, app, { filter, ...(maxNodes !== undefined ? { maxNodes } : {}) }, now);
      for (const e of now.elements)
        options.elements.set(e.id, `${e.role}${e.name ? ` ${e.name}` : ""}`);
      const what = JSON.stringify(filter);
      if (!added.length && !removed.length)
        return zh
          ? `\n按下的那一项不在上面读到的部分里，另外用 filter ${what} 读了一次：没有变化`
          : `\nThe item pressed is beyond the part read above, so it was read once more with filter ${what}: no change`;
      const lines = [
        ...added.map((l) => `+ ${l.trimStart()}`),
        ...removed.map((l) => `- ${l.trimStart()}`),
      ];
      return `\n${
        zh
          ? `按下的那一项不在上面读到的部分里，另外用 filter ${what} 读了一次，有这些变化（+ 行的 id 可直接使用，不必再这样读）`
          : `The item pressed is beyond the part read above, so it was read once more with filter ${what}, and this changed (ids on + lines are current, no need to read it that way again)`
      }:\n${lines.slice(0, FOUND_LINES).join("\n")}`;
    }
  };
  try {
    let asked: { window?: string; depth?: number; maxNodes?: number } =
      base.kind === "tree"
        ? {
            ...(window ? { window } : {}),
            ...(base.depth ? { depth: base.depth } : {}),
            ...(base.maxNodes !== undefined ? { maxNodes: base.maxNodes } : {}),
          }
        : { ...(window ? { window } : {}) };
    const read = () =>
      host.call(
        "host.computer.uiTree",
        {
          token,
          app,
          ...asked,
          ...(nodes ? { maxNodes: Math.max(limit, nodes) } : {}),
          ...(options.follow ? { newWindow: true as const } : {}),
          settle: OBSERVE_SETTLE,
        },
        signal,
      );
    const started = performance.now();
    let tree = nodes && limit <= nodes && options.have ? options.have : await read();
    if (!tree.ok) return undefined;
    while (unfinished(tree, performance.now() - started)) {
      await setTimeout(LOAD.intervalMs, undefined, { signal });
      const next = await read();
      // The window closed or the read failed meanwhile: the view already in hand stands.
      if (!next.ok) break;
      tree = next;
    }
    const opened = options.follow ? tree.newWindow?.id : undefined;
    if (opened) {
      const first = asked;
      asked = { ...asked, window: opened };
      const there = await read();
      if (there.ok && there.window.id === opened) {
        tree = there;
        window = opened;
      } else asked = first;
    }
    const idle = base.kind === "tree" && looksIdle(base, tree);
    const selected = options.chosen && selectedText(tree, options.chosen, zh);
    if (tree.settled)
      tree = {
        ...tree,
        settled: { ...tree.settled, ms: Math.round(performance.now() - started) },
      };
    // A sheet the model has seen in this window is no news; a window of its own stays one.
    // One that came up over it since is known by a title or a button that was not there before.
    const lines = base.kind === "tree" ? base.lines : [];
    const seenSheet = lines.some((line) => DIALOG_LINE.test(line));
    const was = (text: string) => lines.some((line) => line.includes(JSON.stringify(text)));
    await readAlertButtons(
      { context, host, token, app, from: tree.window.id, signal, elements: options.elements },
      (tree.dialogs ?? []).filter((d) => !options.expected?.(d)),
    );
    const {
      text: named,
      alerts,
      panels,
    } = dialogNews(
      context,
      app,
      tree.window.id,
      tree.dialogs ?? [],
      {
        opened: options.opener === true,
        seen: (d) =>
          !ownWindow(d) && seenSheet && [d.title, ...d.buttons].filter(Boolean).every(was),
        quiet: (d) => (!ownWindow(d) && options.sheetNamed === true) || !!options.expected?.(d),
      },
      zh,
    );
    const all = {
      ...(nodes ? { tree, ...(window ? { window } : {}) } : {}),
      dialogs: alerts,
      panels,
      from: tree.window.id,
      ...(opened ? {} : { read: tree }),
      ...(selected ? { selected } : {}),
      ...(idle ? { idle } : {}),
    };
    const news = named && `${named}\n`;
    const now = tree.settled?.stable ? placesOf(tree) : undefined;
    const way = options.scrolled && before && now ? shift(before, now) : undefined;
    const ends = endsText(
      context,
      app,
      tree,
      options.scrolled ? { up: !way || way.dy <= 0 } : undefined,
      zh,
    );
    const edge = options.scrolled && ends ? `${ends.slice(1)}\n` : "";
    // "May be the end" next to what is known about the end says less than that alone.
    const turned = options.scrolled ? tree.scrolled : undefined;
    const moved = (by: typeof way, pixels: boolean, scale?: number) =>
      turned
        ? `${partText(turned, scale, zh)}\n`
        : by && (by.dx || by.dy || !edge)
          ? `${scrolledText(by, pixels, zh)}\n`
          : "";
    if (base.kind === "tree") {
      const names = renamedText(context, app, base, tree, zh);
      tree = part(tree);
      for (const e of tree.elements)
        options.elements.set(e.id, `${e.role}${e.name ? ` ${e.name}` : ""}`);
      while (options.elements.size > 4000)
        options.elements.delete(options.elements.keys().next().value as string);
      const text = `${observationText(base, tree, zh)}${nameFieldText(tree.naming, zh)}${names}`;
      rememberTree(context, app, asked, tree);
      if (!now) keepPlaces(context, app, undefined);
      const item = `${await pressedItem(tree).catch(() => "")}${await dropped(tree).catch(() => "")}`;
      return {
        text: `${news}${moved(way, false)}${edge}${text}${item}`,
        ...all,
      };
    }
    // Screenshot mode: the settled tree read above only waited for the window to stop changing.
    const shot = await host.call(
      "host.computer.screenshot",
      {
        token,
        app,
        ...asked,
        maxEdge: options.screenshot.maxEdge,
        maxBytes: options.screenshot.maxBytes,
      },
      signal,
    );
    if (!shot.ok) return undefined;
    options.screenshot.keep(shot.screenshotId, shot.image);
    // Taken right before the picture, and good for it only if the window was at rest.
    const picture = tree.settled?.stable ? pictureFrom(tree, shot) : undefined;
    keepPicture(context, shot.screenshotId, picture);
    keepPlaces(context, app, now);
    // The model plans the next step in the pixels of this picture.
    const width = tree.elements.find((e) => e.depth === 0)?.bounds?.width;
    const scale = shot.scope === "window" && width ? shot.width / width : undefined;
    const far =
      way && scale
        ? { dx: Math.round(way.dx * scale) || 0, dy: Math.round(way.dy * scale) || 0 }
        : undefined;
    return {
      text: `${news}${moved(far, true, scale)}${edge}${untrusted}\n${
        COMPUTER_CLOSING && tree.settled?.stable
          ? zh
            ? "操作后截图（画面已稳定：直接据此继续或回答，也可用于下一次 pointer）"
            : "Screenshot after this step (settled: act on it or answer; also good for the next pointer step)"
          : zh
            ? "操作后截图（可直接用于下一次 pointer）"
            : "Screenshot after this step (use it for the next pointer step)"
      }: ${JSON.stringify({
        screenshotId: shot.screenshotId,
        width: shot.width,
        height: shot.height,
        scope: shot.scope,
        masked: shot.masked,
      })}${coveredText(shot, zh)}${await dropped(tree).catch(() => "")}${namedPlaces(options.request ?? "", picture, zh)}`,
      images: [shot.image],
      ...all,
    };
  } catch {
    // Cancelled or unreachable: the step itself already succeeded.
    return undefined;
  }
}

const CLIPS =
  /^(?:AXScrollArea|AXWebArea|AXList|AXTable|AXOutline|List|Table|DataGrid|Tree|Document|document web|scroll pane)$/;

/**
 * Whether a point of the element lies outside the visible part of a list, scroll area or page around
 * it, so that something else is shown there. A plain group doesn't count: pages draw elements
 * outside those. Around an inner list a page often names only a group, so false proves nothing.
 */
export function outsideItsList(
  element: ComputerElement,
  elements: readonly ComputerElement[],
  at: { x: number; y: number },
) {
  const byId = new Map(elements.map((e) => [e.id, e]));
  let up = element.parent ? byId.get(element.parent) : undefined;
  for (let i = 0; up && i < 64; i++) {
    const b = up.bounds;
    if (
      b &&
      b.width >= 1 &&
      b.height >= 1 &&
      CLIPS.test(up.role) &&
      (at.x < b.x || at.y < b.y || at.x >= b.x + b.width || at.y >= b.y + b.height)
    )
      return true;
    up = up.parent ? byId.get(up.parent) : undefined;
  }
  return false;
}
