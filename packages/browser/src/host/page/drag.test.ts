import { randomUUID } from "node:crypto";
import { BrowserDragSchema } from "@pibot/browser-contract/full";
import { expect, it, vi } from "vitest";
import type { Cdp } from "../cdp.ts";
import { ClickCapture } from "./click-capture.ts";
import { dragViewport } from "./drag.ts";

function setup() {
  const view = { clientWidth: 400, clientHeight: 300, pageX: 0, pageY: 0 };
  const controller = new AbortController();
  const events: Record<string, unknown>[] = [];
  const calls: string[] = [];
  const state = { secret: false, takeover: false, interrupt: () => {} };
  const control = {
    async send(method: string, params: Record<string, unknown>) {
      calls.push(method);
      if (method === "Page.getLayoutMetrics") return { cssVisualViewport: view };
      if (method === "DOM.getNodeForLocation") return { backendNodeId: 1 };
      if (method === "DOM.resolveNode") return { object: { objectId: "hit" } };
      if (method === "Runtime.callFunctionOn") return { result: { value: state.secret } };
      if (method === "Input.dispatchMouseEvent") {
        events.push(params);
        if (params.buttons === 1 && params.type === "mouseMoved") state.interrupt();
      }
      return {};
    },
  } as unknown as Cdp;
  const clickCapture = new ClickCapture();
  const tab = {
    documentId: randomUUID(),
    viewVersion: 1,
    loading: false,
    viewportBusy: false,
    clickCapture,
    control,
  };
  const run = randomUUID();
  const screenshotId = clickCapture.remember(
    { documentId: tab.documentId, viewVersion: 1 },
    run,
    { width: 800, height: 600 },
    { ...view },
    { ...view },
  );
  if (!screenshotId) throw Error("missing screenshot");
  const input = { screenshotId, from: { x: 40, y: 60 }, to: { x: 240, y: 160 }, steps: 3 };
  const drag = (owner = run) =>
    dragViewport(tab, owner, input, () => state.takeover, controller.signal);
  return { tab, drag, input, state, events, calls, controller, view };
}
it("maps both image points once and holds the left button during all intermediate moves", async () => {
  const { drag, events } = setup();
  await drag();
  expect(events.map((e) => [e.type, e.buttons])).toEqual([
    ["mouseMoved", 0],
    ["mousePressed", 1],
    ["mouseMoved", 1],
    ["mouseMoved", 1],
    ["mouseMoved", 1],
    ["mouseReleased", 0],
  ]);
  expect(events[1]).toMatchObject({ x: 20, y: 30 });
  expect(events.at(-1)).toMatchObject({ x: 120, y: 80 });
  await expect(drag()).rejects.toThrow("browser_screenshot_stale");
  expect(events).toHaveLength(6);
});
it("rejects unsupported paths, unbounded steps and malformed points", () => {
  const { input } = setup();
  for (const steps of [0, 1, -1, 61, 2.5, Infinity])
    expect(BrowserDragSchema.safeParse({ ...input, steps }).success).toBe(false);
  for (const extra of [
    { tab: "other" },
    { from: { x: 1 } },
    { to: { x: -1, y: 2 } },
    { script: "" },
    { screenshotId: undefined },
  ])
    expect(BrowserDragSchema.safeParse({ ...input, ...extra }).success).toBe(false);
});
it("refuses foreign, shifted, expired, out-of-bounds and unsafe targets before pressing", async () => {
  for (const condition of [
    "run",
    "view",
    "expiry",
    "bounds",
    "secret",
    "short",
    "document",
    "busy",
  ]) {
    const { drag, events, tab, input, state, view } = setup();
    if (condition === "view") view.pageX++;
    if (condition === "document") tab.viewVersion++;
    if (condition === "expiry") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31000);
    if (condition === "bounds") input.to.x = 800;
    if (condition === "secret") state.secret = true;
    if (condition === "short") input.to = { ...input.from };
    if (condition === "busy") tab.viewportBusy = true;
    try {
      await expect(drag(condition === "run" ? randomUUID() : undefined)).rejects.toThrow(
        /browser_(screenshot_stale|secret_field|drag_too_short)/,
      );
    } finally {
      vi.restoreAllMocks();
    }
    expect(events).toHaveLength(0);
  }
});
it.each(["abort", "takeover", "navigation"])(
  "releases outside the page on %s without finishing the path",
  async (reason) => {
    const { drag, tab, state, controller, events, calls } = setup();
    state.interrupt = () => {
      if (reason === "abort") controller.abort();
      else if (reason === "takeover") state.takeover = true;
      else tab.viewVersion++;
    };
    await expect(drag()).rejects.toThrow();
    expect(events).toHaveLength(4);
    expect(calls).toContain("Input.cancelDragging");
    expect(events.at(-1)).toMatchObject({ type: "mouseReleased", buttons: 0, x: -1, y: -1 });
  },
);
