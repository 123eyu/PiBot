import type { Port } from "@pibot/protocol-base";
import { z } from "zod";
import { LinkError } from "../core/bytes.ts";
import type { NoiseChannel } from "../noise/channel.ts";
import type { BinaryTransport } from "./port.ts";
import { DirectConnectionError, type DirectFailure } from "./rtc-diagnostics.ts";
import type { PathStats } from "./rtc-stats.ts";
import type { DirectIceController } from "./upgrade.ts";

export interface ResumableDirectWire {
  transport: BinaryTransport;
  channel: NoiseChannel;
  pathKind?: "lan" | "punched" | "relay" | "unknown";
  pathIpv6?: true;
  stats?(): Promise<PathStats | undefined>;
  ice?: DirectIceController;
  close(): Promise<void>;
  reason?(): string | undefined;
}

const RestartSignalSchema = z.discriminatedUnion("method", [
  z.strictObject({
    jsonrpc: z.literal("2.0"),
    method: z.literal("link.direct.restart_offer"),
    params: z.strictObject({ id: z.number().int().positive().safe(), value: z.string().min(1) }),
  }),
  z.strictObject({
    jsonrpc: z.literal("2.0"),
    method: z.literal("link.direct.restart_answer"),
    params: z.strictObject({ id: z.number().int().positive().safe(), value: z.string().min(1) }),
  }),
  z.strictObject({
    jsonrpc: z.literal("2.0"),
    method: z.literal("link.direct.restart_candidate"),
    params: z.strictObject({ id: z.number().int().positive().safe(), value: z.string() }),
  }),
]);
export type RestartSignal = z.output<typeof RestartSignalSchema>;

export function parseRestartSignal(message: Record<string, unknown>): RestartSignal | undefined {
  if (typeof message.method !== "string" || !message.method.startsWith("link.direct.restart_"))
    return undefined;
  const parsed = RestartSignalSchema.safeParse(message);
  return parsed.success ? parsed.data : undefined;
}

const PROBE_PAD = 6000;
const PROBE_TIMEOUT_MS = 5000;

/**
 * Small + large round-trip MTU probes over resumable control frames on a candidate direct wire,
 * verifying both packet delivery and full-size SCTP MTU before switching active traffic onto it.
 */
export class ResumableDirectProbes {
  private waiting = new Map<number, () => void>();
  private seq = 0;

  receive(
    message: Record<string, unknown>,
    reply: (msg: Record<string, unknown>) => void,
  ): boolean {
    if (message.method === "link.direct.probe") {
      const params = (message.params ?? {}) as { id?: unknown; echo?: unknown };
      if (typeof params.id !== "number" || !Number.isSafeInteger(params.id)) return true;
      const echo =
        typeof params.echo === "number" && Number.isSafeInteger(params.echo) && params.echo > 0
          ? Math.min(params.echo, 16_384)
          : 0;
      reply({
        jsonrpc: "2.0",
        method: "link.direct.probe_ack",
        params: { id: params.id, ...(echo ? { pad: "x".repeat(echo) } : {}) },
      });
      return true;
    }
    if (message.method === "link.direct.probe_ack") {
      const params = (message.params ?? {}) as { id?: unknown };
      if (typeof params.id === "number") this.waiting.get(params.id)?.();
      return true;
    }
    return false;
  }

  async run(
    send: (msg: Record<string, unknown>) => boolean,
    closed: AbortSignal,
    signal: AbortSignal,
    smallOnly = false,
  ) {
    const steps: [number, DirectFailure][] = smallOnly
      ? [[0, "probe_failed"]]
      : [
          [0, "probe_failed"],
          [PROBE_PAD, "path_mtu"],
        ];
    for (const [size, reason] of steps) {
      const id = ++this.seq;
      await new Promise<void>((resolve, reject) => {
        const active = AbortSignal.any([signal, closed]);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (error?: Error) => {
          clearTimeout(timer);
          active.removeEventListener("abort", onAbort);
          this.waiting.delete(id);
          if (error) reject(error);
          else resolve();
        };
        const onAbort = () =>
          finish(
            !signal.aborted && closed.aborted
              ? new DirectConnectionError("channel_failed")
              : new LinkError("path_closed"),
          );
        timer = setTimeout(() => finish(new DirectConnectionError(reason)), PROBE_TIMEOUT_MS);
        this.waiting.set(id, () => finish());
        active.addEventListener("abort", onAbort, { once: true });
        if (active.aborted) return onAbort();
        const ok = send({
          jsonrpc: "2.0",
          method: "link.direct.probe",
          params: { id, ...(size ? { pad: "x".repeat(size), echo: size } : {}) },
        });
        if (!ok) finish(new DirectConnectionError("channel_failed"));
      });
    }
  }

  dispose() {
    this.waiting.clear();
  }
}

/**
 * Adapts the resumable control channel on the relay wire into the Port interface expected by
 * `negotiateDirect`, buffering early trickle ICE while the peer initializes asynchronously.
 */
export class ResumableSignalingBridge {
  private listeners = new Set<(message: unknown) => void>();
  private queued: Record<string, unknown>[] = [];
  private count = 0;

  constructor(
    private readonly sendRelay: (message: Record<string, unknown>) => boolean,
    private readonly onOffer: () => void,
    private readonly enabled: () => boolean,
  ) {}

  receive(message: Record<string, unknown>): boolean {
    if (typeof message.method !== "string" || !message.method.startsWith("link.direct."))
      return false;
    if (
      message.method === "link.direct.probe" ||
      message.method === "link.direct.probe_ack" ||
      message.method.startsWith("link.direct.restart_")
    )
      return false;
    if (!this.enabled()) return true;
    if (++this.count > 260) return true;
    if (this.listeners.size) {
      for (const fn of [...this.listeners]) fn(message);
    } else {
      this.queued.push(message);
      if (message.method === "link.direct.offer") this.onOffer();
    }
    return true;
  }

  port(): Port {
    return {
      post: (message) => {
        if (!message || typeof message !== "object" || Array.isArray(message))
          throw new LinkError("invalid_direct_signal");
        if (!this.sendRelay(message as Record<string, unknown>))
          throw new LinkError("connection_closed");
      },
      onMessage: (listener) => {
        this.listeners.add(listener);
        queueMicrotask(() => {
          if (!this.listeners.has(listener)) return;
          for (const msg of this.queued.splice(0)) listener(msg);
        });
        return () => this.listeners.delete(listener);
      },
    };
  }

  reset() {
    this.queued.length = 0;
    this.count = 0;
  }
}
