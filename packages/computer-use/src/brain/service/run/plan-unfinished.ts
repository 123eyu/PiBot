import type { ComputerInput } from "@pibot/brain/kit";

/** What this run began on the computer and has not brought to its end, over all its calls. */
interface Unfinished {
  /** Something was copied or cut and not pasted since. */
  copied: boolean;
  /** Apps whose content was written or pasted into and not saved since. */
  wrote: Set<string>;
}
const byRun = new WeakMap<object, Unfinished>();

export const unfinishedIn = (context: object): Readonly<Unfinished> =>
  byRun.get(context) ?? { copied: false, wrote: new Set() };

const COPY = /^(?:copy|cut|拷贝|复制|剪切|拷貝|複製|剪下)(?=$|[\s"“「…])/i;
const PASTE = /^(?:paste|move items? here|粘贴|貼上|贴上|将项目移到这里|將項目移到這裡)/i;
const SAVE = /^(?:save|存储|保存|儲存|存檔)/i;

export const pastesItem = (item: string | undefined) => PASTE.test((item ?? "").trim());

/** Called for every step that went out, on its own or in a plan. */
export function noteStep(context: object, input: ComputerInput) {
  if (input.tool !== "keys" && input.tool !== "ui_action") return;
  const now = byRun.get(context) ?? { copied: false, wrote: new Set<string>() };
  const app = input.args.app.toLowerCase();
  const combo = input.tool === "keys" ? (input.args.combo ?? []).map((k) => k.toLowerCase()) : [];
  const last = combo.some((k) => /^(?:cmd|command|meta|ctrl|control|super)$/.test(k))
    ? combo.at(-1)
    : undefined;
  const item =
    input.tool === "ui_action" && input.args.action === "menu"
      ? (input.args.path?.at(-1) ?? "").trim()
      : "";
  const writes =
    input.tool === "keys"
      ? input.args.text !== undefined
      : input.args.action === "setValue" && input.args.value !== undefined;
  const pastes = last === "v" || pastesItem(item);
  if (last === "c" || last === "x" || COPY.test(item)) now.copied = true;
  if (pastes) now.copied = false;
  if (writes || pastes) now.wrote.add(app);
  if (last === "s" || SAVE.test(item)) now.wrote.delete(app);
  byRun.set(context, now);
}
