import type { ComputerElement } from "@pibot/computer-use-contract/full";
import { webElements } from "./computer-observe.ts";
import { gripPoint, middle } from "./drop-point.ts";
import { namedInRequest } from "./plan-closing.ts";

/**
 * What the element tree knows about a picture of the same window: where the things the person
 * named are in it, and what a dragged item lies between afterwards. A model that has only the
 * picture scrolls to and fro to find out what the tree already says.
 */
interface Text {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Where to click it or take hold of it. */
  at: { x: number; y: number };
}
interface Point {
  x: number;
  y: number;
}
export interface Picture {
  windowId: string;
  left: number;
  top: number;
  width: number;
  height: number;
  /** Picture pixels per point. */
  scale: number;
  /** Pages without a button in them, such as the text of a mail: a click there presses nothing. */
  pages: { x: number; y: number; width: number; height: number }[];
  /** In the order of the window. */
  texts: Text[];
  /** Names of what is selected. */
  selected: string[];
  /** Everything with a place, for telling what a click at a point meets. */
  things: Thing[];
}
export interface Thing {
  role: string;
  name?: string;
  web: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}
type Tree = { window: { id: string }; elements: readonly ComputerElement[] };

const LABEL = /^(?:AXStaticText|Text|label|static)$/;
const WEB = /^(?:AXWebArea|Document|document web)$/;
const CHROME = /menu|toolbar|scroll ?bar|window|web ?area|^document/i;
/** What only holds other things; a click on it meets nothing that could be named. */
const BACKGROUND = /window|web ?area|^document|scroll ?(?:area|bar)|split ?group|^pane$/i;
const CONTROL =
  /button|link|menu ?item|check ?box|radio|pop ?up|combo|tab$|text ?(?:field|area|box)|^edit$/i;
const plain = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim();
const quote = (text: string) => JSON.stringify(text.slice(0, 60));
const PICTURES = 8;
const NAMES = 4;

const pictures = new WeakMap<object, Map<string, Picture>>();
export function keepPicture(context: object, shot: string, picture: Picture | undefined) {
  if (!picture) return;
  const map = pictures.get(context) ?? new Map<string, Picture>();
  pictures.set(context, map);
  map.set(shot, picture);
  while (map.size > PICTURES) map.delete(map.keys().next().value as string);
}
export const pictureOf = (context: object, shot: string) => pictures.get(context)?.get(shot);

/** Names and plain texts with a place; never what a field holds. */
function textsOf(elements: readonly ComputerElement[]): Text[] {
  const said = new Map<string, string>();
  const texts: Text[] = [];
  let page: number | undefined;
  for (const e of elements) {
    if (page !== undefined && e.depth <= page) page = undefined;
    if (page === undefined && WEB.test(e.role)) page = e.depth;
    const text = plain(e.name || (LABEL.test(e.role) ? (e.value ?? "") : ""));
    said.set(e.id, text);
    if (!text || !e.bounds || e.secure || e.depth === 0 || CHROME.test(e.role)) continue;
    // A link and the text in it are one thing.
    if (e.parent && said.get(e.parent) === text) continue;
    const { x, y, width, height } = e.bounds;
    const at = gripPoint(e, elements, page !== undefined) ?? middle(e.bounds);
    texts.push({ text, x, y, width, height, at });
  }
  return texts;
}

/** A row and the cell in it are often both marked; one of them carries the name. */
function selectedIn(elements: readonly ComputerElement[]) {
  const chosen = new Set(elements.filter((e) => e.selected).map((e) => e.id));
  return elements.flatMap((e) =>
    e.name && (chosen.has(e.id) || (e.parent && chosen.has(e.parent))) ? [plain(e.name)] : [],
  );
}

export function pictureFrom(
  tree: Tree,
  shot: { width: number; scope: string },
): Picture | undefined {
  const frame = tree.elements.find((e) => e.depth === 0)?.bounds;
  if (shot.scope !== "window" || !frame?.width) return undefined;
  return {
    windowId: tree.window.id,
    left: frame.x,
    top: frame.y,
    width: frame.width,
    height: frame.height,
    scale: shot.width / frame.width,
    pages: pagesOf(tree.elements),
    texts: textsOf(tree.elements),
    selected: selectedIn(tree.elements),
    things: thingsOf(tree.elements),
  };
}

const inside = (r: { x: number; y: number; width: number; height: number }, x: number, y: number) =>
  x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
