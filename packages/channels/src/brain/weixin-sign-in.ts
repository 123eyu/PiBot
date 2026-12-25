import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ChannelAccount,
  ChannelCredentials,
  WeixinSignInReason,
  WeixinSignInState,
} from "@pibot/channels-contract";
import { RpcError, RpcErrorCodes } from "@pibot/protocol-base";
import { WEIXIN_API, weixinOrigin, weixinRequest } from "./adapters/weixin-api.ts";
import type { ChannelLog } from "./context.ts";

export type WeixinCredentials = Extract<ChannelCredentials, { platform: "weixin" }>;

const CODE_TIMEOUT_MS = 15_000;
/** The server holds a status request about this long. */
const STATUS_TIMEOUT_MS = 35_000;
const BETWEEN_POLLS_MS = 1000;
/** The first code and two more; then the person starts again. */
const MAX_CODES = 3;
const MAX_SIGN_IN_MS = 15 * 60 * 1000;
/** The page asks every second; when it stopped asking, it is gone. */
const PAGE_GONE_MS = 60_000;

/** Why a confirmed scan was not kept. */
export class WeixinSignInError extends Error {
  constructor(readonly reason: WeixinSignInReason) {
    super(`weixin_sign_in_${reason}`);
  }
}

interface Attempt {
  id: string;
  abort: AbortController;
  step: WeixinSignInState["step"];
  reason: WeixinSignInReason | null;
  qr: string | null;
  renewed: boolean;
  pinWrong: boolean;
  account: ChannelAccount | null;
  /** Digits given and not yet accepted. */
  pin?: string;
  pinGiven?: () => void;
  /** Kept only until the page asks once more; then it is stored, or forgotten with the page. */
  confirmed?: WeixinCredentials;
  startedAt: number;
  askedAt: number;
  watch: ReturnType<typeof setInterval>;
}

export interface WeixinSignInDeps {
  fetch: typeof fetch;
  apiBaseUrl?: string;
  appVersion?: string;
  /** Registers a value that must never appear in logs. */
  hide?: (secret: string) => void;
  connect(credentials: WeixinCredentials, signal: AbortSignal): Promise<ChannelAccount>;
  log: ChannelLog;
  now?: () => number;
  watchMs?: number;
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/**
 * Signing in by scanning a code with WeChat. One attempt at a time, driven by the page that shows
 * the code: it asks for the state, and a confirmed scan is stored only when it asks again. Closing
 * the page, cancelling or a new attempt therefore makes a late confirmation worthless.
 */
export class WeixinSignIn {
  private attempt?: Attempt;
  constructor(private readonly d: WeixinSignInDeps) {}

  private now() {
    return this.d.now?.() ?? Date.now();
  }

  start(): WeixinSignInState {
    this.stop();
    const attempt: Attempt = {
      id: randomUUID(),
      abort: new AbortController(),
      step: "loading",
      reason: null,
      qr: null,
      renewed: false,
      pinWrong: false,
      account: null,
      startedAt: this.now(),
      askedAt: this.now(),
      watch: setInterval(() => {
        if (this.now() - attempt.askedAt > PAGE_GONE_MS) this.stop(attempt.id);
        else if (this.now() - attempt.startedAt > MAX_SIGN_IN_MS) this.end(attempt, "expired");
      }, this.d.watchMs ?? 5000),
    };
    attempt.watch.unref?.();
    this.attempt = attempt;
    void this.run(attempt).catch(() => {
      if (attempt.abort.signal.aborted) return;
      this.d.log.warn({ module: "channels.weixin", code: "sign_in_failed" });
      this.end(attempt, "unavailable");
    });
    return this.view(attempt);
  }

  state(id: string): WeixinSignInState {
    const attempt = this.require(id);
    attempt.askedAt = this.now();
    if (attempt.confirmed) void this.keep(attempt, attempt.confirmed);
    return this.view(attempt);
  }

  pin(id: string, pin: string): WeixinSignInState {
    const attempt = this.require(id);
    attempt.askedAt = this.now();
    if (attempt.step === "pin") {
      attempt.pin = pin;
      attempt.pinWrong = false;
      attempt.step = "checking";
      attempt.pinGiven?.();
    }
    return this.view(attempt);
  }

  /** Without an id: whatever is open. */
  stop(id?: string) {
    const attempt = this.attempt;
    if (!attempt || (id !== undefined && attempt.id !== id)) return;
    this.attempt = undefined;
    this.forget(attempt);
  }

  private require(id: string) {
    if (this.attempt?.id !== id)
      throw new RpcError(RpcErrorCodes.invalidParams, "channel_sign_in_gone");
    return this.attempt;
  }

  private view(attempt: Attempt): WeixinSignInState {
    const { id, step, reason, qr, renewed, pinWrong, account } = attempt;
    return { id, step, reason, qr, renewed, pinWrong, account };
  }

