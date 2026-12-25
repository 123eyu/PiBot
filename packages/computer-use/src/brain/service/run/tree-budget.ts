import type { ComputerElement } from "@pibot/computer-use-contract/full";
import { treeText } from "./computer-text.ts";

/**
 * How much of one ui_tree the model is given. A 400-row table read with maxNodes 2000 came to
 * 208 KB, 70.7k tokens in one call, with some fifteen rows of it on screen (B3 of the bench);
 * ordinary windows and forms take 5-15 KB and are never cut.
 */
const TREE_CHARS = 32_000;

const overlaps = (
  a: NonNullable<ComputerElement["bounds"]>,
  b: NonNullable<ComputerElement["bounds"]>,
) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * The elements to list: all of them when they fit, else those in the window's visible part with
 * the containers they sit in, and the rest as a count with the ways to reach it. A filtered read
 * is what the model asked for, so only its length is bounded.
 */
export function boundedTree(
  elements: ComputerElement[],
  options: { filtered: boolean; zh: boolean; chars?: number },
): { text: string; note: string } {
  const whole = treeText(elements);
  const chars = options.chars ?? TREE_CHARS;
  if (whole.length <= chars) return { text: whole, note: "" };
  const { zh } = options;
  const root = elements.find((e) => e.depth === 0 && e.bounds);
  const visible = root?.bounds;
  const keep = new Set<number>();
  // The indexes of the containers around the element being looked at, by depth.
  const path: number[] = [];
  let top = -1;
  for (const [i, e] of elements.entries()) {
    path.length = Math.min(path.length, e.depth);
    path[e.depth] = i;
    if (e.depth === 0) top = i;
    if (
      options.filtered ||
      !visible ||
      !e.bounds ||
      elements[top] !== root ||
      overlaps(e.bounds, visible)
    )
      for (const at of path) if (at !== undefined) keep.add(at);
  }
  const listed = elements.filter((_, i) => keep.has(i));
  let text = treeText(listed);
  let shown = listed.length;
  if (text.length > chars) {
    text = text.slice(0, text.lastIndexOf("\n", chars));
    shown = text.split("\n").length;
  }
  const outside = elements.length - listed.length;
  const cut = listed.length - shown;
  const parts = [
    outside
      ? zh
        ? `窗口可见范围以外还有 ${outside} 个`
        : `${outside} outside the window's visible part`
      : "",
    cut ? (zh ? `另有 ${cut} 个因太长没列出` : `${cut} more left out for length`) : "",
  ].filter(Boolean);
  return {
    text,
    note: zh
      ? `\n… 没有列全：${parts.join("，")}。要找其中的内容，用 ui_tree 加 filter（会搜索整个窗口，包括没显示的部分），不必滚动；要看后面的界面再滚动后重读`
      : `\n… Not everything is listed: ${parts.join(", ")}. To find something there, call ui_tree with filter (it searches the whole window, the unlisted part included) instead of scrolling; scroll and read again to see what follows`,
  };
}
