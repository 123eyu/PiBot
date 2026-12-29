import { isOverlayHost, overlayMessage, overlayPoint } from "./agent-overlay.ts";
import { asBot, botTyping } from "./agent-shield.ts";
import { fileChooserBlockedSince, guardFileChooser } from "./file-chooser-guard.ts";

const REF_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "option",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "treeitem",
  "textarea",
  "PopUpButton",
]);
const STATES = ["checked", "selected", "expanded", "disabled", "required", "invalid", "pressed"];
// A form field has no text of its own (textContent is ""), so without this every input was listed
// as "" and a Bot could not tell a code box from the search box. What a field contains is never
// used as its name: it can hold what the person typed.
function fieldName(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) {
  const labelledBy = (element.getAttribute("aria-labelledby") ?? "")
    .split(/\s+/)
    .map((id) => (id ? document.getElementById(id)?.innerText : undefined))
    .filter(Boolean)
    .join(" ");
  const labels = Array.from(element.labels ?? [])
    .map((label) => label.innerText)
    .join(" ");
  const placeholder = "placeholder" in element ? element.placeholder : "";
  return [labelledBy, labels, placeholder, element.title].find((text) => text?.trim()) ?? "";
}
function named(element: Element): string {
  const label = element.getAttribute("aria-label");
  const name =
    label ||
    (element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
      ? fieldName(element)
      : element.textContent?.trim() || element.getAttribute("title")) ||
    "";
  return name.trim().replace(/\s+/g, " ");
}
/** The ARIA role a screen reader would announce: explicit, else the element's implicit one. */
function roleOf(element: Element): string | undefined {
  const explicit = element.getAttribute("role")?.split(" ")[0];
  if (explicit) return explicit;
  if (element instanceof HTMLAnchorElement)
    return element.hasAttribute("href") ? "link" : undefined;
  if (element instanceof HTMLButtonElement) return "button";
  if (element instanceof HTMLTextAreaElement) return "textbox";
  if (element instanceof HTMLSelectElement) return element.multiple ? "listbox" : "combobox";
  if (element instanceof HTMLInputElement) {
    if (element.type === "hidden") return undefined;
    const byType: Record<string, string> = {
      checkbox: "checkbox",
      radio: "radio",
      range: "slider",
      number: "spinbutton",
      search: "searchbox",
      button: "button",
      submit: "button",
      reset: "button",
      image: "button",
    };
    return byType[element.type] ?? "textbox";
  }
  return undefined;
}
/**
 * Controls a site draws itself (a div or span with a pointer cursor, a tab stop or an onclick),
 * such as a custom agreement checkbox or a "send code" link, have no role and would otherwise be
 * invisible. Same rules as the Bot browser's snapshot, minus listener detection, which content
 * scripts cannot do: only visible ones in the viewport, the control itself and not every child
 * that inherits its cursor, and a bounded walk so a large page stays cheap.
 */
function customClickables(listed: ReadonlySet<Element>): HTMLElement[] {
  const found: HTMLElement[] = [];
  const walk = document.createTreeWalker(document.body ?? document, NodeFilter.SHOW_ELEMENT);
  let seen = 0;
  for (
    let node = walk.nextNode();
    node && ++seen <= 5000 && found.length < 80;
    node = walk.nextNode()
  ) {
    const element = node as HTMLElement;
    if (
      !(element instanceof HTMLElement) ||
      listed.has(element) ||
      isOverlayHost(element) ||
      /^(SCRIPT|STYLE|INPUT|TEXTAREA|SELECT|OPTION|BUTTON|A|BODY|HTML)$/.test(element.tagName) ||
      element.isContentEditable ||
      element.closest("button,a[href]")
    )
      continue;
    const style = getComputedStyle(element);
    const pointer = style.cursor === "pointer";
    if (!pointer && element.tabIndex < 0 && !element.hasAttribute("onclick")) continue;
    const parent = element.parentElement;
    if (
      pointer &&
      element.tabIndex < 0 &&
      !element.hasAttribute("onclick") &&
      parent &&
      getComputedStyle(parent).cursor === "pointer"
    )
      continue;
    const box = element.getBoundingClientRect();
    if (
      !box.width ||
      !box.height ||
      style.visibility !== "visible" ||
      style.display === "none" ||
      style.pointerEvents === "none" ||
      box.bottom <= 0 ||
      box.right <= 0 ||
      box.top >= innerHeight ||
      box.left >= innerWidth
    )
      continue;
    found.push(element);
  }
  return found;
}
// Pages can replace an entire form with a clone, including all our data
// attributes. Only nodes that participated in the snapshot can answer its refs.
let snapshotRefs = new WeakMap<Element, string>();
const uploadMarks = new WeakMap<HTMLInputElement, string>();