function pagesOf(elements: readonly ComputerElement[]) {
  const pressed = elements.flatMap((e) =>
    e.bounds && /button|menu ?item/i.test(e.role) ? [middle(e.bounds)] : [],
  );
  return elements.flatMap(({ role, bounds }) =>
    bounds && WEB.test(role) && !pressed.some((at) => inside(bounds, at.x, at.y)) ? [bounds] : [],
  );
}
/** Whether a click there meets a page and nothing else. */
export function onPage(picture: Picture | undefined, x: number, y: number) {
  if (!picture) return false;
  const at = { x: x / picture.scale + picture.left, y: y / picture.scale + picture.top };
  return picture.pages.some((page) => inside(page, at.x, at.y));
}

export function thingsOf(elements: readonly ComputerElement[]): Thing[] {
  const web = webElements(elements);
  return elements.flatMap((e) =>
    e.bounds && e.depth > 0 && !BACKGROUND.test(e.role)
      ? [{ role: e.role, ...(e.name ? { name: e.name } : {}), web: web.has(e.id), ...e.bounds }]
      : [],
  );
}

/** The control a point of the picture is on, or else the smallest named thing there. */
export function thingAt(picture: Picture | undefined, x: number, y: number): Thing | undefined {
  if (!picture) return undefined;
  const at = { x: x / picture.scale + picture.left, y: y / picture.scale + picture.top };
  const here = picture.things
    .filter((t) => at.x >= t.x && at.y >= t.y && at.x < t.x + t.width && at.y < t.y + t.height)
    .sort((a, b) => a.width * a.height - b.width * b.height);
  return (
    // An open menu lies over the buttons of its window, however small those are.
    here.find((t) => /menu ?item/i.test(t.role)) ??
    here.find((t) => CONTROL.test(t.role)) ??
    here.find((t) => t.name)
  );
}

const WORD = /[\p{L}\p{N}]/u;
/** The name as a whole word, so that "Report" is in "Report 报告" and not in "Reporting". */
function holds(text: string, name: string) {
  const at = text.toLowerCase().indexOf(name.toLowerCase());
  if (at < 0) return false;
  return !WORD.test(text[at - 1] ?? "") && !WORD.test(text[at + name.length] ?? "");
}

/** Only names from the person's own message are said, and only where one thing carries them. */
export function namedPlaces(request: string, picture: Picture | undefined, zh: boolean) {
  if (!picture) return "";
  const inside: string[] = [];
  const outside: string[] = [];
  for (const name of namedInRequest(request)) {
    if (inside.length + outside.length >= NAMES) break;
    const all = picture.texts.filter((t) => holds(t.text, plain(name)));
    const exact = all.filter((t) => t.text === plain(name));
    const hit = exact.length === 1 ? exact[0] : all.length === 1 ? all[0] : undefined;
    if (!hit) continue;
    const x = hit.at.x - picture.left;
    const y = hit.at.y - picture.top;
    if (x >= 0 && y >= 0 && x < picture.width && y < picture.height) {
      const at = `${Math.round(x * picture.scale)},${Math.round(y * picture.scale)}`;
      inside.push(`${quote(name)} ${at}`);
      continue;
    }
    const [way, where] =
      y < 0 ? ["上方", "above"] : y >= picture.height ? ["下方", "below"] : ["旁边", "beside"];
    outside.push(zh ? `${quote(name)}（${way}）` : `${quote(name)} (${where})`);
  }
  if (!inside.length && !outside.length) return "";
  const parts: string[] = [];
  if (inside.length)
    parts.push(
      zh
        ? `在图里（像素，点击或拖动用这个点）：${inside.join("；")}`
        : `in the picture (pixels, the point to click or drag it by): ${inside.join("; ")}`,
    );
  if (outside.length)
    parts.push(zh ? `在图外：${outside.join("、")}` : `outside it: ${outside.join(", ")}`);
  const all = inside.length > 1 && !outside.length;
  return zh
    ? `\n用户点名的内容，按界面树${parts.join("；")}${all ? "。都在图里：拖动只要起点和落点在图里，不用先滚动" : ""}`
    : `\nWhat the person named, by the element tree, ${parts.join("; ")}${all ? ". All of it is in the picture: a drag only needs its start and its drop point in it, no scrolling first" : ""}`;
}

/**
 * The text a point belongs to: the one it is on, or else the only one level with it. A row can be
 * grabbed beside its text, and the row itself is often no element of the tree.
 */
function textAt(texts: Text[], x: number, y: number) {
  const [on] = texts
    .filter((t) => x >= t.x && y >= t.y && x < t.x + t.width && y < t.y + t.height)
    .sort((a, b) => a.width * a.height - b.width * b.height);
  if (on) return on;
  const level = texts.filter((t) => y >= t.y - t.height / 2 && y < t.y + t.height * 1.5);
  return level.length === 1 ? level[0] : undefined;
}

