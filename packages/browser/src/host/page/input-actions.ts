import { keyComboTypes, RpcError, RpcErrorCodes } from "@pibot/browser-contract/full";
import type { Cdp } from "../cdp.ts";
import { SECRET_FIELD } from "./actions.ts";
import { press } from "./editor-input.ts";
import type { RefTable } from "./snapshot.ts";

const fail = (message: string) => new RpcError(RpcErrorCodes.invalidParams, message);

async function objectOfRef(cdp: Cdp, refs: RefTable, ref: string) {
  const backendNodeId = refs.node(ref);
  if (backendNodeId === undefined) throw fail("browser_ref_not_found");
  const { object } = await cdp
    .send<{ object: { objectId?: string } }>("DOM.resolveNode", { backendNodeId })
    .catch(() => ({ object: {} as { objectId?: string } }));
  if (!object.objectId) throw fail("browser_ref_not_found");
  return { backendNodeId, objectId: object.objectId };
}

async function callOn<T>(cdp: Cdp, objectId: string, fn: string) {
  const { result } = await cdp.send<{ result: { value?: unknown } }>("Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: fn,
    returnByValue: true,
  });
  return result.value as T;
}

/**
 * One key combination as trusted input, after focusing `ref`. Combinations that would type
 * characters are refused in password, one-time-code and card fields, like `type` is.
 */
export async function pressKeys(
  cdp: Cdp,
  refs: RefTable,
  ref: string | undefined,
  keys: readonly string[],
  mac: boolean,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const typing = keyComboTypes(keys, mac);
  if (ref) {
    const { backendNodeId, objectId } = await objectOfRef(cdp, refs, ref);
    if (typing && (await callOn<boolean>(cdp, objectId, SECRET_FIELD)))
      throw fail("browser_secret_field");
    signal?.throwIfAborted();
    await cdp.send("DOM.focus", { backendNodeId }).catch(() => {
      throw fail("browser_ref_not_editable");
    });
  } else if (typing) {
    const { result } = await cdp.send<{ result: { value?: unknown } }>("Runtime.evaluate", {
      expression: `(${SECRET_FIELD}).call(document.activeElement)`,
      returnByValue: true,
    });
    if (result.value === true) throw fail("browser_secret_field");
  }
  // A page whose window is not focused (the Bot browser works out of the user's way) never
  // receives key events; focus emulation makes it behave as focused for this tab only.
  signal?.throwIfAborted();
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {
    // Older engines without the command still deliver keys to a focused window.
  });
  await press(cdp, keys, mac, signal);
}

/**
 * Waits for a response whose URL contains `fragment`. Only the match and its status code are
 * kept: never headers, bodies or cookies. The tab's diagnostics already enabled the Network domain.
 */
export function waitForResponse(
  cdp: Cdp,
  fragment: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ matched: boolean; status?: number }> {
  return new Promise((resolve) => {
    let off: () => void = () => undefined;
    const done = (value: { matched: boolean; status?: number }) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", aborted);
      off();
      resolve(value);
    };
    const aborted = () => done({ matched: false });
    const timer = setTimeout(() => done({ matched: false }), timeoutMs);
    signal?.addEventListener("abort", aborted, { once: true });
    off = cdp.on("Network.responseReceived", (raw) => {
      const response = (raw as { response?: { url?: unknown; status?: unknown } }).response;
      if (typeof response?.url !== "string" || !response.url.includes(fragment)) return;
      const status = typeof response.status === "number" ? Math.trunc(response.status) : undefined;
      done({
        matched: true,
        ...(status !== undefined && status >= 0 && status <= 999 ? { status } : {}),
      });
    });
  });
}
