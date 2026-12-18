import type {
  ConnectorConnection,
  ConnectorConnectionFactory,
  ConnectorStream,
} from "@pibot/protocol-base";
import { ConnectorCallError } from "@pibot/protocol-base";
import { PhoneControlError } from "@pibot/remote-contract";
import { type PinkyReply, pinkyReply } from "./parse.ts";

/**
 * The only Pinky tools Pi Bot calls. Files, app installs, logs, device settings and Pinky's own
 * model (`phone_task_*`) stay closed: the last would let another model act outside Pi Bot's Bots
 * and approvals.
 */
const PINKY_TOOLS = new Set([
  "phone_connect",
  "phone_release",
  "phone_observe",
  "phone_tap",
  "phone_type",
  "phone_swipe",
  "phone_key",
  "phone_launch",
  "phone_batch",
  "phone_wait_for",
]);
/** Pinky answers every call within 45 s (docs/mcp.md "Call time"); this leaves room for the pipe. */
const CALL_TIMEOUT_MS = 60_000;
const START_TIMEOUT_MS = 20_000;
/** Pinky drops an idle lease after 10 minutes; the process is not kept longer than that. */
const IDLE_MS = 10 * 60_000;

export interface PinkyClientDeps {
  /** Pinky's program, or undefined when it is not installed. */
  locate(signal: AbortSignal): Promise<string | undefined>;
  /** Starts `<program> mcp` through packages/execution and returns its stdio. */
  start(program: string, signal: AbortSignal): Promise<ConnectorStream>;
  factory: ConnectorConnectionFactory;
  warn(code: string): void;
  /** Called before the process stops (idle or shutdown) to release leases; failures are ignored. */
  beforeStop?(): Promise<void>;
}

interface Session {
  connection: ConnectorConnection;
}

/**
 * One `pinkyctl mcp` process, started on first use and stopped after ten idle minutes. Calls
 * are serialized: Pinky binds approvals and leases to one session and one phone at a time, and
 * the Bots of one Pi Bot share this session.
 */
export class PinkyClient {
  private session?: Promise<Session>;
  private idle?: ReturnType<typeof setTimeout>;
  private tail: Promise<unknown> = Promise.resolve();
  private stopping?: Promise<void>;
  private readonly resets = new Set<() => void>();

  constructor(private readonly deps: PinkyClientDeps) {}

  call(tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<PinkyReply> {
    if (!PINKY_TOOLS.has(tool)) throw new Error("phone_connection_action_not_allowed");
    const work = this.tail.then(() => this.callNow(tool, args, signal));
    this.tail = work.catch(() => undefined);
    return work;
  }

  private async callNow(tool: string, args: Record<string, unknown>, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.stopping) await this.stopping;
    if (this.idle) clearTimeout(this.idle);
    try {
      const session = await this.open(signal);
      const callSignal = AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]);
      try {
        const result = await session.connection.callTool({ tool, args, signal: callSignal });
        return pinkyReply(result);
      } catch (error) {
        signal.throwIfAborted();
        // Pinky's own error results (`error: device_offline …`) come back as the service's text.
        if (error instanceof ConnectorCallError && error.serviceMessage)
          return pinkyReply(undefined, error.serviceMessage);
        this.deps.warn(
          error instanceof ConnectorCallError ? "pinky_call_failed" : "pinky_connection_lost",
        );
        await this.reset();
        throw new PhoneControlError(
          error instanceof ConnectorCallError && error.outcome === "unknown"
            ? "uncertain"
            : "phone_offline",
          "The phone connection tool did not answer. Open it on this computer and try again. / 手机连接工具没有回应。请在这台电脑上打开它，再试一次。",
        );
      }
    } finally {
      this.armIdle();
    }
  }

  private open(signal: AbortSignal): Promise<Session> {
    if (this.session) return this.session;
    const opening = (async () => {
      const program = await this.deps.locate(signal);
      if (!program)
        throw new PhoneControlError(
          "phone_offline",
          "The phone connection tool is no longer available on this computer. / 这台电脑上的手机连接工具已不可用。",
        );
      const startSignal = AbortSignal.any([signal, AbortSignal.timeout(START_TIMEOUT_MS)]);
      let stream: ConnectorStream | undefined;
      try {
        stream = await this.deps.start(program, startSignal);
        const connection = await this.deps.factory.connect({
          transport: "stdio",
          stream,
          signal: startSignal,
          startupTimeoutMs: START_TIMEOUT_MS,
          requestTimeoutMs: CALL_TIMEOUT_MS,
        });
        return { connection };
      } catch (error) {
        await stream?.close().catch(() => this.deps.warn("pinky_stop_failed"));
        signal.throwIfAborted();
        if (error instanceof PhoneControlError) throw error;
        this.deps.warn("pinky_start_failed");
        throw new PhoneControlError(
          "phone_offline",
          "The phone connection tool could not start. Open it on this computer and try again. / 手机连接工具没能启动。请在这台电脑上打开它，再试一次。",
        );
      }
    })();
    this.session = opening;
    opening.catch(() => {
      if (this.session === opening) this.session = undefined;
    });
    return opening;
  }

  private armIdle() {
    if (this.idle) clearTimeout(this.idle);
    if (!this.session) return;
    this.idle = setTimeout(() => {
      void this.close();
    }, IDLE_MS);
    this.idle.unref?.();
  }

  /** Called whenever the session ends, so per-session state (leases) is dropped with it. */
  onReset(listener: () => void) {
    this.resets.add(listener);
    return () => this.resets.delete(listener);
  }

  /** Drops a broken session without waiting for leases; the next call starts a new one. */
  private async reset() {
    const session = this.session;
    this.session = undefined;
    for (const listener of this.resets) listener();
    // A session that never opened has nothing to close; closing drains the process (exec owns it).
    const opened = await session?.catch(() => undefined);
    await opened?.connection.close().catch(() => this.deps.warn("pinky_stop_failed"));
  }

  /** Releases leases and stops the process. Safe to call more than once. */
  close(): Promise<void> {
    if (this.idle) clearTimeout(this.idle);
    this.idle = undefined;
    if (!this.session) return Promise.resolve();
    this.stopping ??= (async () => {
      try {
        // Runs ahead of the queue on purpose: queued calls wait for `stopping` and reopen.
        if (this.deps.beforeStop) await this.deps.beforeStop().catch(() => undefined);
      } finally {
        await this.reset();
        this.stopping = undefined;
      }
    })();
    return this.stopping;
  }

  /** For `beforeStop`: one call on the open session, without the queue or reopening. */
  async releaseCall(args: Record<string, unknown>): Promise<void> {
    const session = await this.session?.catch(() => undefined);
    if (!session) return;
    // A release that fails leaves the lease to Pinky's own 10-minute idle expiry.
    await session.connection
      .callTool({ tool: "phone_release", args, signal: AbortSignal.timeout(10_000) })
      .catch(() => undefined);
  }
}
