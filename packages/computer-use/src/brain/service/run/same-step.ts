import type { ComputerInput, ComputerRunContext } from "@pibot/brain/kit";
import { wayFor } from "./no-effect.ts";
import { isEntry } from "./plan-target.ts";

/** The last step that left its window as it was, per run. */
const idle = new WeakMap<object, string>();

/**
 * Selecting an entry of a list, and a press that did no more than select one: they work at once or
 * not at all, send nothing, and the window shows what is selected. Every other step may be slow,
 * reach somebody, or change what no window shows (a copy, a setting), and is always sent.
 */
export function repeatable(context: ComputerRunContext, input: ComputerInput): string | undefined {
  if (input.tool !== "ui_action") return undefined;
  const { action, elementId, app, window, value } = input.args;
  if ((action !== "select" && action !== "press") || elementId === undefined) return undefined;
  if (!isEntry(context.computerElements?.get(elementId))) return undefined;
  return JSON.stringify([app.toLowerCase(), window ?? "", action, elementId, value ?? ""]);
}

/** Whether this very step was the last one and changed nothing. Any other step ends that. */
export function wasIdle(context: ComputerRunContext, step: string | undefined) {
  const same = step !== undefined && idle.get(context) === step;
  idle.delete(context);
  return same;
}

export const noteIdle = (context: ComputerRunContext, step: string) => {
  idle.set(context, step);
};

export function sameStepText(context: ComputerRunContext, input: ComputerInput) {
  const way = wayFor(input);
  const en = `Not sent again: the same step changed nothing just now, and the window still looks the same. ${way.en}`;
  return context.language === "zh"
    ? `没有再发一次：同样的一步刚才什么都没有改变，窗口现在还是那样。${way.zh} / ${en}`
    : en;
}
