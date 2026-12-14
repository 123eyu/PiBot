import {
  isBlockedPhoneApp,
  isProtectedPhoneApp,
  isSafePhoneShortcutUrl,
  PHONE_SHORTCUT_ACTIONS,
  PHONE_SHORTCUT_SPECS,
  type PhoneShortcutAction,
  type PhoneShortcutWireParams,
  type PhoneShortcutWireResult,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol";
import { z } from "zod";
import type { LocalData } from "../../storage/types.ts";

/**
 * iPhone fixed-action bridge over Apple Shortcuts' `x-callback-url` scheme.
 * Uses only Expo Linking + one-time random callback tokens — zero iOS native code.
 * Each run generates a fresh single-use token; callbacks with a missing, wrong, expired,
 * or replayed token are strictly rejected.
 */

const STATUS_KEY = "phoneIosShortcuts";
const DEFAULT_TIMEOUT_MS = 45_000;
/** Sending a message lets the person confirm in Messages on iPhone before Shortcuts returns. */
const SEND_MESSAGE_TIMEOUT_MS = 90_000;
const OUTPUT_MAX = 2000;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,80}$/;

const StatusMapSchema = z.record(
  z.enum(PHONE_SHORTCUT_ACTIONS),
  z.enum(["none", "added", "tested"]),
);
export type IosShortcutStatus = "none" | "added" | "tested";
export type IosShortcutStatusMap = Record<PhoneShortcutAction, IosShortcutStatus>;

export type IosShortcutCallbackOutcome =
  | { outcome: "ok"; action: PhoneShortcutAction }
  | { outcome: "cancelled"; action: PhoneShortcutAction }
  | { outcome: "missing_shortcut"; action: PhoneShortcutAction }
  | { outcome: "error"; action: PhoneShortcutAction }
  | { outcome: "rejected" };

export interface IosShortcutsDeps {
  openUrl(url: string): Promise<unknown>;
  randomBytes(size: number): Uint8Array;
  now?(): number;
}

const MISSING_PATTERNS = [
  /couldn.?t find/i,
  /could not find/i,
  /shortcut.*not found/i,
  /no shortcut/i,
  /does not exist/i,
  /找不到/,
  /未找到/,
  /不存在/,
];

function bytesToBase64Url(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const triple = (a << 16) | (b << 8) | c;
    out += alphabet[(triple >> 18) & 63];
    out += alphabet[(triple >> 12) & 63];
    if (i + 1 < bytes.length) out += alphabet[(triple >> 6) & 63];
    if (i + 2 < bytes.length) out += alphabet[triple & 63];
  }
  return out;
}

function firstString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
}

function defaultStatuses(): IosShortcutStatusMap {
  return Object.fromEntries(
    PHONE_SHORTCUT_ACTIONS.map((action) => [action, "none" as const]),
  ) as IosShortcutStatusMap;
}

/**
 * Formats the JSON payload passed to Shortcuts `input=text&text=...`.
 * Normalizes booleans/padded time values so Shortcuts' Dictionary actions behave
 * consistently across iOS versions.
 */
export function serializeShortcutInput(request: PhoneShortcutWireParams): string {
  switch (request.action) {
    case "set_dnd":
      return JSON.stringify({
        enabled: request.params.enabled ? "true" : "false",
        ...(request.params.minutes !== undefined ? { minutes: request.params.minutes } : {}),
      });
    case "set_alarm":
      return JSON.stringify({
        hour: String(request.params.hour).padStart(2, "0"),
        minute: String(request.params.minute).padStart(2, "0"),
        label: request.params.label ?? "Pi Bot",
      });
    default:
      return JSON.stringify(request.params);
  }
}

export function buildShortcutCallbackUrl(
  shortcutName: string,
  jsonInput: string,
  token: string,
): string {
  const cb = (status: "ok" | "error" | "cancel") =>
    `pibot-mobile://shortcut-result?token=${encodeURIComponent(token)}&status=${status}`;
  return (
    `shortcuts://x-callback-url/run-shortcut` +
    `?name=${encodeURIComponent(shortcutName)}` +
    `&input=text` +
    `&text=${encodeURIComponent(jsonInput)}` +
    `&x-source=${encodeURIComponent("Pi Bot")}` +
    `&x-success=${encodeURIComponent(cb("ok"))}` +
    `&x-error=${encodeURIComponent(cb("error"))}` +
    `&x-cancel=${encodeURIComponent(cb("cancel"))}`
  );
}

