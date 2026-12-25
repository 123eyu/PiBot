import type { LocalToolResult } from "@pibot/agent";
import type { ComputerInput } from "@pibot/brain/kit";
import { isEntry } from "./plan-target.ts";

/**
 * Steps in a row in one app that were refused or changed nothing. The second one says so and asks
 * for another way: a model that varies its call each time never met the guard against identical
 * failures.
 */
const TRIES = 2;
const TEXT = {
  zh: "已经连续至少两步没有效果。不要再用同样的办法：先弄清现在的状态（选中了什么、窗口是哪个、有没有对话框），再换一条路（菜单、快捷键、窗口里的控件或直接设值）；还不行就如实告诉用户卡在哪里",
  en: "Two or more steps in a row had no effect. Do not try the same way again: first find out the present state (what is selected, which window, any open dialog), then take another way (menu, shortcut, a control in the window, or setting the value); if that fails too, tell the user where it is stuck",
} as const;

type Way = { zh: string; en: string };
/** The way for each kind of step that did nothing. */
const WAYS = {
  entry: {
    zh: "选中不会打开或改动它。要打开或处理选中的项，用应用的菜单项或快捷键；要同时选中几项，用一个 select，把它们全部列在 targets 里",
    en: "Selecting neither opens nor changes an entry. To open it or act on it, use the app's menu item or shortcut; to have several selected, use one select with all of them in targets",
  },
  press: {
    zh: "这个元素对它没有反应：换成真正执行它的按钮、菜单项或快捷键",
    en: "This element does not react to it: take the button, menu item or shortcut that does it",
  },
  menu: {
    zh: "菜单项作用于当前窗口和选中的内容：先看选中了什么、是哪个窗口，或改用窗口里的控件",
    en: "A menu item acts on the current window and selection: see what is selected and in which window, or use a control in the window",
  },
  keys: {
    zh: "按键去了有键盘焦点的地方：带上目标的 elementId 或 window，或改用菜单项",
    en: "Keys go where the keyboard is: name the element or window they are for, or use the menu item",
  },
  pointer: {
    zh: "那个位置没有反应：能在 ui_tree 里找到就用元素的 id，否则重新截图再定位置",
    en: "Nothing at that place reacted: use the element's id if ui_tree has it, else take a new screenshot and aim again",
  },
} as const satisfies Record<string, Way>;

export function wayFor(input: ComputerInput, entry = true): Way {
  if (input.tool === "keys") return WAYS.keys;
  if (input.tool === "pointer") return WAYS.pointer;
  if (input.tool !== "ui_action") return WAYS.press;
  const { action } = input.args;
  if (action === "menu") return WAYS.menu;
  return entry && (action === "select" || action === "press") ? WAYS.entry : WAYS.press;
}

const UNCHANGED = /界面树没有变化|the tree did not change/;
/** Not the way that failed: the person, a permission or a lock decides here. */
const NOT_THE_WAY =
  /\((?:secure_|grant_|app_not_granted|app_blocked|coordinates_not_allowed|permission_missing|screen_locked|cancelled)|用户跳过|The user skipped|前台确认超时/;

const runs = new WeakMap<object, { app: string; tries: number }>();

export function noEffectText(
  context: { language: "zh" | "en"; computerElements?: ReadonlyMap<string, string> },
  input: ComputerInput,
  result: LocalToolResult,
): string {
  const { tool, args } = input;
  if (tool !== "ui_action" && tool !== "keys" && tool !== "pointer") return "";
  const kind = tool === "ui_action" ? args.action : tool === "pointer" ? args.kind : "keys";
  // Looks, and steps whose effect the window need not show.
  if (/^(?:batch|wait_for_user|scroll|scrollTo|move|focus|setValue)$/.test(kind)) {
    if (!result.isError) runs.delete(context);
    return "";
  }
  const failed = result.isError
    ? !NOT_THE_WAY.test(result.text)
    : UNCHANGED.test(result.text) && !(tool === "keys" && args.text !== undefined);
  if (!failed || result.terminate) {
    runs.delete(context);
    return "";
  }
  const app = (args.app ?? "").toLowerCase();
  const last = runs.get(context);
  const tries = last?.app === app ? last.tries + 1 : 1;
  runs.set(context, { app, tries });
  if (tries < TRIES) return "";
  const id = tool === "ui_action" ? args.elementId : undefined;
  const way = wayFor(input, isEntry(context.computerElements?.get(id ?? "")));
  // A step that was held back has said it already.
  const how = result.text.includes(way.en) ? "" : ` ${way[context.language]}`;
  return `\n${TEXT[context.language]}${how}`;
}
