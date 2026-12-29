import { setTimeout as delay } from "node:timers/promises";
import { type BrowserDrag, RpcError, RpcErrorCodes } from "@pibot/browser-contract/full";
import type { BotTab } from "../tab.ts";
import { refuseSecretPoint } from "./actions.ts";

type DragTab = Pick<
  BotTab,
  "control" | "clickCapture" | "documentId" | "viewVersion" | "loading" | "viewportBusy"
>;

/** A drag uses a single snapshot. No page scripts from the model, no OS pointer, no retries. */
export async function dragViewport(
  tab: DragTab,
  runId: string,
  input: BrowserDrag,
  takenOver: () => boolean,
  signal?: AbortSignal,
) {
  const { control, documentId, viewVersion } = tab;
  const check = () => {
    signal?.throwIfAborted();
    if (takenOver()) throw new RpcError(RpcErrorCodes.busy, "browser_takeover");
    if (
      tab.loading ||
      tab.viewportBusy ||
      tab.documentId !== documentId ||
      tab.viewVersion !== viewVersion ||
      tab.control !== control
    )
      throw new RpcError(RpcErrorCodes.invalidParams, "browser_screenshot_stale");
  };
  check();
  const [from, to] = await tab.clickCapture.consumePoints(
    control,
    () => tab,
    runId,
    input.screenshotId,
    [input.from, input.to],
    signal,
  );
  // Below the browser's drag threshold a release can activate the underlying button.
  if (!from || !to || Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)) < 5)
    throw new RpcError(RpcErrorCodes.invalidParams, "browser_drag_too_short");
  for (const point of [from, to]) {
    check();
    await refuseSecretPoint(control, point.x, point.y);
  }
  const mouse = (
    type: "mousePressed" | "mouseMoved" | "mouseReleased",
    x: number,
    y: number,
    held: boolean,
  ) => {
    check();
    return control.send(
      "Input.dispatchMouseEvent",
      {
        type,
        x,
        y,
        button: held || type === "mouseReleased" ? "left" : "none",
        buttons: held ? 1 : 0,
        clickCount: type === "mouseMoved" ? 0 : 1,
      },
      undefined,
      signal,
    );
  };
  await mouse("mouseMoved", from.x, from.y, false);
  check();
  const steps = input.steps ?? 12;
  try {
    await mouse("mousePressed", from.x, from.y, true);
    // A burst of moves in one frame can skip the destination's dragover handler.
    for (let i = 1; i <= steps; i++) {
      await delay(16, undefined, { signal });
      await mouse(
        "mouseMoved",
        from.x + ((to.x - from.x) * i) / steps,
        from.y + ((to.y - from.y) * i) / steps,
        true,
      );
    }
    await delay(16, undefined, { signal });
    await mouse("mouseReleased", to.x, to.y, false);
  } catch {
    // Release on the original CDP connection only. Never complete an interrupted drop at "to".
    await control.send("Input.cancelDragging", {}, 120).catch(() => undefined);
    await control
      .send(
        "Input.dispatchMouseEvent",
        {
          type: "mouseReleased",
          x: -1,
          y: -1,
          button: "left",
          buttons: 0,
          clickCount: 0,
        },
        120,
      )
      .catch(() => undefined);
    signal?.throwIfAborted();
    throw new RpcError(RpcErrorCodes.invalidParams, "browser_action_unconfirmed");
  }
}