/** Independent phone-side guard matching the desktop's hard blocks. */
export function shortcutLocalBlock(request: PhoneShortcutWireParams): string | undefined {
  if (request.action === "open_url" && !isSafePhoneShortcutUrl(request.params.url)) {
    return "Only http:// and https:// URLs are allowed.";
  }
  if (request.action === "open_app") {
    const app = request.params.app;
    if (/^[a-z][a-z0-9+.-]*:/i.test(app)) return "URL schemes are not allowed in open_app.";
    if (isProtectedPhoneApp({ id: app, name: app })) return "Protected apps cannot be opened.";
    if (isBlockedPhoneApp({ id: app, name: app }))
      return "Banking, wallet, payment and password apps are off limits.";
  }
  return undefined;
}

function isMissingShortcutError(errorMessage: string | undefined, errorCode: string | undefined) {
  if (errorMessage && MISSING_PATTERNS.some((pattern) => pattern.test(errorMessage))) return true;
  // Shortcuts returns empty message or errorCode -1/1/4 when a named shortcut is absent.
  if (!errorMessage && (errorCode === "-1" || errorCode === "1" || errorCode === "4")) return true;
  return false;
}

interface PendingRun {
  token: string;
  action: PhoneShortcutAction;
  shortcutName: string;
  deadline: number;
  timer: ReturnType<typeof setTimeout>;
  resolve(result: PhoneShortcutWireResult): void;
  reject(error: Error): void;
  cleanup(): void;
}

export class IosShortcutsBridge {
  private pending?: PendingRun;
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;

  constructor(
    private readonly data: LocalData,
    private readonly deps: IosShortcutsDeps,
  ) {
    this.now = deps.now ?? (() => Date.now());
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    for (const listener of [...this.listeners]) listener();
  }

  async statuses(): Promise<IosShortcutStatusMap> {
    const base = defaultStatuses();
    const saved = StatusMapSchema.safeParse(await this.data.get(STATUS_KEY));
    if (saved.success) {
      for (const action of PHONE_SHORTCUT_ACTIONS) {
        const value = saved.data[action];
        if (value) base[action] = value;
      }
    }
    return base;
  }

  async setStatus(action: PhoneShortcutAction, status: IosShortcutStatus) {
    const next = await this.statuses();
    next[action] = status;
    await this.data.put(STATUS_KEY, next);
    this.notify();
  }

  async markAdded(action: PhoneShortcutAction) {
    const current = await this.statuses();
    if (current[action] === "tested") return;
    await this.setStatus(action, "added");
  }

