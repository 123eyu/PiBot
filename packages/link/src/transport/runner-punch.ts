import type { Port } from "@pibot/protocol-base";
import { z } from "zod";
import { type RandomBytes, unbase64 } from "../core/bytes.ts";
import type { EndpointKeys } from "../keys/endpoint.ts";
import { dhPublic } from "../keys/endpoint.ts";
import { RUNNER_LINK_CAPABILITIES } from "./capabilities.ts";
import { PathSignaling } from "./path-signaling.ts";
import { encryptedPort } from "./port.ts";
import type { DirectDiagnosticSink } from "./rtc-diagnostics.ts";
import { type PathLatency, pathLatencyEqual, RttTracker } from "./rtt.ts";
import { admitRunnerPort } from "./runner-direct.ts";
import {
  establishDirectNoise,
  type NegotiateDirectOptions,
  negotiateDirect,
  type RtcPeerFactory,
} from "./upgrade.ts";

export const RunnerPunchRequestSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  method: z.literal("link.runner.punch"),
  params: z.strictObject({
    id: z.string().regex(/^[a-f0-9]{32}$/),
    stunUrl: z
      .string()
      .max(2048)
      .refine((value) => {
        const match = /^stun:(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::([0-9]{1,5}))?$/.exec(value);
        if (!match || (match[2] && (+match[2] < 1 || +match[2] > 65535))) return false;
        try {
          return !!new URL(`http://${match[1]}`).hostname;
        } catch {
          return false;
        }
      }),
  }),
});
export function isRunnerPunchMessage(value: unknown) {
  const method = (value as { method?: unknown } | null)?.method;
  return (
    method === "link.runner.punch" ||
    method === "link.runner.punch.signal" ||
    method === "link.runner.punch.unsupported"
  );
}

/** Only the authenticated relay carries this attempt's bounded signaling, never business RPC. */
export async function connectRunnerPunch(options: {
  port: Port;
  id: string;
  stunUrl: string;
  keys: EndpointKeys;
  publicKey: string;
  role: "initiator" | "responder";
  signal: AbortSignal;
  random: RandomBytes;
  createPeer: RtcPeerFactory;
  failureHint?: NegotiateDirectOptions["failureHint"];
  onDiagnostic?: DirectDiagnosticSink;
}) {
  const signaling = new PathSignaling({
    enabled: () => true,
    offer() {},
    control() {},
    fail() {
      stop.abort();
    },
  });
  const stop = new AbortController();
  const signal = AbortSignal.any([options.signal, stop.signal]);
  const envelope = z.strictObject({
    jsonrpc: z.literal("2.0"),
    method: z.literal("link.runner.punch.signal"),
    params: z.strictObject({
      id: z.literal(options.id),
      message: z.record(z.string(), z.unknown()),
    }),
  });
  const unsupported = z.strictObject({
    jsonrpc: z.literal("2.0"),
    method: z.literal("link.runner.punch.unsupported"),
    params: z.strictObject({ id: z.literal(options.id) }),
  });
  const off = options.port.onMessage((value) => {
    if (unsupported.safeParse(value).success) {
      stop.abort();
      return;
    }
    const parsed = envelope.safeParse(value);
    if (parsed.success) signaling.receive(parsed.data.params.message);
  });
  const raw: Port = {
    post(message) {
      options.port.post({
        jsonrpc: "2.0",
        method: "link.runner.punch.signal",
        params: { id: options.id, message },
      });
    },
    onMessage: () => () => {},
  };
  try {
    const data = await negotiateDirect({
      ...(options.failureHint ? { failureHint: options.failureHint } : {}),
      stunEnabled: true,
      port: signaling.port(raw),
      role: options.role,
      signal,
      createPeer: (input) => options.createPeer({ ...input, stunUrl: options.stunUrl }),
      onDiagnostic: options.onDiagnostic,
    });
    const { transport, channel } = await establishDirectNoise(data, {
      role: options.role,
      staticSecret: options.keys.dhSecret,
      remoteStatic: dhPublic(unbase64(options.publicKey, 32)),
      random: options.random,
      capabilities: RUNNER_LINK_CAPABILITIES,
      signal,
    });
    const port = encryptedPort(channel, transport, { signal });
    const rtt = new RttTracker();
    const latencyListeners = new Set<(latency: PathLatency) => void>();
    let lastLatency: PathLatency | undefined;
    const currentLatency = (): PathLatency => {
      const snap = rtt.snapshot();
      return snap ? { active: snap, direct: snap } : {};
    };
    const emitLatency = () => {
      if (transport.closed.aborted) return;
      const next = currentLatency();
      if (pathLatencyEqual(lastLatency, next)) return;
      lastLatency = next;
      for (const listener of latencyListeners) {
        try {
          listener(next);
        } catch {
          /* Diagnostics never interrupt transport. */
        }
      }
    };
    // Read WebRTC's own ICE consent-check RTT locally without sending extra network packets.
    const sampleStats = () => {
      if (!data.pathStats || transport.closed.aborted) return;
      void data
        .pathStats()
        .then((stats) => {
          if (transport.closed.aborted || stats?.rttMs === undefined) return;
          rtt.record(stats.rttMs);
          emitLatency();
        })
        .catch(() => {
          /* Stats are best-effort local diagnostics. */
        });
    };
    const statsTimer = data.pathStats ? setInterval(sampleStats, 15_000) : undefined;
    if (statsTimer) sampleStats();
    const stopStats = () => {
      clearInterval(statsTimer);
      latencyListeners.clear();
    };
    transport.closed.addEventListener("abort", stopStats, { once: true });
    const admitted = admitRunnerPort(
      port,
      transport.closed,
      async () => {
        stopStats();
        port.dispose?.();
        stop.abort();
      },
      options.role,
    );
    return {
      ...admitted,
      latency: currentLatency,
      onLatency(listener: (latency: PathLatency) => void) {
        latencyListeners.add(listener);
        try {
          listener(currentLatency());
        } catch {
          /* Diagnostics never interrupt transport. */
        }
        return () => latencyListeners.delete(listener);
      },
    };
  } catch (error) {
    stop.abort();
    throw error;
  } finally {
    off();
    signaling.reset();
  }
}
