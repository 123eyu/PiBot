import type { HostComputerParams, HostComputerResults } from "@pibot/protocol-base";
import { type Call, resolveApp, type ServiceContext } from "../core/context.ts";
import { defaultDisposition, failure } from "../core/errors.ts";
import { keys, resolveInputWindow, uiAction } from "./input.ts";
import { tracksField } from "./last-field.ts";
import { clearsRefusedText } from "./refused-text.ts";

/**
 * macOS actions answer as soon as their input is delivered (the Cua driver skips its window
 * watch), so an item that can change the window gets this long to react before the next item
 * reads the tree. Cua spaces the steps of its own batches the same way.
 */
const SETTLE_AFTER_PRESS_MS = 100;
const CHANGES_WINDOW = new Set(["press", "select", "showMenu"]);
type Step = Extract<
  HostComputerParams["host.computer.uiAction"],
  { action: "batch" }
>["actions"][number];
/** A pressed key (Enter in a form, an arrow on a list) can change the window as a press does. */
const changesWindow = (step: Step | undefined) =>
  !!step && (step.action === "keys" ? step.combo !== undefined : CHANGES_WINDOW.has(step.action));

function settle(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, SETTLE_AFTER_PRESS_MS);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** One queue lease, never a new grant or an automatic retry of a partially executed sequence. */
export async function uiBatch(
  ctx: ServiceContext,
  call: Call,
  p: Extract<HostComputerParams["host.computer.uiAction"], { action: "batch" }>,
  unexpected: (error: unknown) => void,
): Promise<HostComputerResults["host.computer.uiAction"]> {
  let completed = 0;
  let effect: "confirmed" | "unverified" = "confirmed";
  const originalSignal = call.signal;
  call = { ...call, signal: AbortSignal.any([call.signal, AbortSignal.timeout(30_000)]) };
  try {
    const app = await resolveApp(ctx, call, p.app);
    const found = await resolveInputWindow(ctx, call, app, p.window, p.actions[0]?.elementId);
    const window = { ...found, bounds: { ...found.bounds } };
    for (const [index, action] of p.actions.entries()) {
      ctx.grants.verify(p.token);
      call.signal.throwIfAborted();
      if (ctx.driver.platform === "darwin" && changesWindow(p.actions[index - 1]))
        await settle(call.signal);
      if (action.action === "keys") {
        // The same path as a keys call with an elementId, without the foreground: the password
        // check, the field guard and takeover all apply per step. A step that needs the
        // foreground stops the batch here, and the model sends the rest as single calls.
        await keys(ctx, call, {
          token: p.token,
          app: p.app,
          window: window.id,
          elementId: action.elementId,
          ...(action.text !== undefined ? { text: action.text } : {}),
          ...(action.combo ? { combo: action.combo } : {}),
          ...(action.combo && action.repeat !== undefined ? { repeat: action.repeat } : {}),
          delivery: "auto",
        });
        completed++;
        continue;
      }
      const result = await tracksField(
        ctx,
        call,
        { kind: action.action, elementId: action.elementId },
        clearsRefusedText(
          ctx,
          call,
          action.action,
          uiAction(ctx, call, { ...action, token: p.token, app: p.app, window: window.id }, window),
        ),
      );
      completed++;
      if (result.effect === "unverified") effect = "unverified";
    }
    return { ok: true, effect, completed };
  } catch (error) {
    const code = originalSignal.aborted ? ("cancelled" as const) : ("timeout" as const);
    const expected =
      failure(error) ??
      (call.signal.aborted
        ? { ok: false as const, code, disposition: defaultDisposition(code) }
        : undefined);
    if (!expected) unexpected(error);
    return {
      ...(expected ?? {
        ok: false as const,
        code: "driver_error" as const,
        disposition: defaultDisposition("driver_error"),
      }),
      completed,
    };
  }
}
