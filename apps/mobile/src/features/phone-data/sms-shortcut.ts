import { type PhoneSmsCode, RpcError, RpcErrorCodes } from "@pibot/protocol";
import type { LocalData } from "../../storage/types.ts";

/**
 * iPhone lets no app read messages. A Shortcuts automation the owner sets up once ("when a
 * message contains 验证码 / code") runs the Pi Bot shortcut, which opens
 * `pibot-mobile://sms-code?code=…&sender=…`. Only the code and the sender's last four digits are
 * kept, in memory, and only a Bot waiting in phone_sms_code (or starting to wait within the
 * look-back window, as Android's inbox look-back does) receives them. Nothing is ever stored.
 */
export const SMS_SHORTCUT_NAME = "Pi Bot SMS Code";
/**
 * The signed shortcut on the website. Source: assets/shortcuts/pi-bot-sms-code.shortcut.plist,
 * signed on a Mac with `shortcuts sign --mode anyone`. Shortcuts names an imported shortcut after
 * its file, so the file keeps SMS_SHORTCUT_NAME (the test button runs the shortcut by that name).
 */
export const SMS_SHORTCUT_URL = "https://pibot.space/shortcuts/Pi%20Bot%20SMS%20Code.shortcut";
/** Same window as Android: the page may send the SMS before the Bot starts waiting. */
export const SMS_SHORTCUT_LOOK_BACK_MS = 300_000;
const TEST_MS = 120_000;
const STATUS_KEY = "phoneSmsShortcut";
/** A code is 4–8 letters or digits with at least one digit (so a stray word never passes). */
const CODE = /^(?=[A-Za-z]*\d)[A-Za-z0-9]{4,8}$/;
/** A sender the phone can take digits from; a contact name or service name gives none. */
const NUMBER = /^\+?[\d\s().-]{4,32}$/;

export type SmsShortcutStatus = "none" | "added" | "tested";
/** delivered: a waiting Bot got it; held: kept in memory for the look-back window; tested: test run. */
export type SmsLinkOutcome = "delivered" | "held" | "tested" | "invalid";

/** Exactly `code` and optionally `sender`, each once; anything else drops the whole link. */
export function parseSmsCodeLink(params: Record<string, unknown>): PhoneSmsCode | undefined {
  const keys = Object.keys(params);
  if (!keys.includes("code") || keys.some((key) => key !== "code" && key !== "sender")) return;
  const { code, sender } = params;
  if (typeof code !== "string" || !CODE.test(code)) return;
  if (sender !== undefined && (typeof sender !== "string" || sender.length > 64)) return;
  const digits = sender && NUMBER.test(sender.trim()) ? sender.replace(/\D/g, "") : "";
  return { code, senderLast4: digits.length >= 4 ? digits.slice(-4) : null };
}
/** A phone-number hint narrows to that sender when the sender is known; other hints cannot match. */
function matches(hint: string | undefined, code: PhoneSmsCode) {
  const digits = hint && NUMBER.test(hint.trim()) ? hint.replace(/\D/g, "") : "";
  return digits.length < 4 || !code.senderLast4 || digits.endsWith(code.senderLast4);
}

/** One per phone: the deep link delivers here, the computer's and the offline Bot's calls wait here. */
export class SmsShortcutInbox {
  private waiter?: { hint?: string; deadline: number; resolve(code: PhoneSmsCode): void };
  private held?: { code: PhoneSmsCode; at: number; timer: ReturnType<typeof setTimeout> };
  private testUntil = 0;
  private readonly listeners = new Set<() => void>();
  constructor(
    private readonly data: LocalData,
    private readonly now: () => number = () => performance.now(),
  ) {}
  async status(): Promise<SmsShortcutStatus> {
    const value = await this.data.get(STATUS_KEY);
    return value === "added" || value === "tested" ? value : "none";
  }
  /** The owner says the automation exists; only a received link proves it works. */
  async markAdded() {
    if ((await this.status()) === "none") await this.setStatus("added");
  }
  /** The next link within two minutes is a test: it proves the shortcut and reaches no Bot. */
  startTest() {
    this.testUntil = this.now() + TEST_MS;
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  async deliver(params: Record<string, unknown>): Promise<SmsLinkOutcome> {
    const code = parseSmsCodeLink(params);
    if (!code) return "invalid";
    const at = this.now();
    const testing = at < this.testUntil;
    this.testUntil = 0;
    const waiter = this.waiter;
    // The link arrived now. Don't let an asynchronous status write race the wait's timeout.
    let outcome: SmsLinkOutcome;
    if (testing) {
      outcome = "tested";
    } else if (waiter && at <= waiter.deadline && matches(waiter.hint, code)) {
      waiter.resolve(code);
      outcome = "delivered";
    } else {
      this.drop();
      const timer = setTimeout(() => this.drop(), SMS_SHORTCUT_LOOK_BACK_MS);
      this.held = { code, at, timer };
      outcome = "held";
    }
    // A working link is the proof the shortcut is set up; a failed write only delays the badge.
    await this.setStatus("tested").catch(() => undefined);
    return outcome;
  }
  /** Throws phone_busy / phone_sms_timeout as RpcErrors, or the signal's reason. */
  wait(hint: string | undefined, waitMs: number, signal: AbortSignal): Promise<PhoneSmsCode> {
    signal.throwIfAborted();
    if (this.waiter) throw new RpcError(RpcErrorCodes.unsupported, "phone_busy");
    const held = this.held;
    if (held && this.now() - held.at <= SMS_SHORTCUT_LOOK_BACK_MS && matches(hint, held.code)) {
      this.drop();
      return Promise.resolve(held.code);
    }
    return new Promise<PhoneSmsCode>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        if (this.waiter === waiter) this.waiter = undefined;
      };
      const waiter = {
        ...(hint ? { hint } : {}),
        deadline: this.now() + waitMs,
        resolve: (code: PhoneSmsCode) => {
          finish();
          resolve(code);
        },
      };
      const timer = setTimeout(() => {
        finish();
        reject(new RpcError(RpcErrorCodes.unsupported, "phone_sms_timeout"));
      }, waitMs);
      function abort() {
        finish();
        reject(signal.reason);
      }
      signal.addEventListener("abort", abort, { once: true });
      this.waiter = waiter;
    });
  }
  /** Forgets any held code; called when the runtime goes away. */
  dispose() {
    this.drop();
    this.listeners.clear();
  }
  private drop() {
    if (this.held) clearTimeout(this.held.timer);
    this.held = undefined;
  }
  private async setStatus(status: Exclude<SmsShortcutStatus, "none">) {
    if ((await this.status()) === status) return;
    await this.data.put(STATUS_KEY, status);
    for (const listener of this.listeners) listener();
  }
}
