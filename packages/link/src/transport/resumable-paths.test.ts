import { expect, it, vi } from "vitest";
import { NoiseChannel } from "../noise/channel.ts";
import { CAP_SESSION_RESUME } from "./capabilities.ts";
import type { BinaryTransport } from "./port.ts";
import { ResumablePathSession } from "./resumable-paths.ts";

function fixture(alreadyAborted = false) {
  const parent = new AbortController();
  if (alreadyAborted) parent.abort();
  const socket = new AbortController();
  let receive: ((frame: Uint8Array) => void) | undefined;
  const transport: BinaryTransport = {
    kind: "relay",
    closed: socket.signal,
    send() {},
    bufferedAmount: () => 0,
    subscribe(listener) {
      receive = listener;
      return () => {
        receive = undefined;
      };
    },
    close: () => socket.abort(),
  };
  let release!: () => void;
  const drain = new Promise<void>((resolve) => {
    release = resolve;
  });
  const close = vi.fn(() => drain);
  const off = vi.fn();
  const bytes = (size: number) => new Uint8Array(size);
  const session = new ResumablePathSession({
    role: "responder",
    channel: new NoiseChannel(bytes(32), bytes(32), bytes(32), bytes(32), CAP_SESSION_RESUME, {
      sessionId: bytes(16),
      resumeKey: bytes(32),
    }),
    relay: { transport, close, onPresence: () => off },
    signal: parent.signal,
    random: bytes,
    async openRelay() {
      throw new Error("unexpected_reconnect");
    },
    onPeerFreshHandshake: () => true,
  });
  return { session, parent, socket, close, off, release, handoff: () => receive?.(bytes(1)) };
}

it.each(["owner", "parent", "already aborted"])(
  "waits for one relay drain on %s shutdown",
  async (source) => {
    const { session, parent, socket, close, off, release } = fixture(source === "already aborted");
    if (source === "parent") parent.abort();
    const finished = vi.fn();
    const closing = Promise.all([session.close(), session.close()]).then(finished);
    try {
      expect(socket.signal.aborted).toBe(true);
      expect(off).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalledTimes(1);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(finished).not.toHaveBeenCalled();
    } finally {
      release();
      await closing;
    }
    expect(finished).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  },
);

it("leaves a relay claimed by the next session open", async () => {
  const { session, handoff, off, close, release, socket } = fixture();
  handoff();
  release();
  await session.close();
  expect(session.endReason()).toBe("peer_restarted");
  expect(off).toHaveBeenCalledTimes(1);
  expect(socket.signal.aborted).toBe(false);
  expect(close).not.toHaveBeenCalled();
});
