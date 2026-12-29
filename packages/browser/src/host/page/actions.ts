import { RpcError, RpcErrorCodes } from "@pibot/browser-contract/full";
import type { Cdp } from "../cdp.ts";
import type { BotTab } from "../tab.ts";
import type { Mark } from "./phases.ts";
import { screenshotPage } from "./screenshot.ts";
import type { RefTable } from "./snapshot.ts";

export { screenshotPage } from "./screenshot.ts";

const fail = (message: string, code: number = RpcErrorCodes.invalidParams) =>
  new RpcError(code, message);

function nodeOf(refs: RefTable, ref: string) {
  const backendNodeId = refs.node(ref);
  // Refs die with their document; the model has to take a new snapshot.
  if (backendNodeId === undefined) throw fail("browser_ref_not_found");
  return backendNodeId;
}

async function objectOf(cdp: Cdp, backendNodeId: number) {
  try {
    const { object } = await cdp.send<{ object: { objectId?: string } }>("DOM.resolveNode", {
      backendNodeId,
    });
    if (!object.objectId) throw fail("browser_ref_not_found");
    return object.objectId;
  } catch (error) {
    if (error instanceof RpcError && error.code === RpcErrorCodes.timeout) throw error;
    throw fail("browser_ref_not_found");
  }
}

async function callOn<T>(cdp: Cdp, objectId: string, fn: string, args: unknown[] = []) {
  const { result, exceptionDetails } = await cdp.send<{
    result: { value?: unknown };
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

async function center(cdp: Cdp, backendNodeId: number) {
  await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(() => {
    // Some nodes (e.g. inside closed shadow roots) cannot scroll; quads still decide visibility.
  });
  const { quads } = await cdp
    .send<{ quads: number[][] }>("DOM.getContentQuads", { backendNodeId })
    .catch(() => ({ quads: [] as number[][] }));
  const quad = quads.find((q) => q.length === 8);
  if (!quad) throw fail("browser_ref_not_visible");
  const xs = [quad[0], quad[2], quad[4], quad[6]] as number[];
  const ys = [quad[1], quad[3], quad[5], quad[7]] as number[];
  return { x: xs.reduce((a, b) => a + b) / 4, y: ys.reduce((a, b) => a + b) / 4 };
}

export async function clickRef(cdp: Cdp, refs: RefTable, ref: string, signal?: AbortSignal) {
  const { x, y } = await center(cdp, nodeOf(refs, ref));
  await clickPoint(cdp, { x, y }, signal);
  return { x, y };
}

/**
 * Where an element sits now, for the Bot cursor drawn over the overlay only. Best effort and
 * without scrolling: the cursor is decoration, so a node that cannot be measured just has none.
 */
export async function refPoint(cdp: Cdp, refs: RefTable, ref: string) {
  const backendNodeId = refs.node(ref);
  if (backendNodeId === undefined) return undefined;
  const { quads } = await cdp
    .send<{ quads: number[][] }>("DOM.getContentQuads", { backendNodeId })
    .catch(() => ({ quads: [] as number[][] }));
  const quad = quads.find((q) => q.length === 8);
  if (!quad) return undefined;
  const xs = [quad[0], quad[2], quad[4], quad[6]] as number[];
  const ys = [quad[1], quad[3], quad[5], quad[7]] as number[];
  return { x: xs.reduce((a, b) => a + b) / 4, y: ys.reduce((a, b) => a + b) / 4 };
}

export async function clickPoint(
  cdp: Cdp,
  { x, y }: { x: number; y: number },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  signal?.throwIfAborted();
  for (const type of ["mousePressed", "mouseReleased"])
    await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
}

export const SECRET_FIELD = `function () {
  return this instanceof HTMLInputElement &&
    (this.type === "password" || /(password|one-time-code|cc-number|cc-csc|cc-exp)/i.test(this.autocomplete || ""));
}`;

/** Check the hit-tested element without reading any field value. */
export async function refuseSecretPoint(cdp: Cdp, x: number, y: number) {
  const { backendNodeId } = await cdp.send<{ backendNodeId: number }>("DOM.getNodeForLocation", {
    x: Math.floor(x),
    y: Math.floor(y),
  });
  const objectId = await objectOf(cdp, backendNodeId);
  try {
    if (await callOn<boolean>(cdp, objectId, SECRET_FIELD)) throw fail("browser_secret_field");
  } finally {
    await cdp.send("Runtime.releaseObject", { objectId }).catch(() => undefined);
  }
}

export async function selectRef(
  cdp: Cdp,
  refs: RefTable,
  ref: string,
  value: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const objectId = await objectOf(cdp, nodeOf(refs, ref));
  signal?.throwIfAborted();
  const chosen = await callOn<string | null>(
    cdp,
    objectId,
    `function (wanted) {
      if (!(this instanceof HTMLSelectElement)) return null;
      const option = [...this.options].find((o) => o.value === wanted) ||
        [...this.options].find((o) => o.text.trim() === wanted.trim());
      if (!option || option.disabled) return null;
      this.value = option.value;
      this.dispatchEvent(new Event("input", { bubbles: true }));
      this.dispatchEvent(new Event("change", { bubbles: true }));
      return option.value;
    }`,
    [value],
  );
  if (chosen === null) throw fail("browser_option_not_found");
}

/**
 * The file input an upload goes to: the element itself, or the hidden input behind an "Upload"
 * button or drop area (inside it, its label's control, or the only one in a nearby container).
 * Sites hide the real input, so the snapshot usually names only the button.
 */
// CDP can still resolve a detached node. Never let its old ref select a replacement input.
const FILE_INPUT_FOR = `function () {
  if (!this.isConnected || this.ownerDocument !== document) return undefined;
  const isFile = (e) => e instanceof HTMLInputElement && e.type === "file";
  if (isFile(this)) return this;
  const inside = this.querySelectorAll('input[type="file"]');
  if (inside.length === 1) return inside[0];
  const label = this.closest("label");
  if (label && isFile(label.control)) return label.control;
  let box = this.parentElement;
  for (let depth = 0; box && depth < 6; depth++, box = box.parentElement) {
    const found = box.querySelectorAll('input[type="file"]');
    if (found.length === 1) return found[0];
    if (found.length > 1) return null;
  }
  const all = document.querySelectorAll('input[type="file"]');
  return all.length === 1 ? all[0] : null;
}`;

export async function uploadRef(
  cdp: Cdp,
  refs: RefTable,
  ref: string,
  files: string[],
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const objectId = await objectOf(cdp, nodeOf(refs, ref));
  const { result, exceptionDetails } = await cdp.send<{
    result: { objectId?: string; subtype?: string; type: string };
    exceptionDetails?: unknown;
  }>("Runtime.callFunctionOn", { objectId, functionDeclaration: FILE_INPUT_FOR });
  if (exceptionDetails) throw fail("browser_action_failed", RpcErrorCodes.unsupported);
  if (result.type === "undefined") throw fail("browser_ref_not_found");
  if (!result.objectId || result.subtype === "null") throw fail("browser_not_file_input");
  signal?.throwIfAborted();
  await cdp.send("DOM.setFileInputFiles", { files, objectId: result.objectId });
}

export async function scrollPage(cdp: Cdp, direction: string, amount = 600, signal?: AbortSignal) {
  const { cssLayoutViewport: view } = await cdp.send<{
    cssLayoutViewport: { clientWidth: number; clientHeight: number };
  }>("Page.getLayoutMetrics");
  const deltaX = direction === "left" ? -amount : direction === "right" ? amount : 0;
  const deltaY = direction === "up" ? -amount : direction === "down" ? amount : 0;
  const at = { x: view.clientWidth / 2, y: view.clientHeight / 2 };
  signal?.throwIfAborted();
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    ...at,
    deltaX,
    deltaY,
  });
  return at;
}

