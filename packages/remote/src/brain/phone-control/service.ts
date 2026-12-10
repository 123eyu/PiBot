import {
  type ControlledPhone,
  hideBlockedApp,
  type PhoneControlDriver,
  PhoneControlError,
  type PhoneControlView,
  type PhoneScreen,
} from "@pibot/remote-contract";
import type { PhoneControlSettingsRepo } from "../../store/index.ts";

/** A read this fresh is reused by the next judgement or step instead of asking the phone again. */
const SCREEN_TTL_MS = 2_000;
/** One slow driver must not hold up the others when phones are listed. */
const LIST_TIMEOUT_MS = 5_000;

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
  private readonly drivers = new Map<string, PhoneControlDriver>();
  private readonly screens = new Map<string, { screen: PhoneScreen; at: number }>();

  constructor(
    private readonly settings: PhoneControlSettingsRepo,
    private readonly warn: (code: string, driver: string) => void,
  ) {}

  register(driver: PhoneControlDriver) {
    if (this.drivers.has(driver.id)) throw new Error(`Phone driver taken: ${driver.id}`);
    this.drivers.set(driver.id, driver);
    return () => {
      if (this.drivers.get(driver.id) === driver) this.drivers.delete(driver.id);
    };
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
    const phones = await this.phones(signal);
    const pick = (phone: ControlledPhone): PhoneChoice => {
      const driver = this.drivers.get(phone.driver);
      return driver ? { phone, driver } : { problem: "unknown", phones };
    };
    if (requested) {
      const wanted = requested.trim().toLowerCase();
      const matches = phones.filter(
        ({ phone }) =>
          phone.id.toLowerCase() === wanted ||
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
    options: { screenshot?: boolean; fresh?: boolean } = {},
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
      options.screenshot ? { screenshot: true } : {},
      signal,
    );
    signal.throwIfAborted();
    const screen = hideBlockedApp(raw);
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