/**
 * Nothing moved and the item was let go on another one: on which side of its middle. Many lists
 * make room only once the pointer has passed the middle of the neighbour.
 */
function letGo(before: Picture, item: Text, from: Point, to: Point, zh: boolean) {
  const x = to.x / before.scale + before.left;
  const y = to.y / before.scale + before.top;
  const over = textAt(before.texts, x, y);
  if (!over || over === item || Math.abs(to.y - from.y) < Math.abs(to.x - from.x)) return "";
  const middle = over.y + over.height / 2;
  const up = to.y < from.y;
  if (up ? y < middle : y > middle) return "";
  const line = Math.round((middle - before.top) * before.scale);
  return zh
    ? `。松手点 y=${Math.round(to.y)} 还没有越过 ${quote(over.text)} 的中线（图里 y≈${line}）；很多列表要越过中线才换位置，要排到它${up ? "前面" : "后面"}，就在中线${up ? "上方" : "下方"}再过去一些、但仍在列表之内的地方松手`
    : `. It was let go at y=${Math.round(to.y)}, not yet past the middle of ${quote(over.text)} (y≈${line} in the picture). Many lists only change places past the middle: to get it ${up ? "before" : "after"} that one, let go clearly ${up ? "above" : "below"} the line, still inside the list`;
}

/** What stands before and after the dragged item now, in the order of the window. */
export function dragResult(
  before: Picture | undefined,
  at: Point & { to?: Point },
  tree: Tree,
  zh: boolean,
): { text: string; still: boolean } | undefined {
  if (!before || before.windowId !== tree.window.id) return undefined;
  const x = at.x / before.scale + before.left;
  const y = at.y / before.scale + before.top;
  const item = textAt(before.texts, x, y);
  if (!item) return undefined;
  const was = before.texts.map((t) => t.text);
  const now = textsOf(tree.elements).map((t) => t.text);
  const once = (list: string[]) => list.filter((text) => text === item.text).length === 1;
  if (once(was) && !now.includes(item.text))
    return {
      still: false,
      text: zh
        ? `\n按界面树，这个窗口里已经看不到 ${quote(item.text)}；有没有到目标处，要到目标处看`
        : `\nBy the element tree, ${quote(item.text)} is no longer shown in this window; whether it reached its target can only be seen there`,
    };
  if (!once(was) || !once(now)) return undefined;
  const around = (list: string[]) => {
    const i = list.indexOf(item.text);
    return [list[i - 1], list[i + 1]] as const;
  };
  const place = ([a, b]: readonly [string | undefined, string | undefined]) =>
    zh
      ? `${a ? `在 ${quote(a)} 之后` : "在最前面"}${b ? `、${quote(b)} 之前` : "，后面没有别的"}`
      : `${a ? `after ${quote(a)}` : "first"}${b ? ` and before ${quote(b)}` : ", with nothing after it"}`;
  const old = around(was);
  const here = around(now);
  const [there] = textsOf(tree.elements).filter((t) => t.text === item.text);
  // Things on a map or a canvas move without changing their order.
  const same = !!there && Math.abs(there.x - item.x) <= 2 && Math.abs(there.y - item.y) <= 2;
  const only =
    !same || selectedIn(tree.elements).join("\n") === before.selected.join("\n")
      ? ""
      : zh
        ? "。变的只有选中项，这次拖动没有移动它"
        : ". Only the selection changed, this drag did not move it";
  if (old[0] === here[0] && old[1] === here[1]) {
    // A drag that only selected never took hold of the item: where it was let go says nothing then.
    const why = only || (at.to ? letGo(before, item, at, at.to, zh) : "");
    return {
      still: same,
      text: zh
        ? `\n按界面树的顺序，${quote(item.text)} 还在原来的位置：${place(here)}${why}`
        : `\nIn the order of the element tree, ${quote(item.text)} is where it was: ${place(here)}${why}`,
    };
  }
  const rest = (list: string[]) => list.filter((text) => text !== item.text).join("\n");
  const others =
    rest(was) !== rest(now)
      ? ""
      : zh
        ? "其他文字的先后没有变。"
        : " The order of all other texts is unchanged.";
  return {
    still: false,
    text: zh
      ? `\n按界面树的顺序（图外的部分也算），${quote(item.text)} 原来${place(old)}，现在${place(here)}。${others}核对位置不用再滚动或读树`
      : `\nIn the order of the element tree (what is outside the picture included), ${quote(item.text)} was ${place(old)} and is now ${place(here)}.${others} No need to scroll or read the tree again to check where it is`,
  };
}

/** The same as the line under the view after a drag. */
export const draggedTo = (...args: Parameters<typeof dragResult>) =>
  dragResult(...args)?.text ?? "";