  private forget(attempt: Attempt) {
    clearInterval(attempt.watch);
    attempt.abort.abort();
    attempt.confirmed = undefined;
    attempt.pin = undefined;
    attempt.qr = null;
  }

  private end(attempt: Attempt, reason: WeixinSignInReason) {
    if (attempt.step === "connected" || attempt.step === "ended") return;
    this.forget(attempt);
    attempt.step = "ended";
    attempt.reason = reason;
  }

  private async keep(attempt: Attempt, credentials: WeixinCredentials) {
    attempt.confirmed = undefined;
    attempt.step = "saving";
    try {
      const account = await this.d.connect(credentials, attempt.abort.signal);
      this.forget(attempt);
      attempt.account = account;
      attempt.step = "connected";
    } catch (error) {
      this.end(attempt, error instanceof WeixinSignInError ? error.reason : "not_saved");
    }
  }

  private async code(attempt: Attempt) {
    const { data } = await weixinRequest({
      ...this.request(attempt),
      base: this.d.apiBaseUrl ?? WEIXIN_API,
      path: "/ilink/bot/get_bot_qrcode?bot_type=3",
      body: { local_token_list: [] },
      timeoutMs: CODE_TIMEOUT_MS,
    });
    const code = text(data.qrcode);
    const shown = text(data.qrcode_img_content);
    return code && shown && shown.length <= 2000 ? { code, shown } : undefined;
  }

  private request(attempt: Attempt) {
    return {
      fetch: this.d.fetch,
      signal: attempt.abort.signal,
      ...(this.d.appVersion ? { appVersion: this.d.appVersion } : {}),
    };
  }

  private async run(attempt: Attempt) {
    const { signal } = attempt.abort;
    for (let codes = 1; codes <= MAX_CODES; codes++) {
      const issued = await this.code(attempt);
      if (signal.aborted) return;
      if (!issued) return this.end(attempt, "unavailable");
      attempt.qr = issued.shown;
      attempt.renewed = codes > 1;
      attempt.pin = undefined;
      attempt.pinWrong = false;
      attempt.step = "waiting";
      if (await this.follow(attempt, issued.code)) return;
      if (signal.aborted) return;
    }
    this.end(attempt, "expired");
  }

  /** Follows one code; false when a new one is needed. */
  private async follow(attempt: Attempt, code: string): Promise<boolean> {
    const { signal } = attempt.abort;
    let base = this.d.apiBaseUrl ?? WEIXIN_API;
    for (;;) {
      const sent = attempt.pin;
      const query = `qrcode=${encodeURIComponent(code)}${sent ? `&verify_code=${encodeURIComponent(sent)}` : ""}`;
      const answer = await weixinRequest({
        ...this.request(attempt),
        base,
        path: `/ilink/bot/get_qrcode_status?${query}`,
        timeoutMs: STATUS_TIMEOUT_MS,
      }).catch(() => undefined);
      if (signal.aborted) return true;
      // No answer in time, or none at all: the code may still be scanned, so ask again.
      const status = text(answer?.data.status);
      if (answer && status === "confirmed") {
        const { data, at } = answer;
        const token = text(data.bot_token);
        const botId = text(data.ilink_bot_id);
        const userId = text(data.ilink_user_id);
        const baseUrl = data.baseurl
          ? (this.d.apiBaseUrl ?? weixinOrigin(data.baseurl))
          : (this.d.apiBaseUrl ?? WEIXIN_API);
        if (token) this.d.hide?.(token);
        if (!token || !botId || !userId || !baseUrl) this.end(attempt, "unavailable");
        else {
          attempt.step = "scanned";
          attempt.confirmed = {
            platform: "weixin",
            token,
            baseUrl,
            botId,
            userId,
            signedInAt: at,
          };
        }
        return true;
      }
      if (status === "expired" || status === "verify_code_blocked") return false;
      if (status === "binded_redirect") {
        this.end(attempt, "already_bound");
        return true;
      }
      if (status.includes("need_verifycode")) {
        attempt.pin = undefined;
        attempt.pinWrong = sent !== undefined;
        attempt.step = "pin";
        await new Promise<void>((resolve) => {
          attempt.pinGiven = resolve;
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
        if (signal.aborted) return true;
        continue;
      }
      if (status === "scaned") {
        // Also the answer that the digits were right.
        attempt.pin = undefined;
        attempt.step = "scanned";
      } else if (status === "scaned_but_redirect") {
        attempt.step = "scanned";
        const next = weixinOrigin(answer?.data.redirect_host);
        if (next && !this.d.apiBaseUrl) base = next;
      }
      await delay(BETWEEN_POLLS_MS, undefined, { signal }).catch(() => {});
      if (signal.aborted) return true;
    }
  }
}