const timedOut = (error: unknown) =>
  error instanceof RpcError && error.code === RpcErrorCodes.timeout;

/** Capture hidden tabs from Chromium's surface instead of waiting for an OS compositor frame. */
export async function screenshotTab(
  tab: Pick<BotTab, "control" | "contents" | "repaint" | "visibleOnScreen" | "redrawForCapture">,
  fullPage: boolean,
  mark?: Mark,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  await tab.repaint();
  mark?.("repaint");
  const hidden = !tab.visibleOnScreen;
  if (hidden) {
    // Keep the macOS hidden-window repair: invalidate plus two animation frames prompts the
    // once-shown software compositor to draw again. It is harmless on Linux/Xvfb and Windows.
    tab.contents.invalidate();
    await tab.control
      .send(
        "Runtime.evaluate",
        {
          expression:
            "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(0))))",
          awaitPromise: true,
        },
        1000,
        signal,
      )
      // A page that cannot answer still gets its surface capture attempt; the timeout reports it.
      .catch(() => {});
    mark?.("frame");
  }
  const surfaceClip = fullPage || hidden;
  try {
    return await screenshotPage(tab.control, fullPage, surfaceClip, signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (!timedOut(error)) throw error;
  } finally {
    mark?.("capture");
  }
  signal?.throwIfAborted();
  await tab.redrawForCapture();
  signal?.throwIfAborted();
  mark?.("redraw");
  try {
    return await screenshotPage(tab.control, fullPage, surfaceClip, signal);
  } catch (error) {
    if (timedOut(error)) throw fail("browser_screenshot_frame_timeout", RpcErrorCodes.timeout);
    throw error;
  } finally {
    mark?.("capture_retry");
  }
}

export async function pageHasText(cdp: Cdp, value: string) {
  const { result } = await cdp.send<{ result: { value?: unknown } }>("Runtime.evaluate", {
    expression: `(() => { const t = document.body ? document.body.innerText : ""; return t.includes(${JSON.stringify(value)}); })()`,
    returnByValue: true,
  });
  return result.value === true;
}

export async function refVisible(cdp: Cdp, refs: RefTable, ref: string) {
  const backendNodeId = nodeOf(refs, ref);
  // Polling must not scroll the page, so only ask for the layout boxes.
  const { quads } = await cdp
    .send<{ quads: number[][] }>("DOM.getContentQuads", { backendNodeId })
    .catch(() => ({ quads: [] as number[][] }));
  return quads.some((q) => q.length === 8);
}
