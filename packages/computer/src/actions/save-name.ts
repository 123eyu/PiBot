import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import type { AppInfo, Rect, WindowInfo } from "../core/types.ts";
import { normalizedKeys } from "../guard/foreground.ts";
import { knownFields, wasAmong } from "./list-focus.ts";
import { PAGE } from "./refused-text.ts";
import { FINDER } from "./rename-field.ts";
import { near } from "./secure-input.ts";

/**
 * The field for the file's name in a save panel. The app selects the name it proposes because the
 * person is to type over it, so there the old text is meant to go.
 */
const OPEN_FOR_MS = 60_000;
const SAVES_BY_NAME = /^(?:save|存储|保存|另存|儲存)/i;

export interface Saving {
  runId: string;
  pid: number;
  window: string;
  at: number;
  /** The windows that had been read by then: a panel of its own is none of them. */
  windows: ReadonlySet<string>;
  /** What had the keyboard: null for no field, "unknown" without an answer. */
  before: Rect | null | "unknown";
  fields: Rect[] | "unknown";
}

const time = (ctx: ServiceContext) => ctx.now?.() ?? Date.now();

export const nameSaves = (name: string | undefined) => SAVES_BY_NAME.test(name?.trim() ?? "");
export const keysSave = (platform: string, combo: readonly string[] | undefined) => {
  const keys = normalizedKeys(combo ?? []).filter((key) => key !== "shift");
  return (
    keys.length === 2 && keys.includes(platform === "darwin" ? "cmd" : "ctrl") && keys.includes("s")
  );
};

/** Reads what there is before a step that asks to save; the answer notes that step once it is out. */
export async function beforeSaving(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  window: WindowInfo,
): Promise<() => void> {
  if (app.id.toLowerCase() === FINDER) return () => {};
  const focus = await ctx.driver
    .focusedInput?.(window.pid, call.signal)
    .catch(() => "unknown" as const);
  call.signal.throwIfAborted();
  const saving = {
    runId: call.scope.runId,
    pid: window.pid,
    window: windowKey(window),
    windows: new Set(ctx.elements.keys()),
    before: focus === undefined || focus === "unknown" ? "unknown" : (focus?.frame ?? null),
    fields: knownFields(ctx, window),
  } as const;
  return () => {
    ctx.saving = { ...saving, at: time(ctx) };
  };
}

/** Whether a field came up after this run asked to save: the first text into it is the name. */
export function isSaveName(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  asked: Saving | undefined,
  { frame, chain }: { frame?: Rect | undefined; chain?: readonly string[] | undefined },
) {
  // A page has buttons called Save too, and then moves its fields: none of them is new.
  if (chain?.some((up) => PAGE.test(up.split("\u0000")[0] ?? ""))) return false;
  if (asked?.runId !== call.scope.runId || asked.pid !== window.pid || !frame) return false;
  if (time(ctx) - asked.at > OPEN_FOR_MS) return false;
  if (asked.window !== windowKey(window)) return !asked.windows.has(windowKey(window));
  if (asked.fields !== "unknown") return !wasAmong(asked.fields, { frame });
  return asked.before !== "unknown" && !(asked.before && near(asked.before, frame));
}
