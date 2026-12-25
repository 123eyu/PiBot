import type { RawElement, Rect } from "../core/types.ts";
import { type ElementIdentity, isSecureElement } from "./tree.ts";

/**
 * What a read that shows only a part (matches of a filter, or cut short) leaves open: the window
 * itself can say that there is more than was read. Without that the largest or the only match of
 * one page was taken for that of the whole list. Evidence only: nothing is said when the window
 * shows none.
 */
export interface Coverage {
  /** A control that brings more: the next page, more rows. */
  more?: string;
  /** What the window says about how much it shows, in its own words ("1–20 of 56"). */
  range?: string;
  /** A list goes on past its visible part, and nothing there was read. */
  beyond?: true;
}

const PRESSABLE = /button|link|menu ?item/i;
const MORE =
  /^(?:(?:load|show|see|view) (?:\d+ )?more(?: \S+){0,2}|more results|next(?: page)?|older(?: \S+)?|加载更多|載入更多|显示更多|顯示更多|查看更多|更多结果|更多結果|下一?页|下一?頁|后一页|次へ|次のページ|もっと見る|さらに表示|다음(?: 페이지)?|더 ?보기|mehr (?:laden|anzeigen)|weiter|nächste(?: seite)?|voir plus|afficher plus|(?:page )?suivante?|cargar más|ver más|mostrar más|siguiente|carica altr[io]|mostra altr[io]|successiv[ao]|показать ещё|загрузить ещё|следующая)(?=$|[\s›»>→…])[\s›»>→….]*$/i;
/** "Next" alone is also a step of a form; beside page numbers it turns a page. */
const NEXT_ONLY = /^(?:next|weiter|siguiente|suivante?|successiv[ao]|次へ|다음)[\s›»>→….]*$/i;
const NUMBER = "(\\d{1,3}(?:[,. ]\\d{3})+|\\d+)";
const RANGES = [
  new RegExp(
    `(?<![\\d./-])${NUMBER}\\s*(?:[-–—~〜]|to|bis|à|al?|到|至)\\s*${NUMBER}\\s*(?:条|條|项|項|件|건)?\\s*[,，(（/]?\\s*(?:of|out of|/|von|sur|de|di|из|共|全|总共|總共|中)\\s*(?:about |over )?${NUMBER}`,
    "i",
  ),
  new RegExp(
    `共\\s*${NUMBER}\\s*(?:条|條|项|項|个|個|件)[^\\d]{0,8}${NUMBER}\\s*[-–—~到至]\\s*${NUMBER}`,
  ),
];
const PAGES = [
  /\b(?:page|seite|página|pagina|страница)\s*(\d+)\s*(?:of|\/|von|sur|de|di|из)\s*(\d+)/i,
  /第\s*(\d+)\s*[页頁]?\s*[/,，]?\s*共?\s*(\d+)\s*[页頁]/,
];
const LIST =
  /^(?:AX(?:Table|Outline|List|Grid)|Table|DataGrid|List|Tree|table|list(?: box)?|tree(?: table)?)$/;
const ROW = /row|cell|list ?item|data ?item/i;
/** The end of a list is not reached to the last hundredth. */
const AT_END = 0.99;

const amount = (text: string | undefined) => Number((text ?? "").replace(/\D/g, ""));
const short = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 80);

/** "1–20 of 56": the part is smaller than the whole. */
function partOf(text: string) {
  const [first, second] = RANGES as [RegExp, RegExp];
  let m = first.exec(text);
  if (m) {
    const [from, to, all] = [amount(m[1]), amount(m[2]), amount(m[3])];
    if (from <= to && to <= all && to - from + 1 < all) return short(m[0]);
  }
  m = second.exec(text);
  if (m) {
    const [all, from, to] = [amount(m[1]), amount(m[2]), amount(m[3])];
    if (from <= to && to <= all && to - from + 1 < all) return short(m[0]);
  }
  for (const pages of PAGES) {
    m = pages.exec(text);
    if (m && amount(m[1]) <= amount(m[2]) && amount(m[2]) > 1) return short(m[0]);
  }
  return undefined;
}

