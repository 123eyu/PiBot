import {
  ExtensionHelloSchema,
  type ExtensionMethodName,
  ExtensionResponseSchema,
  ExtensionStopSchema,
  ExtensionTakeoverSchema,
  parseExtensionParams,
} from "@pibot/browser-contract";
import { RpcError, RpcErrorCodes } from "@pibot/protocol";

type Pending = { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout };
/** What the extension reports by itself, outside any call. */
export interface ExtensionEvents {
  /** The toolbar's or the pill's Stop for a Bot. */
  stop(params: { botId: string; tab?: string }): void;
  /** The person took a Bot's tab over from the pill (`on`), or it went back to the Bot. */
  takeover(params: { botId: string; on: boolean; domain?: string }, host: ExtensionHost): void;
}

/**
 * How long one call may take before the route asks whether the extension or the page is stuck.
 * Waits get their own time plus a margin, typing may retype through the debugger, everything
 * else answers well within this (the extension bounds its page loads); all stay below the
 * brain's 60 s for a whole step, so the route has time to check and retry once.
 */
function deadlineOf(method: string, params: unknown): number {
  if (method === "wait" || method === "waitRequest") {
    const asked = (params as { timeoutMs?: unknown } | undefined)?.timeoutMs;
    return Math.min(45_000, (typeof asked === "number" ? asked : 10_000) + 20_000);
  }
  if (method === "fill") return 45_000;
  return 25_000;
}

/** Owns one connected extension and turns its framed messages into host browser calls. */
export class ExtensionHost {
  private readonly pending = new Map<string, Pending>();
  private sequence = 0;
  private closed = false;
  browser?: string;
  /** The extension's own version from hello; decides which methods it understands. */
  version?: string;

  constructor(
    private readonly send: (message: unknown) => Promise<void>,
    private readonly events: ExtensionEvents,
    /** Bundle id of the app that started the native host, when the host could tell (macOS). */
    private app?: string,
  ) {}

  /**
   * The browser as Pi Bot names it. Edge, Brave and ego lite run the Chrome build, which says
   * hello as "chrome"; only the launching app tells them apart.
   */
  get id(): string | undefined {
    const identity = this.identity;
    return identity?.exact ? identity.browser : this.browser;
  }

  /** On Windows the launching app is known a moment after the connection. */
  startedBy(app: string) {
    this.app ??= app;
  }

  /**
   * The browser the extension runs in, as precisely as known. The Chrome build says hello as
   * "chrome" in Edge, Brave and other Chromium browsers too; the launching app tells them apart.
   * Where that is not known, only the engine family is (`exact: false`).
   */
  get identity():
    | { browser: "chrome" | "edge" | "brave" | "chromium" | "firefox" | "ego"; exact: boolean }
    | undefined {
    if (!this.browser) return undefined;
    if (this.browser === "firefox") return { browser: "firefox", exact: true };
    const app = this.app?.toLowerCase() ?? "";
    if (app.includes("citrolabs.ego")) return { browser: "ego", exact: true };
    if (app.includes("edgemac")) return { browser: "edge", exact: true };
    if (app.includes("brave")) return { browser: "brave", exact: true };
    if (app.includes("chromium")) return { browser: "chromium", exact: true };
    if (app.includes("com.google.chrome")) return { browser: "chrome", exact: true };
    const hello = this.browser as "chrome" | "edge" | "chromium";
    return { browser: hello, exact: false };
  }

  get connected() {
    return !this.closed && this.browser !== undefined;
  }

  hello(payload: unknown) {
    const hello = ExtensionHelloSchema.parse(payload);
    this.browser = hello.browser;
    this.version = hello.version;
  }

  response(value: unknown) {
    const response = ExtensionResponseSchema.parse(value);
    const pending = this.pending.get(response.id);
    if (!pending) return;
    if (response.error) pending.reject(extensionError(response.error.code, response.error.message));
    else pending.resolve(response.result);
  }

  stop(payload: unknown) {
    this.events.stop(ExtensionStopSchema.parse(payload));
  }

  takeover(payload: unknown) {
    this.events.takeover(ExtensionTakeoverSchema.parse(payload), this);
  }

  call<K extends ExtensionMethodName>(method: K, params: unknown, signal?: AbortSignal) {
    if (!this.connected)
      return Promise.reject(
        new RpcError(RpcErrorCodes.unsupported, "browser_extension_disconnected"),
      );
    const id = `pibot-${++this.sequence}`;
    let parsed: unknown;
    try {
      parsed = parseExtensionParams(method, params);
    } catch {
      // A call the extension's contract does not take is the caller's mistake, said so plainly.
      return Promise.reject(new RpcError(RpcErrorCodes.invalidParams, "browser_extension_params"));
    }
    return new Promise<unknown>((resolve, reject) => {
      const settle = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        this.pending.delete(id);
      };
      const timer = setTimeout(
        () => {
          settle();
          reject(new RpcError(RpcErrorCodes.timeout, "browser_extension_timeout"));
        },
        deadlineOf(method, parsed),
      );
      const abort = () => {
        settle();
        reject(new RpcError(RpcErrorCodes.cancelled, "browser_extension_cancelled"));
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        resolve: (value) => {
          settle();
          resolve(value);
        },
        reject: (error) => {
          settle();
          reject(error);
        },
        timer,
      });
      void this.send({ id, method, params: parsed }).catch((error: unknown) => {
        abort();
        reject(error instanceof Error ? error : new Error("browser_extension_send_failed"));
      });
    });
  }

  close() {
    this.closed = true;
    for (const pending of [...this.pending.values()])
      pending.reject(new RpcError(RpcErrorCodes.closed, "browser_extension_disconnected"));
    this.pending.clear();
  }
}

function extensionError(code: string, message: string): RpcError {
  const rpcCode =
    code === "browser_screenshot_rate_limited" || code === "browser_takeover"
      ? RpcErrorCodes.busy
      : code === "browser_screenshot_unavailable" ||
          code === "browser_screenshot_restricted" ||
          code === "browser_screenshot_window_obscured" ||
          code === "browser_screenshot_window_minimized"
        ? RpcErrorCodes.unsupported
        : RpcErrorCodes.invalidParams;
  return new RpcError(rpcCode, code, { extensionCode: code, extensionMessage: message });
}
