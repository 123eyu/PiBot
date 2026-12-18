import { createHash } from "node:crypto";
import {
  type ControlledPhone,
  hideBlockedApp,
  type PhoneControlDriver,
  PhoneControlError,
  type PhoneControlStopReason,
  type PhoneControlView,
  type PhoneScreen,
} from "@pibot/remote-contract";
import type { PhoneControlSettingsRepo } from "../../store/index.ts";
import { PhoneAppNames } from "./app-names.ts";

/** A read this fresh is reused by the next judgement or step instead of asking the phone again. */
const SCREEN_TTL_MS = 2_000;
/** One slow driver must not hold up the others when phones are listed. */
const LIST_TIMEOUT_MS = 5_000;
/** A run that touched a phone this recently is still "operating" it when the person says stop. */
const OPERATING_MS = 10 * 60_000;
const STOPPED_RUNS_MAX = 200;
const SHOWN_MAX = 100;
/** Steps of one run follow each other closely; a longer gap means the phone is free. */
const BUSY_MS = 30_000;

export type PhoneChoice =
  | { phone: ControlledPhone; driver: PhoneControlDriver }
  | {
      problem: "none" | "not_allowed" | "ambiguous" | "unknown";
      phones: { phone: ControlledPhone; allowed: boolean }[];
      name?: string;
    };

/**
 * The common layer over the phone drivers: which phones exist, which the person lets Bots operate,
 * and screen reads with banking / wallet / password apps withheld. Drivers register here (the
 * Pinky driver at start, the paired-app driver from its own module).
 */
export class PhoneControlService {
  readonly appNames = new PhoneAppNames();
  private readonly drivers = new Map<string, PhoneControlDriver>();
  private readonly screens = new Map<string, { screen: PhoneScreen; at: number }>();
  /** What each conversation was last shown of a phone: its element numbers mean that read. */
  private readonly shown = new Map<string, PhoneScreen>();
  /** phone id → run id → when that run last called a phone tool on it, and for which chat. */
  private readonly operating = new Map<string, Map<string, { at: number; conversation: string }>>();
  /** Runs the person stopped from a phone; their later phone calls are refused. Oldest first. */
  private readonly stoppedRuns = new Map<string, PhoneControlStopReason>();

  constructor(
    private readonly settings: PhoneControlSettingsRepo,
    private readonly warn: (code: string, driver: string) => void,
    /** Ends a Bot run the person stopped from the phone, as the Stop button in chat would. */
    private readonly endRun: (runId: string) => void = () => undefined,
    /** Stop or the switch on the phone: later steps ask again, in every conversation. */
    private readonly askAgain: (phone: string) => void = () => undefined,
  ) {}

  register(driver: PhoneControlDriver) {
    if (this.drivers.has(driver.id)) throw new Error(`Phone driver taken: ${driver.id}`);
    this.drivers.set(driver.id, driver);
    const offStopped = driver.onStopped?.((phone, reason) => this.stop(phone, reason));
    return () => {
      offStopped?.();
      if (this.drivers.get(driver.id) === driver) this.drivers.delete(driver.id);
    };
  }

  /** The opaque token a driver passes to the phone for this run (never the run id itself). */
  runToken(runId: string) {
    return createHash("sha256").update(`phone-control:${runId}`).digest("base64url").slice(0, 22);
  }

  /** A run is about to operate this phone. */
  begin(phone: string, runId: string, conversation: string) {
    const now = Date.now();
    const runs =
      this.operating.get(phone) ?? new Map<string, { at: number; conversation: string }>();
    for (const [id, { at }] of runs) if (now - at >= OPERATING_MS) runs.delete(id);
    runs.set(runId, { at: now, conversation });
    this.operating.set(phone, runs);
  }

  /**
   * Another chat's Bot in the middle of operating this phone: two at once would mix up their
   * steps. The next turn of the same chat simply goes on.
   */
  busyWith(phone: string, conversation: string) {
    const now = Date.now();
    for (const [id, run] of this.operating.get(phone) ?? [])
      if (run.conversation !== conversation && now - run.at < BUSY_MS && !this.stoppedRuns.has(id))
        return true;
    return false;
  }

