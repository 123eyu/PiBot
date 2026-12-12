import { RpcError, RpcErrorCodes } from "@pibot/browser-contract/full";

/** The browser process as the headless platform sees it (launched through `@pibot/execution`). */
export interface HeadlessProcess {
  send(message: string): void;
  onMessage(listener: (message: string) => void): () => void;
  readonly exited: Promise<{ reason?: string }>;
  stop(graceMs?: number): Promise<void>;
}

type EventListener = (method: string, params: Record<string, unknown>, sessionId?: string) => void;
interface Pending {
  resolve(value: unknown): void;
  reject(error: unknown): void;
  timer: ReturnType<typeof setTimeout>;
}

/** One browser-level DevTools connection; page, frame and worker sessions are flattened into it. */
export class CdpConnection {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Set<EventListener>();
  private closed = false;
  private readonly off: () => void;

  constructor(private readonly process: HeadlessProcess) {
    this.off = process.onMessage((raw) => this.receive(raw));
    void process.exited.then(() => this.close());
  }

  get isClosed() {
    return this.closed;
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 30_000,
  ): Promise<T> {
    if (this.closed)
      return Promise.reject(new RpcError(RpcErrorCodes.closed, "browser_tab_closed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcError(RpcErrorCodes.timeout, "browser_timeout"));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.process.send(
        JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }),
      );
    });
  }

  onEvent(listener: EventListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.off();
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new RpcError(RpcErrorCodes.closed, "browser_tab_closed"));
    }
    this.pending.clear();
  }

  private receive(raw: string) {
    let message: {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
      error?: { message?: string };
      sessionId?: string;
    };
    try {
      message = JSON.parse(raw);
    } catch {
      // The browser only writes protocol JSON on this pipe; a broken frame has no owner to tell.
      return;
    }
    if (typeof message.id === "number") {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      // Protocol errors carry page details at most; callers map them to their own codes.
      if (message.error) entry.reject(new Error(String(message.error.message ?? "cdp_error")));
      else entry.resolve(message.result ?? {});
      return;
    }
    if (!message.method) return;
    for (const listener of [...this.listeners]) {
      try {
        listener(message.method, message.params ?? {}, message.sessionId);
      } catch {
        // One subscriber must not break the event stream for the others.
      }
    }
  }
}