  /**
   * Runs one fixed iPhone shortcut through Apple Shortcuts and waits for its one-time
   * x-callback-url result. Only one shortcut may run at a time.
   */
  run(
    request: PhoneShortcutWireParams,
    signal: AbortSignal,
    timeoutOverrideMs?: number,
  ): Promise<PhoneShortcutWireResult> {
    const blocked = shortcutLocalBlock(request);
    if (blocked) {
      return Promise.resolve({
        status: "failed",
        action: request.action,
        shortcutName: PHONE_SHORTCUT_SPECS[request.action].shortcutName,
        message: blocked,
      });
    }
    if (this.pending) {
      throw new RpcError(RpcErrorCodes.unsupported, "phone_busy");
    }
    if (signal.aborted) {
      throw new RpcError(RpcErrorCodes.unsupported, "phone_offline");
    }

    const spec = PHONE_SHORTCUT_SPECS[request.action];
    const token = bytesToBase64Url(this.deps.randomBytes(24));
    const timeoutMs =
      timeoutOverrideMs ??
      (request.action === "send_message" ? SEND_MESSAGE_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
    const deadline = this.now() + timeoutMs;
    const url = buildShortcutCallbackUrl(spec.shortcutName, serializeShortcutInput(request), token);

    return new Promise<PhoneShortcutWireResult>((resolve, reject) => {
      const onAbort = () => {
        if (this.pending?.token !== token) return;
        const current = this.pending;
        this.pending = undefined;
        current.cleanup();
        reject(new RpcError(RpcErrorCodes.unsupported, "phone_offline"));
      };

      const timer = setTimeout(() => {
        if (this.pending?.token !== token) return;
        const current = this.pending;
        this.pending = undefined;
        current.cleanup();
        reject(new RpcError(RpcErrorCodes.unsupported, "phone_timeout"));
      }, timeoutMs);
      timer.unref?.();

      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      };

      this.pending = {
        token,
        action: request.action,
        shortcutName: spec.shortcutName,
        deadline,
        timer,
        resolve,
        reject,
        cleanup,
      };
      signal.addEventListener("abort", onAbort, { once: true });

      void this.deps.openUrl(url).catch(() => {
        if (this.pending?.token !== token) return;
        const current = this.pending;
        this.pending = undefined;
        current.cleanup();
        resolve({
          status: "failed",
          action: request.action,
          shortcutName: spec.shortcutName,
          message:
            "Could not open Apple Shortcuts on iPhone. Make sure the Shortcuts app is installed.",
        });
      });
    });
  }

  /**
   * Handles `pibot-mobile://shortcut-result?token=...&status=ok|error|cancel`.
   * Rejects any missing, malformed, wrong, expired, or replayed token without touching state.
   */
  async deliverCallback(rawParams: Record<string, unknown>): Promise<IosShortcutCallbackOutcome> {
    const token = firstString(rawParams.token);
    const status = firstString(rawParams.status);
    if (!token || !TOKEN_PATTERN.test(token)) return { outcome: "rejected" };
    const current = this.pending;
    if (!current || current.token !== token) return { outcome: "rejected" };
    if (this.now() > current.deadline) {
      this.pending = undefined;
      current.cleanup();
      current.reject(new RpcError(RpcErrorCodes.unsupported, "phone_timeout"));
      return { outcome: "rejected" };
    }

    // Consume the one-time token immediately before any await so replays are impossible.
    this.pending = undefined;
    current.cleanup();

    if (status === "ok") {
      const rawOutput = firstString(rawParams.result)?.trim();
      const output = rawOutput && rawOutput !== "ok" ? rawOutput.slice(0, OUTPUT_MAX) : undefined;
      await this.setStatus(current.action, "tested").catch(() => undefined);
      current.resolve({
        status: "done",
        action: current.action,
        shortcutName: current.shortcutName,
        message: `Ran “${current.shortcutName}” on iPhone.`,
        ...(output ? { output } : {}),
      });
      return { outcome: "ok", action: current.action };
    }

    if (status === "cancel") {
      current.resolve({
        status: "cancelled",
        action: current.action,
        shortcutName: current.shortcutName,
        message: `Cancelled “${current.shortcutName}” on iPhone.`,
      });
      return { outcome: "cancelled", action: current.action };
    }

    const errorMessage = firstString(rawParams.errorMessage);
    const errorCode = firstString(rawParams.errorCode);
    if (isMissingShortcutError(errorMessage, errorCode)) {
      await this.setStatus(current.action, "none").catch(() => undefined);
      current.resolve({
        status: "missing_shortcut",
        action: current.action,
        shortcutName: current.shortcutName,
        message: `Shortcut “${current.shortcutName}” is not added on this iPhone.`,
      });
      return { outcome: "missing_shortcut", action: current.action };
    }

    current.resolve({
      status: "failed",
      action: current.action,
      shortcutName: current.shortcutName,
      message: `Shortcut “${current.shortcutName}” did not finish on iPhone.`,
    });
    return { outcome: "error", action: current.action };
  }

  dispose() {
    const current = this.pending;
    this.pending = undefined;
    if (current) {
      current.cleanup();
      current.reject(new RpcError(RpcErrorCodes.unsupported, "phone_offline"));
    }
    this.listeners.clear();
  }
}