  /** The Bot is about to read this screen's element numbers. */
  show(phone: string, conversation: string, screen: PhoneScreen) {
    this.appNames.learn(phone, screen.app);
    const key = `${phone}\0${conversation}`;
    this.shown.delete(key);
    this.shown.set(key, screen);
    if (this.shown.size > SHOWN_MAX) {
      const oldest = this.shown.keys().next().value;
      if (oldest !== undefined) this.shown.delete(oldest);
    }
  }

  lastShown(phone: string, conversation: string) {
    return this.shown.get(`${phone}\0${conversation}`);
  }

  /** Why the person stopped this run from a phone, when they did. */
  stoppedReason(runId: string) {
    return this.stoppedRuns.get(runId);
  }

  /**
   * The person stopped Bots on this phone (Stop, a touch on its screen, the switch): every run
   * operating it ends now, and none of them may touch the phone again. A new run starts afresh.
   */
  stop(phone: string, reason: PhoneControlStopReason, runId?: string) {
    const now = Date.now();
    const runs = new Set<string>(runId ? [runId] : []);
    for (const [id, { at }] of this.operating.get(phone) ?? [])
      if (now - at < OPERATING_MS) runs.add(id);
    this.operating.delete(phone);
    this.changed(phone);
    // A touch only takes the screen over for now; Stop and the switch withdraw the permission.
    if (reason !== "user_touch") this.askAgain(phone);
    for (const id of runs) {
      if (this.stoppedRuns.has(id)) continue;
      this.stoppedRuns.set(id, reason);
      this.endRun(id);
    }
    while (this.stoppedRuns.size > STOPPED_RUNS_MAX) {
      const oldest = this.stoppedRuns.keys().next().value;
      if (oldest === undefined) break;
      this.stoppedRuns.delete(oldest);
    }
  }

  driverFor(phone: ControlledPhone) {
    return this.drivers.get(phone.driver);
  }

  async phones(signal: AbortSignal) {
    const lists = await Promise.all(
      [...this.drivers.values()].map(async (driver) => {
        try {
          return await driver.list(AbortSignal.any([signal, AbortSignal.timeout(LIST_TIMEOUT_MS)]));
        } catch (error) {
          signal.throwIfAborted();
          // A driver that cannot list now (its program is gone) simply offers no phones.
          this.warn(error instanceof PhoneControlError ? error.status : "list_failed", driver.id);
          return [];
        }
      }),
    );
    return lists.flat().map((phone) => ({ phone, allowed: this.settings.allowed(phone) }));
  }

  /** The phone a call names (id or name), or the only operable one when it names none. */
  async choose(requested: string | undefined, signal: AbortSignal): Promise<PhoneChoice> {
    const first = this.pick(requested, await this.phones(signal));
    const away = this.awayPhone(first);
    if (!away) return first;
    // Phones freeze apps in the background, so a link that dropped while the Bot was thinking or
    // waiting for an answer usually comes back once the phone is woken.
    await this.drivers.get(away.driver)?.reconnect?.(away.id, signal);
    signal.throwIfAborted();
    return this.pick(requested, await this.phones(signal));
  }

  /** The one phone this call is about, when it is allowed and merely offline. */
  private awayPhone(choice: PhoneChoice): ControlledPhone | undefined {
    const candidates =
      "driver" in choice
        ? [choice.phone]
        : choice.problem === "none"
          ? choice.phones.filter(({ allowed }) => allowed).map(({ phone }) => phone)
          : [];
    const away = candidates.filter((phone) => !phone.online && phone.noteCode === "offline");
    return away.length === 1 ? away[0] : undefined;
  }

