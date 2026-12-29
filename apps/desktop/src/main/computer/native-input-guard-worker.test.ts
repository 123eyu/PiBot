import { EventEmitter, once } from "node:events";
import { expect, it, vi } from "vitest";

const { start, allowed } = vi.hoisted(() => ({ start: vi.fn(), allowed: vi.fn(() => true) }));
vi.mock("node:module", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:module")>()),
  createRequire: () => () => ({
    screenCapturePermission: allowed,
    CaptureSession: { start, prototype: { snapshotImage: vi.fn() } },
  }),
}));
vi.mock("../../shared/console-guard.ts", () => ({ guardConsoleStreams: vi.fn() }));

it("retires a stalled stream and rechecks the grant before the next capture", async () => {
  const messages = new EventEmitter();
  const previous = Object.getOwnPropertyDescriptor(process, "parentPort");
  Object.defineProperty(process, "parentPort", {
    configurable: true,
    value: Object.assign(messages, {
      postMessage: (reply: unknown) => messages.emit("reply", reply),
    }),
  });
  const region = { x: 0, y: 0, width: 120, height: 80 };
  const session = () => ({
    missingPids: [],
    displayId: 1,
    stop: vi.fn(),
    snapshot: vi.fn(async () => {}),
    snapshotImage: vi.fn(async () => ({
      data: new Uint8Array([1]),
      mimeType: "image/jpeg",
      width: 120,
      height: 80,
      region,
      coverage: 1,
      uniform: false,
    })),
    update: vi.fn(() => []),
  });
  const broken = session(),
    fresh = session();
  broken.snapshotImage.mockRejectedValueOnce(new Error("timeout"));
  start.mockReturnValueOnce(broken).mockReturnValueOnce(fresh);
  const capture = async (id: number, deadlineMs = Date.now() + 2500) => {
    const reply = once(messages, "reply");
    messages.emit("message", {
      data: {
        type: "capture",
        deadlineMs,
        id,
        modulePath: "fixture",
        pid: 42,
        windowId: 7,
        region,
        maxEdge: 256,
        maxBytes: 65536,
      },
    });
    return (await reply)[0];
  };
  try {
    await import("./native-input-guard-worker.ts");
    expect(await capture(99, Date.now() - 1)).toMatchObject({
      type: "error",
      detail: "capture_deadline",
    });
    expect(start).not.toHaveBeenCalled();
    expect(allowed).not.toHaveBeenCalled();
    expect(await capture(1)).toMatchObject({ type: "error", id: 1 });
    expect(broken.stop).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(await capture(2)).toMatchObject({ type: "image", id: 2 });
    expect(await capture(3)).toMatchObject({ type: "image", id: 3 });
    expect(start).toHaveBeenCalledTimes(2);
    expect(fresh.snapshot).toHaveBeenCalledTimes(1);
    allowed.mockReturnValue(false);
    expect(await capture(4)).toMatchObject({ type: "error", detail: "screen_recording" });
    expect(fresh.stop).toHaveBeenCalledTimes(1);
    expect(fresh.snapshotImage).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(2);

    const slow = session();
    allowed.mockReturnValue(true);
    start.mockReturnValueOnce(slow);
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    slow.snapshot.mockImplementationOnce(async () => {
      now.mockReturnValue(3600);
    });
    try {
      expect(await capture(5)).toMatchObject({ type: "error", detail: "capture_deadline" });
      expect(slow.snapshotImage).not.toHaveBeenCalled();
      expect(slow.stop).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  } finally {
    messages.emit("message", { data: { type: "capture_stop" } });
    if (previous) Object.defineProperty(process, "parentPort", previous);
    else Reflect.deleteProperty(process, "parentPort");
  }
});