export function coverageOf(
  raw: readonly RawElement[],
  identities: Map<number, ElementIdentity>,
): Coverage | undefined {
  const label = (e: RawElement) =>
    (identities.get(e.index)?.label ?? "").replace(/\s+/g, " ").trim();
  const byIndex = new Map(raw.map((e) => [e.index, e]));
  const above = (e: RawElement, levels: number) => {
    const chain: number[] = [];
    let at = e.parentIndex;
    while (at !== undefined && chain.length < levels) {
      chain.push(at);
      at = byIndex.get(at)?.parentIndex;
    }
    return chain;
  };
  const pressable = raw.filter(
    (e) => PRESSABLE.test(e.role) && e.enabled !== false && !isSecureElement(e),
  );
  const pageNumbers = pressable.filter((e) => /^\d{1,4}$/.test(label(e)));
  const besideNumbers = (e: RawElement) => {
    const near = new Set(above(e, 3));
    return pageNumbers.some((n) => above(n, 3).some((index) => near.has(index)));
  };
  const more = pressable.find((e) => {
    const name = label(e);
    return name.length <= 40 && MORE.test(name) && (!NEXT_ONLY.test(name) || besideNumbers(e));
  });

  let range: string | undefined;
  for (const e of raw) {
    if (range || isSecureElement(e) || /text ?(?:field|area)|edit/i.test(e.role)) continue;
    for (const text of [e.value, label(e)]) if (text && text.length <= 200) range ??= partOf(text);
  }

  const beyond = raw.some((bar) => goesOn(bar, raw, byIndex, above));
  if (!more && !range && !beyond) return undefined;
  return {
    ...(more ? { more: short(label(more)) } : {}),
    ...(range ? { range } : {}),
    ...(beyond ? { beyond: true as const } : {}),
  };
}

/**
 * A list with its scroll bar short of an end, and no row read past that edge: it only has the rows
 * it shows. A list that gives all its rows, also those out of sight, has some there. AX only: the
 * other systems do not say what their bars count in.
 */
function goesOn(
  bar: RawElement,
  raw: readonly RawElement[],
  byIndex: Map<number, RawElement>,
  above: (e: RawElement, levels: number) => number[],
) {
  if (bar.role !== "AXScrollBar" || !bar.frame || bar.frame.height <= bar.frame.width) return false;
  const at = Number(bar.value);
  const area = bar.parentIndex === undefined ? undefined : byIndex.get(bar.parentIndex);
  if (!bar.value?.trim() || !Number.isFinite(at) || at < 0 || at > 1 || !area?.frame) return false;
  const inside = raw.filter((e) => above(e, 64).includes(area.index));
  if (!inside.some((e) => LIST.test(e.role))) return false;
  const rows = inside.flatMap((e) => (ROW.test(e.role) && e.frame ? [e.frame] : []));
  if (!rows.length) return false;
  const top = area.frame.y;
  const bottom = top + area.frame.height;
  const below = (r: Rect) => r.y >= bottom;
  const over = (r: Rect) => r.y + r.height <= top;
  return (at < AT_END && !rows.some(below)) || (at > 1 - AT_END && !rows.some(over));
}

/**
 * Which ends of its largest scrolling part a window shows. Only what its scroll bar says: at the
 * top, a list with rows in reserve looks like one that was read whole. AX only, as above.
 */
export function scrollEnds(raw: readonly RawElement[]) {
  const byIndex = new Map(raw.map((e) => [e.index, e]));
  let main: { bar: number; area: RawElement & { frame: Rect } } | undefined;
  for (const bar of raw) {
    if (bar.role !== "AXScrollBar" || !bar.frame || bar.frame.height <= bar.frame.width) continue;
    const at = bar.value?.trim() ? Number(bar.value) : Number.NaN;
    const area = bar.parentIndex === undefined ? undefined : byIndex.get(bar.parentIndex);
    if (bar.enabled === false || !(at >= 0 && at <= 1) || !area?.frame) continue;
    const size = area.frame.width * area.frame.height;
    if (!main || size > main.area.frame.width * main.area.frame.height)
      main = { bar: at, area: { ...area, frame: area.frame } };
  }
  if (!main) return undefined;
  const { bar, area } = main;
  const within = (e: RawElement) => {
    let at = e.parentIndex;
    for (let i = 0; at !== undefined && i < 64; i++) {
      if (at === area.index) return true;
      at = byIndex.get(at)?.parentIndex;
    }
    return false;
  };
  const bottom = area.frame.y + area.frame.height;
  // Of a long page the last thousandth can still be a line: nothing read may lie further down.
  const end =
    bar >= 0.999 &&
    !raw.some((e) => e.frame && e.frame.y > bottom + 1 && e.frame.height > 1 && within(e));
  const start = bar <= 0.001;
  return start || end
    ? { ...(start ? { start: true as const } : {}), ...(end ? { end: true as const } : {}) }
    : undefined;
}
