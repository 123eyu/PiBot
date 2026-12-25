import type { ComputerElement } from "@pibot/computer-use-contract/full";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const middle = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

const ITEM =
  /^(?:AX)?(?:Row|OutlineRow|Cell|ListItem|DataItem)$|^(?:list item|table row|table cell)$/i;
const CELL = /cell/i;
const PICTURE = /^(?:AX)?(?:Image|icon)$/i;
const TEXT = /^(?:AX)?(?:StaticText|TextField|Text|label|static)$/i;
/** How far into a text its first letters surely are: a frame can be much wider than what it says. */
const INTO_TEXT = 12;
const RIGHT_TO_LEFT =
  /^[^\p{L}]*[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}]/u;

/**
 * Where to take hold of an element. A row or cell of an app's own list reaches far beyond its
 * name, and a drag that starts on the empty part draws a selection box and moves nothing. So it
 * starts on what is there: the icon, else the first letters. Items of a page keep their middle:
 * there a drag from the text can select the text.
 */
export function gripPoint(
  element: ComputerElement,
  elements: readonly ComputerElement[],
  web: boolean,
): { x: number; y: number } | undefined {
  const box = element.bounds;
  if (!box || web) return box && middle(box);
  const byId = new Map(elements.map((e) => [e.id, e]));
  const above = (e: ComputerElement | undefined) => (e?.parent ? byId.get(e.parent) : undefined);
  let item: ComputerElement | undefined = element;
  for (let i = 0; item && !ITEM.test(item.role) && i < 4; i++) item = above(item);
  if (!item || !ITEM.test(item.role)) return middle(box);
  const shown = (e: ComputerElement) => !!e.bounds?.width && !!e.bounds.height;
  const inside = elements.filter((e) => {
    let at = above(e);
    for (let i = 0; at && at !== element && i < 6; i++) at = above(at);
    return at === element && shown(e);
  });
  // Of a whole row, its first cell: that is where the name is.
  const first = CELL.test(element.role) ? undefined : inside.find((e) => CELL.test(e.role));
  if (first) return gripPoint(first, elements, web);
  const icon = [element, ...inside].find((e) => PICTURE.test(e.role));
  if (icon?.bounds) return middle(icon.bounds);
  const text = [element, ...inside].find((e) => TEXT.test(e.role));
  const hold = text?.bounds ?? box;
  const into = Math.min(hold.width / 2, hold.height / 2, INTO_TEXT);
  // The first column stands on the right where the layout runs that way; of one column, its text tells.
  const columns = CELL.test(item.role)
    ? elements.filter(
        (e) => !!item?.parent && e.parent === item.parent && CELL.test(e.role) && shown(e),
      )
    : [];
  const [lead, ...others] = columns;
  const leadX = lead?.bounds?.x;
  const fromRight = others.length
    ? others.every((e) => leadX !== undefined && (e.bounds as Box).x < leadX)
    : RIGHT_TO_LEFT.test(element.name || text?.name || text?.value || "");
  return {
    x: fromRight ? hold.x + hold.width - into : hold.x + into,
    y: hold.y + hold.height / 2,
  };
}

/** Beyond the middle, yet inside the middle half that a folder row takes as "put it in here". */
const PAST_MIDDLE = 0.2;

/**
 * Where to let go. A sortable list compares the pointer with the middle of the row under it: one
 * side puts the item before that row, the other after it. The exact middle belongs to one side, so
 * a drag from the other direction landed next to the row and nothing moved. Letting go a little
 * past the middle, in the direction of the drag, takes the target's place either way. Items of one
 * kind and size are taken for such a list; everything else gets the middle. In a long row the drop
 * goes where its name is (`hold`): beside it, a folder's row can stand for the list around it.
 */
export function dropPoint(
  from: Box | undefined,
  to: Box,
  sameRole: boolean,
  hold?: { x: number; y: number },
) {
  const centre = middle(to);
  const at = hold && to.width > 3 * to.height ? { x: hold.x, y: centre.y } : centre;
  const alike = (a: number, b: number) => Math.abs(a - b) <= Math.max(a, b) / 4;
  if (!from || !sameRole || !alike(from.width, to.width) || !alike(from.height, to.height))
    return at;
  const start = middle(from);
  const dx = centre.x - start.x;
  const dy = at.y - start.y;
  if (Math.abs(dy) >= Math.abs(dx))
    return { x: at.x, y: at.y + Math.sign(dy) * to.height * PAST_MIDDLE };
  return { x: at.x + Math.sign(dx) * to.width * PAST_MIDDLE, y: at.y };
}
