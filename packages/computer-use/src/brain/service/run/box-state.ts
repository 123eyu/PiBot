import type { ComputerElement } from "@pibot/computer-use-contract/full";

const CHECK = /^(?:AXCheckBox|CheckBox|check box)$/;
/** AT-SPI calls most switches a toggle button. */
const SWITCH = /^(?:AXSwitch|switch|toggle button)$/;

/** On macOS the tabs of a window are radio buttons too; those say which page is shown. */
const RADIO = /^(?:AXRadioButton|RadioButton|radio button)$/;
const TABS = /^AXTabGroup$/;

type Box = Pick<ComputerElement, "role" | "value" | "selected">;

/** Whether a box is ticked or a switch is on; "unknown" when the read does not say. */
function stateOf({ role, value, selected }: Box): boolean | "unknown" | undefined {
  // UIA has no role for a switch: it is a button that has a state.
  if (
    !CHECK.test(role) &&
    !SWITCH.test(role) &&
    !RADIO.test(role) &&
    !(role === "Button" && selected !== undefined)
  )
    return undefined;
  if (value === "1") return true;
  if (value === "0") return false;
  return selected ?? "unknown";
}

/**
 * The state in words, off as well as on: a form went out with its terms not agreed to and the
 * person was told they were, because only a ticked box said anything. Undefined for other elements.
 */
export function boxText(e: Box): string | undefined {
  const state = stateOf(e);
  // Of radio buttons the chosen one is marked as selected, like a row.
  if (state === undefined || RADIO.test(e.role)) return undefined;
  if (state === "unknown") return "state unknown";
  return CHECK.test(e.role) ? (state ? "ticked" : "not ticked") : state ? "on" : "off";
}

/** Whether a box is in the state a check names, in the words of `boxText` or as a value. */
export function boxHolds(e: Box, wanted: string): boolean {
  const state = stateOf(e);
  if (typeof state !== "boolean") return false;
  return (
    state
      ? /^(?:1|true|on|yes|ticked|checked|selected)$/i
      : /^(?:0|false|off|no|not ticked|unticked|unchecked|not selected|unselected)$/i
  ).test(wanted.trim());
}

type Word = [zh: string, en: string];
const words = (e: Box): { on: Word; off: Word; change: string } =>
  CHECK.test(e.role)
    ? { on: ["已勾选", "ticked"], off: ["没有勾选", "not ticked"], change: "勾选" }
    : RADIO.test(e.role)
      ? { on: ["已选中", "selected"], off: ["没有选中", "not selected"], change: "选中" }
      : { on: ["已打开", "on"], off: ["关着", "off"], change: "打开" };

export interface BoxLooked {
  on: boolean;
  zh: string;
  en: string;
  /** Its state alone. */
  now: Word;
}

/** Browsers put groups between a tab and its row of tabs. */
function isTab(e: ComputerElement, elements: readonly ComputerElement[]) {
  let at = e;
  for (let hops = 0; hops < 8; hops++) {
    const up = at.parent && elements.find(({ id }) => id === at.parent);
    if (!up) return false;
    if (TABS.test(up.role)) return true;
    at = up;
  }
  return false;
}

/**
 * What a check that names no state found on a box, radio button or switch. Models write "check" for
 * ticking one: it was found, the check passed, the form went out without the consent, and the
 * person was told that it had been given. Undefined for other elements.
 */
export function boxLooked(
  e: ComputerElement,
  elements: readonly ComputerElement[],
): BoxLooked | undefined {
  const state = stateOf(e);
  if (state === undefined) return undefined;
  if (RADIO.test(e.role) && isTab(e, elements)) return undefined;
  const { on, off, change } = words(e);
  const now = boxNow(e);
  if (state === true)
    return { on: true, now, zh: `只看了，它${on[0]}`, en: `only looked: it is ${on[1]}` };
  return state === false
    ? {
        on: false,
        now,
        zh: `check 只看不按，这一步没有按任何东西：它${off[0]}。要${change}它，用 press，再发剩余步骤；只想核对状态，就在 value 里写明`,
        en: `check only looks, this step pressed nothing: it is ${off[1].toUpperCase()}. To change that, use press on it and then send the remaining steps; to only compare its state, name the state in value`,
      }
    : {
        on: false,
        now,
        zh: `check 只看不按，这一步没有按任何东西：读不到它现在是不是${on[0]}。先截图看它的样子，需要时用 press，再发剩余步骤；没有看到之前，不要告诉用户它${on[0]}`,
        en: `check only looks, this step pressed nothing: whether it is ${on[1]} CAN'T BE READ. Take a screenshot to see it, use press on it if needed, then send the remaining steps; do not tell the user that it is ${on[1]} before you have seen it`,
      };
}

/**
 * The same for a text looked for in the whole window, when only boxes and their labels hold it. Of
 * several boxes the first that is not on speaks: which of them was meant is not known.
 */
export function boxesLooked(
  hits: readonly ComputerElement[],
  elements: readonly ComputerElement[],
): BoxLooked | undefined {
  const said = (text: string | undefined) => (text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const boxes = hits.flatMap((e) => {
    const looked = boxLooked(e, elements);
    return looked ? [{ name: said(e.name), looked }] : [];
  });
  if (!hits.every((e) => boxes.some(({ name }) => name.includes(said(e.name) || said(e.value)))))
    return undefined;
  return (boxes.find(({ looked }) => !looked.on) ?? boxes[0])?.looked;
}

/** The state of a box in words, for a read of it and for a check that expected another; else "". */
export function boxNow(e: Box): Word {
  const state = stateOf(e);
  if (state === undefined) return ["", ""];
  if (state === "unknown") return ["它的状态读不到", "its state can't be read"];
  const [zh, en] = words(e)[state ? "on" : "off"];
  return [`它现在${zh}`, `it is ${en}`];
}

/** An entry the run wrote itself was asked for, and it is there; its box is not on. */
export const entryThere = ({ now }: BoxLooked): BoxLooked => ({
  on: true,
  now,
  zh: `只看了：它在，${now[0]}`,
  en: `only looked: it is there, and ${now[1]}`,
});

/** For a form that went out with boxes or dates on the page whose state no read could tell. */
export function boxesUnreadText(names: readonly string[]): { zh: string; en: string } {
  const said = JSON.stringify(names);
  return {
    zh: `提交时，这些选项有没有勾选读不到：${said}（其中的日期或时间栏是填了什么读不到，要说明没有核对）。先看截图或页面的结果；没有看到之前，不要告诉用户它们已勾选`,
    en: `When this was sent, whether these boxes were ticked could not be read: ${said} (for a date or time field: what it holds; say that it was not checked). Look at a screenshot or at what the page says; do not tell the user that they were ticked before you have seen it`,
  };
}