  private pick(
    requested: string | undefined,
    phones: { phone: ControlledPhone; allowed: boolean }[],
  ): PhoneChoice {
    const pick = (phone: ControlledPhone): PhoneChoice => {
      const driver = this.drivers.get(phone.driver);
      return driver ? { phone, driver } : { problem: "unknown", phones };
    };
    if (requested) {
      const wanted = requested.trim().toLowerCase();
      const internalId = wanted.replace(/^connected:/, "pinky:");
      const matches = phones.filter(
        ({ phone }) =>
          phone.id.toLowerCase() === internalId ||
          phone.name.toLowerCase() === wanted ||
          (wanted === "pinky" && phone.driver === "pinky" && phone.id === "pinky:*"),
      );
      const match = matches.length === 1 ? matches[0] : undefined;
      if (!match)
        return {
          problem: matches.length > 1 ? "ambiguous" : "unknown",
          phones,
          name: requested.slice(0, 200),
        };
      return match.allowed
        ? pick(match.phone)
        : { problem: "not_allowed", phones, name: match.phone.name };
    }
    const usable = phones.filter(({ phone, allowed }) => allowed && phone.online);
    if (usable.length === 1 && usable[0]) return pick(usable[0].phone);
    return {
      problem: usable.length ? "ambiguous" : phones.some((p) => p.allowed) ? "none" : "not_allowed",
      phones,
    };
  }

  /** The current screen, from a read made moments ago when there is one. */
  async read(
    choice: { phone: ControlledPhone; driver: PhoneControlDriver },
    signal: AbortSignal,
    options: { screenshot?: boolean; fresh?: boolean; run?: string } = {},
  ): Promise<PhoneScreen> {
    const cached = this.screens.get(choice.phone.id);
    if (
      cached &&
      !options.fresh &&
      Date.now() - cached.at < SCREEN_TTL_MS &&
      (!options.screenshot || cached.screen.screenshot)
    )
      return cached.screen;
    const raw = await choice.driver.screen(
      choice.phone.id,
      {
        ...(options.screenshot ? { screenshot: true } : {}),
        ...(options.run ? { run: options.run } : {}),
      },
      signal,
    );
    signal.throwIfAborted();
    const screen = hideBlockedApp(raw);
    this.appNames.learn(choice.phone.id, screen.app);
    this.screens.set(choice.phone.id, { screen, at: Date.now() });
    // A driver may answer for "any phone" under the phone's real id.
    if (screen.phone !== choice.phone.id)
      this.screens.set(screen.phone, { screen, at: Date.now() });
    return screen;
  }

  /** After any step the screen is different; the next judgement reads again. */
  changed(phone: string) {
    this.screens.delete(phone);
    // "Any Pinky phone" and the phone it turned out to be share one screen.
    if (phone.startsWith("pinky:"))
      for (const key of this.screens.keys()) if (key.startsWith("pinky:")) this.screens.delete(key);
  }

  used(phone: ControlledPhone) {
    if (phone.id === "pinky:*") return;
    this.settings.used(phone, new Date());
  }

  async view(signal: AbortSignal, pinky: PhoneControlView["pinky"]["status"]) {
    const live = await this.phones(signal);
    const stored = this.settings.get();
    const seen = new Set(live.map(({ phone }) => phone.id));
    const remembered = Object.entries(stored.phones)
      .filter(([id]) => !seen.has(id))
      .map(([id, phone]) => ({
        phone: {
          id,
          name: phone.name,
          driver: phone.driver,
          ...(phone.platform ? { platform: phone.platform } : {}),
          online: false,
        },
        allowed: this.settings.allowed({ id, driver: phone.driver }),
      }));
    return {
      phones: [...live, ...remembered]
        .filter(({ phone }) => phone.id !== "pinky:*")
        .slice(0, 100)
        .map(({ phone, allowed }) => ({
          ...phone,
          allowed,
          ...(stored.phones[phone.id]?.lastUsedAt
            ? { lastUsedAt: stored.phones[phone.id]?.lastUsedAt }
            : {}),
        })),
      pinky: { status: pinky, allowed: stored.pinky.allowed },
    } satisfies PhoneControlView;
  }

  async dispose() {
    await Promise.all(
      [...this.drivers.values()].map((driver) => driver.dispose?.().catch(() => undefined)),
    );
  }
}
