import {
  type BrowserTypeMismatchSchema,
  keyComboEvents,
  RpcError,
  RpcErrorCodes,
  sameTypedText,
  typedLines,
  typedMismatch,
} from "@pibot/browser-contract/full";
import type { z } from "zod";
import type { Cdp } from "../cdp.ts";
import { SECRET_FIELD } from "./actions.ts";
import type { RefTable } from "./snapshot.ts";

type Mismatch = z.infer<typeof BrowserTypeMismatchSchema>;
export type TypeOutcome = { verified?: boolean; mismatch?: Mismatch };

const fail = (message: string, code: number = RpcErrorCodes.invalidParams) =>
  new RpcError(code, message);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const EDITABLE = '[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]';
// The element that holds the text: the field itself, or the root of the rich editor the ref is
// in (or wraps, when the snapshot named a role=textbox container around it).
const EDIT_ROOT = `function () {
  if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) return this;
  let root = this;
  if (!root.isContentEditable)
    root = root.querySelector('${EDITABLE}') ||
      (root.shadowRoot && root.shadowRoot.querySelector('${EDITABLE}')) || root;
  while (root.parentElement && root.parentElement.isContentEditable) root = root.parentElement;
  return root;
}`;
const EDIT_KIND = `function () {
  if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) return "value";
  return this.isContentEditable ? "rich" : "other";
}`;
// Only the field's own value or editable text: what `type` just wrote, read back to compare.
const FIELD_VALUE = `function () {
  if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) return this.value;
  if (this.isContentEditable) return this.innerText;
  return null;
}`;
const SELECT_FIELD = `function () {
  this.focus();
  if (typeof this.select === "function") { this.select(); return; }
  const range = document.createRange();
  range.selectNodeContents(this);
  const selection = window.getSelection();
  if (selection) { selection.removeAllRanges(); selection.addRange(range); }
}`;
// Editors (Lexical, Draft.js, ProseMirror, Slate) build their own paragraphs from a pasted
// text/plain, which typed input with line breaks does not get right. A plain contenteditable
// ignores a script's paste, which the unhandled event says.
const PASTE = `function (text) {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  const event = new ClipboardEvent("paste", {
    clipboardData: data, bubbles: true, cancelable: true, composed: true,
  });
  this.dispatchEvent(event);
  return event.defaultPrevented;
}`;

async function call<T>(cdp: Cdp, objectId: string, fn: string, args: unknown[] = []) {
  const { result, exceptionDetails } = await cdp.send<{
    result: { value?: unknown; objectId?: string };
    exceptionDetails?: unknown;
  }>("Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: fn,
    arguments: args.map((value) => ({ value })),
    returnByValue: true,
  });
  if (exceptionDetails) throw fail("browser_action_failed", RpcErrorCodes.unsupported);
  return result.value as T;
}

async function editRoot(cdp: Cdp, objectId: string) {
  const { result } = await cdp.send<{ result: { objectId?: string } }>("Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: EDIT_ROOT,
  });
  return result.objectId ?? objectId;
}

export async function press(cdp: Cdp, keys: readonly string[], mac: boolean, signal?: AbortSignal) {
  // Release only keys already down. A later key in the same chord can be Enter.
  const down = new Set<string>();
  for (const event of keyComboEvents(keys, mac)) {
    if (signal?.aborted && (event.type !== "keyUp" || !down.has(event.key))) continue;
    await cdp.send("Input.dispatchKeyEvent", { ...event });
    if (event.type === "keyUp") down.delete(event.key);
    else down.add(event.key);
  }
  signal?.throwIfAborted();
}

function outcome(read: string | null | undefined, text: string): TypeOutcome {
  if (typeof read !== "string") return {};
  return sameTypedText(read, text)
    ? { verified: true }
    : { verified: false, mismatch: typedMismatch(read, text) };
}

/**
 * A rich editor gets its old content selected and deleted with trusted keys, checked empty
 * (otherwise nothing is typed, so a retry can never add the text twice), then the text as a
 * paste; when the editor ignores that or keeps something else, it is cleared again and the text
 * goes in line by line with Shift+Enter between lines (never Enter, which sends in chat boxes).
 */
async function typeRich(
  cdp: Cdp,
  root: string,
  text: string,
  mac: boolean,
  signal?: AbortSignal,
): Promise<TypeOutcome> {
  const read = async () => (await call<string | null>(cdp, root, FIELD_VALUE)) ?? "";
  const clear = async () => {
    signal?.throwIfAborted();
    await call(cdp, root, SELECT_FIELD);
    await press(cdp, ["cmd", "a"], mac, signal);
    await press(cdp, ["backspace"], mac, signal);
    await pause(80);
    return !(await read()).trim();
  };
  if (!(await clear()) && !(await clear())) return { verified: false, mismatch: "not_cleared" };
  if (!text) return { verified: true };
  signal?.throwIfAborted();
  const handled = await call<boolean>(cdp, root, PASTE, [text]);
  await pause(200);
  const pasted = await read();
  if (sameTypedText(pasted, text)) return { verified: true };
  if ((handled || pasted.trim()) && !(await clear())) return outcome(pasted, text);
  const lines = typedLines(text);
  for (const [index, line] of lines.entries()) {
    signal?.throwIfAborted();
    if (line) await cdp.send("Input.insertText", { text: line });
    if (index < lines.length - 1) await press(cdp, ["shift", "enter"], mac, signal);
  }
  await pause(200);
  return outcome(await read(), text);
}

/**
 * Replaces the field's text with `text` and reads it back. Plain fields take the text as one
 * trusted insert over their selected value; rich editors are handled by `typeRich`.
 */
export async function typeRef(
  cdp: Cdp,
  refs: RefTable,
  ref: string,
  text: string,
  mac: boolean,
  signal?: AbortSignal,
): Promise<TypeOutcome> {
  signal?.throwIfAborted();
  const backendNodeId = refs.node(ref);
  if (backendNodeId === undefined) throw fail("browser_ref_not_found");
  const { object } = await cdp
    .send<{ object: { objectId?: string } }>("DOM.resolveNode", { backendNodeId })
    .catch(() => ({ object: {} as { objectId?: string } }));
  if (!object.objectId) throw fail("browser_ref_not_found");
  // Logins happen only by user takeover; secret fields never receive Bot input.
  if (await call<boolean>(cdp, object.objectId, SECRET_FIELD)) throw fail("browser_secret_field");
  signal?.throwIfAborted();
  await cdp.send("DOM.focus", { backendNodeId }).catch(() => {
    throw fail("browser_ref_not_editable");
  });
  const root = await editRoot(cdp, object.objectId);
  // A window that is not focused (the Bot browser works out of the user's way) drops key events.
  signal?.throwIfAborted();
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {
    // Older engines without the command still deliver keys to a focused window.
  });
  if ((await call<string>(cdp, root, EDIT_KIND)) === "rich")
    return typeRich(cdp, root, text, mac, signal);
  signal?.throwIfAborted();
  await call(cdp, root, SELECT_FIELD);
  signal?.throwIfAborted();
  if (text) await cdp.send("Input.insertText", { text });
  else await press(cdp, ["delete"], mac, signal);
  try {
    return outcome(await call<string | null>(cdp, root, FIELD_VALUE), text);
  } catch {
    // A field that went away (the page reacted by navigating) cannot be read: no verdict.
    return {};
  }
}