function snapshot() {
  snapshotRefs = new WeakMap();
  let next = 1;
  const lines: string[] = [];
  const listed = new Set<Element>();
  // Refs from an earlier snapshot would let a stale element answer a new ref.
  for (const old of Array.from(document.querySelectorAll<HTMLElement>("[data-pibot-ref]")))
    delete old.dataset.pibotRef;
  for (const element of Array.from(
    document.querySelectorAll<Element>("button,a,input,textarea,select,[role]"),
  )) {
    const role = roleOf(element);
    if (!role || !REF_ROLES.has(role)) {
      // A button may own a hidden input with role=presentation and no public ref.
      if (isFileInput(element)) snapshotRefs.set(element, "");
      continue;
    }
    const ref = `e${next++}`;
    (element as HTMLElement).dataset.pibotRef = ref;
    snapshotRefs.set(element, ref);
    listed.add(element);
    const states = STATES.filter((state) => element.getAttribute(`aria-${state}`) === "true").join(
      " ",
    );
    lines.push(
      `${role} "${named(element).slice(0, 500)}"${states ? ` [${states}]` : ""} [ref=${ref}]`,
    );
  }
  for (const element of customClickables(listed)) {
    const ref = `e${next++}`;
    element.dataset.pibotRef = ref;
    snapshotRefs.set(element, ref);
    const own = (
      element.getAttribute("aria-label") ??
      element.getAttribute("title") ??
      element.innerText ??
      ""
    ).trim();
    // An icon-only control (a drawn checkbox) is named by the text around it.
    const name = (own || (element.parentElement?.innerText ?? "").trim())
      .replace(/\s+/g, " ")
      .slice(0, 200);
    lines.push(`clickable "${name}" [ref=${ref}]`);
  }
  return {
    tree: lines.join("\n"),
    text: (document.body.innerText ?? "").slice(0, 200_000),
    refs: lines.length,
  };
}
function byRef(ref: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-pibot-ref="${CSS.escape(ref)}"]`);
  if (!element || snapshotRefs.get(element) !== ref)
    throw Object.assign(new Error("Element was not found"), { code: "browser_ref_not_found" });
  return element;
}
const EDITABLE = '[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]';
const valueField = (element: Element): element is HTMLInputElement | HTMLTextAreaElement =>
  element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
/**
 * The element that holds the text: the field itself, or the root of the rich editor the ref is
 * in (or wraps, when the snapshot named a role=textbox container around it).
 */
function editTarget(element: HTMLElement): HTMLElement {
  if (valueField(element)) return element;
  let root: HTMLElement = element;
  if (!root.isContentEditable)
    root =
      root.querySelector<HTMLElement>(EDITABLE) ??
      root.shadowRoot?.querySelector<HTMLElement>(EDITABLE) ??
      root;
  while (root.parentElement?.isContentEditable) root = root.parentElement;
  return root;
}
const richEditor = (element: HTMLElement) => !valueField(element) && element.isContentEditable;
function readField(element: HTMLElement): string | null {
  if (valueField(element)) return element.value;
  return element.isContentEditable ? element.innerText : null;
}
/** Focus and select everything the field holds, so the next input replaces it. */
function selectField(element: HTMLElement) {
  element.focus();
  if (valueField(element)) {
    element.select();
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
const isFileInput = (element: Element | null | undefined): element is HTMLInputElement =>
  element instanceof HTMLInputElement && element.type === "file";
/**
 * The file input an upload goes to: the element itself, or the hidden input behind an "Upload"
 * button or drop area (inside it, its label's control, or the only one in a nearby container).
 * Sites hide the real input, so the snapshot usually names only the button.
 */
function fileInputFor(element: Element): HTMLInputElement | undefined {
  if (isFileInput(element)) return element;
  const inside = element.querySelectorAll('input[type="file"]');
  if (inside.length === 1) return inside[0] as HTMLInputElement;
  const label = element.closest("label");
  if (label && isFileInput(label.control)) return label.control;
  let container = element.parentElement;
  for (let depth = 0; container && depth < 6; depth++, container = container.parentElement) {
    const found = container.querySelectorAll('input[type="file"]');
    if (found.length === 1) return found[0] as HTMLInputElement;
    if (found.length > 1) return undefined;
  }
  const all = document.querySelectorAll('input[type="file"]');
  return all.length === 1 ? (all[0] as HTMLInputElement) : undefined;
}
/** Puts files on the input the way a person's choice does: its file list, then input and change. */
function setFiles(input: HTMLInputElement, files: { name: string; type: string; data: string }[]) {
  const transfer = new DataTransfer();
  for (const file of files) {
    const binary = atob(file.data);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    transfer.items.add(new File([bytes], file.name, { type: file.type, lastModified: Date.now() }));
  }
  input.files = transfer.files;
  input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}
/**
 * Rich editors (Lexical, Draft.js, ProseMirror, Slate) build their own paragraphs from a pasted
 * text/plain, which typed input with line breaks does not get right. A plain contenteditable
 * ignores a script's paste; the event then comes back not handled.
 */
function pasteInto(element: HTMLElement, text: string): boolean {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  const event = new ClipboardEvent("paste", {
    clipboardData: data,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  element.dispatchEvent(event);
  return event.defaultPrevented;
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const plain = (value: string | null) => (value ?? "").replace(/\s+/g, " ").trim();
/** Without trusted input (Firefox): script editing, cleared first so nothing is typed twice. */
async function typeRich(element: HTMLElement, text: string) {
  const clear = async () => {
    selectField(element);
    document.execCommand("delete");
    await pause(50);
    return !plain(readField(element));
  };
  if (!(await clear()) || !text) return;
  const handled = pasteInto(element, text);
  await pause(150);
  if (plain(readField(element)) === plain(text)) return;
  if ((handled || plain(readField(element))) && !(await clear())) return;
  const lines = text.split(/\r\n|\r|\n/);
  for (const [index, line] of lines.entries()) {
    if (line) document.execCommand("insertText", false, line);
    if (index < lines.length - 1 && !document.execCommand("insertLineBreak"))
      document.execCommand("insertParagraph");
  }
}
function input(element: HTMLElement, text: string) {
  // Replace, never add at the caret: a retry used to put the same text in again.
  selectField(element);
  const inserted = text
    ? document.execCommand("insertText", false, text)
    : document.execCommand("delete");
  if (!inserted) {
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      const setter = Object.getOwnPropertyDescriptor(element.constructor.prototype, "value")?.set;
      setter?.call(element, text);
    } else element.textContent = text;
    element.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }),
    );
  }
}
/** Password, one-time-code and card fields never receive Bot input, trusted or not. */
function secretField(element: Element | null) {
  return (
    element instanceof HTMLInputElement &&
    (element.type === "password" ||
      /(password|one-time-code|cc-number|cc-csc|cc-exp)/i.test(element.autocomplete || ""))
  );
}
function refuseSecret(element: Element | null) {
  if (secretField(element))
    throw Object.assign(new Error("Password, code and card fields are refused"), {
      code: "browser_secret_field",
    });
}
function submitFrom(element: HTMLElement) {
  const form = element.closest("form");
  if (form) form.requestSubmit();
  else
    for (const type of ["keydown", "keypress", "keyup"])
      element.dispatchEvent(
        new KeyboardEvent(type, { key: "Enter", code: "Enter", bubbles: true }),
      );
}
function click(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
    element.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        button: 0,
      }),
    );
  element.click();
}
/** Methods that only read the page: they neither act for the Bot nor hold the shield open. */
const READING = new Set([
  "snapshot",
  "inspect",
  "editKind",
  "readValue",
  "activeSecret",
  "wait",
  "fileChooser",
]);
async function action(method: string, params: Record<string, unknown>) {
  if (method === "overlay") {
    if (typeof params.input === "boolean") {
      botTyping(params.input);
      return {};
    }
    return overlayMessage(params);
  }
  // Any Bot action may leave the page a few seconds of user activation; no picker opens in them.
  guardFileChooser();
  if (READING.has(method)) return pageAction(method, params);
  return asBot(() => pageAction(method, params));
}
async function pageAction(method: string, params: Record<string, unknown>) {
  if (method === "snapshot") return snapshot();
  if (method === "fileChooser")
    return { blocked: fileChooserBlockedSince(Number(params.since) || 0) };
  if (method === "back") {
    history.back();
    return {};
  }
  if (method === "click") {
    const element = byRef(String(params.ref));
    overlayPoint(element, "click");
    const started = Date.now();
    click(element);
    // A page often opens its hidden file input a moment after the button's own click.
    await pause(150);
    if (fileChooserBlockedSince(started))
      throw Object.assign(new Error("This control opens the system file picker"), {
        code: "browser_file_chooser",
      });
    return snapshot();
  }
  if (method === "inspect") {
    const element = byRef(String(params.ref));
    const link = element.closest("a[href]") as HTMLAnchorElement | null;
    const href = link && !/^javascript:/i.test(link.getAttribute("href") ?? "") ? link.href : null;
    const control = element as HTMLButtonElement | HTMLInputElement;
    const form = "form" in control ? control.form : element.closest("form");
    const submitter =
      (element instanceof HTMLButtonElement && (element.type || "submit") === "submit") ||
      (element instanceof HTMLInputElement && ["submit", "image"].includes(element.type));
    // A text field submits its form on Enter; the host asks only when `type` sends Enter.
    const textEntry =
      element instanceof HTMLInputElement &&
      !["button", "checkbox", "radio"].includes(element.type);
    const submits = !!form && (submitter || (textEntry && params.action !== "click"));
    // A button's formAction property falls back to the page address; only its own attribute
    // overrides the form's action.
    const action =
      submitter && element.hasAttribute("formaction")
        ? (element as HTMLButtonElement).formAction
        : form
          ? form.action
          : "";
    return {
      href,
      submits,
      formAction: submits ? action || location.href : null,
      pageUrl: location.href,
    };
  }
  if (method === "type") {
    const element = byRef(String(params.ref));
    refuseSecret(element);
    const field = editTarget(element);
    overlayPoint(field, "type");
    if (richEditor(field)) await typeRich(field, String(params.text));
    else input(field, String(params.text));
    if (params.submit === true) submitFrom(element);
    return snapshot();
  }
  if (method === "editKind") {
    const element = byRef(String(params.ref));
    refuseSecret(element);
    const field = editTarget(element);
    return { kind: valueField(field) ? "value" : richEditor(field) ? "rich" : "other" };
  }
  if (method === "paste") {
    const field = editTarget(byRef(String(params.ref)));
    if (!richEditor(field)) return { handled: false };
    field.focus();
    return { handled: pasteInto(field, String(params.text)) };
  }
  // The steps below serve the background's trusted (debugger) input; none reads page content
  // beyond the one field the Bot just typed into.
  if (method === "readValue") return { value: readField(editTarget(byRef(String(params.ref)))) };
  if (method === "focusEdit") {
    const element = byRef(String(params.ref));
    refuseSecret(element);
    const field = editTarget(element);
    overlayPoint(field, "type");
    if (valueField(field) || field.isContentEditable) selectField(field);
    else field.focus();
    return {};
  }
  if (method === "focus") {
    const element = byRef(String(params.ref));
    if (params.typing === true) refuseSecret(element);
    overlayPoint(element, params.typing === true ? "type" : "click");
    element.focus();
    return {};
  }
  if (method === "activeSecret") return { secret: secretField(document.activeElement) };
  if (method === "submit") {
    submitFrom(byRef(String(params.ref)));
    return {};
  }
  if (method === "markFile") {
    const input = fileInputFor(byRef(String(params.ref)));
    if (!input)
      throw Object.assign(new Error("Not a file input"), { code: "browser_not_file_input" });
    if (!snapshotRefs.has(input))
      throw Object.assign(new Error("The file input was replaced"), {
        code: "browser_ref_not_found",
      });
    uploadMarks.set(input, String(params.nonce));
    input.setAttribute("data-pibot-upload", String(params.nonce));
    return {};
  }
  if (method === "setFiles" || method === "verifyFile") {
    const inputs = document.querySelectorAll(
      `input[type="file"][data-pibot-upload="${CSS.escape(String(params.nonce))}"]`,
    );
    const input = inputs[0];
    if (inputs.length !== 1 || !isFileInput(input) || uploadMarks.get(input) !== params.nonce)
      throw Object.assign(new Error("The file input was not found"), {
        code: "browser_ref_not_found",
      });
    if (method === "verifyFile") return {};
    uploadMarks.delete(input);
    setFiles(input, params.files as { name: string; type: string; data: string }[]);
    return {};
  }
  if (method === "unmarkFile") {
    for (const element of Array.from(
      document.querySelectorAll(`[data-pibot-upload="${CSS.escape(String(params.nonce))}"]`),
    )) {
      if (isFileInput(element)) uploadMarks.delete(element);
      element.removeAttribute("data-pibot-upload");
    }
    return {};
  }
  if (method === "select") {
    const element = byRef(String(params.ref));
    if (!(element instanceof HTMLSelectElement))
      throw Object.assign(new Error("Not a select"), { code: "browser_ref_not_found" });
    overlayPoint(element, "click");
    element.value = String(params.value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return snapshot();
  }
  if (method === "scroll") {
    window.scrollBy({
      top:
        params.direction === "down"
          ? Number(params.amount ?? 600)
          : params.direction === "up"
            ? -Number(params.amount ?? 600)
            : 0,
      left:
        params.direction === "right"
          ? Number(params.amount ?? 600)
          : params.direction === "left"
            ? -Number(params.amount ?? 600)
            : 0,
    });
    overlayPoint(undefined, "scroll");
    return snapshot();
  }
  if (method === "upload")
    throw Object.assign(new Error("File chooser requires host mediation"), {
      code: "browser_upload_unsupported",
    });
  if (method === "wait") {
    const deadline = Date.now() + Number(params.timeoutMs ?? 5000);
    while (Date.now() < deadline) {
      const current = snapshot();
      if (params.for === "text" && current.text.includes(String(params.value)))
        return { ...current, matched: true };
      if (
        params.for === "ref" &&
        document.querySelector(`[data-pibot-ref="${CSS.escape(String(params.value))}"]`)
      )
        return { ...current, matched: true };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return { ...snapshot(), matched: false };
  }
  return snapshot();
}
const onMessage = (
  raw: unknown,
  _sender: { id?: string },
  sendResponse: (value: unknown) => void,
) => {
  const message =
    typeof raw === "object" && raw !== null
      ? (raw as { method?: string; [key: string]: unknown })
      : {};
  void action(message.method ?? "snapshot", message)
    .then(sendResponse)
    .catch((failure: unknown) => {
      const known = failure as { code?: unknown; message?: unknown };
      sendResponse({
        error: {
          code: typeof known.code === "string" ? known.code : "browser_internal",
          message: typeof known.message === "string" ? known.message : "Page operation failed",
        },
      });
    });
  return true;
};
/**
 * The background injects this script again when a message found no listener; a page where it
 * was already running then had two, and every click or text happened twice. Keep exactly one.
 */
const registry = globalThis as typeof globalThis & { __pibotContentListener?: typeof onMessage };
if (registry.__pibotContentListener) {
  try {
    chrome.runtime.onMessage.removeListener(registry.__pibotContentListener);
  } catch {
    // Registered by a copy from before the extension updated: that one hears nothing anymore.
  }
}
registry.__pibotContentListener = onMessage;
chrome.runtime.onMessage.addListener(onMessage);
