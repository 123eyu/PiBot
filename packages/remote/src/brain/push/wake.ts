import { randomUUID } from "node:crypto";
import { AuditRepo, BotsRepo, transaction } from "@pibot/storage";
import { z } from "zod";
import { pushScope, roomScope } from "../link/identity.ts";
import type { RemoteLinkPort } from "../link/port.ts";
import type { RemoteResources } from "../runtime/context.ts";

const StoredPush = z.object({
  token: z.string().min(1),
  language: z.enum(["zh", "en"]),
  wake: z.boolean().optional(),
});

export type WakeFailureReason =
  | "not_phone"
  | "no_room"
  | "no_push_token"
  | "wake_disabled"
  | "room_secret_missing"
  | "token_changed"
  | "rate_limited"
  | "push_unregistered"
  | "push_failed"
  | "cancelled";

export type WakeSendResult = { ok: true } | { ok: false; reason: WakeFailureReason };

const RECENT_WAKE_WINDOW_MS = 25_000;

function parseStoredPush(raw: string | undefined) {
  if (!raw) return undefined;
  try {
    return StoredPush.safeParse(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/** Connection preparation only. The authenticated gateway still enforces every data grant. */
export class PhoneWake {
  private attempts = new Map<string, number[]>();
  private lastSentAt = new Map<string, number>();
  constructor(private readonly r: RemoteResources) {}
  /** True when a wake push for this phone already went out moments ago. */
  recentlySent(id: string) {
    const at = this.lastSentAt.get(id);
    return at !== undefined && Date.now() - at < RECENT_WAKE_WINDOW_MS;
  }
  async send(
    id: string,
    link: RemoteLinkPort,
    relayUrl: string,
    signal: AbortSignal,
  ): Promise<WakeSendResult> {
    const fail = (reason: WakeFailureReason): WakeSendResult => {
      this.r.ctx.logger.warn(
        JSON.stringify({ module: "remote", event: "phone_wake_failed", reason }),
      );
      new AuditRepo(this.r.ctx.db, this.r.ctx.redactor).append({
        botId: new BotsRepo(this.r.ctx.db).getMain()?.id ?? "",
        kind: "phone.wake",
        summary: "Phone wake / 唤醒手机",
        detail: { deviceId: id, reasonCode: reason },
      });
      return { ok: false, reason };
    };
    const device = this.r.devices.active(id);
    if (device.kind !== "phone") return fail("not_phone");
    if (!device.room) return fail("no_room");
    const saved = await this.r.secrets.get(pushScope(id), "token");
    const parsed = parseStoredPush(saved);
    if (!parsed?.success) return fail("no_push_token");
    if (parsed.data.wake !== true) return fail("wake_disabled");
    const roomSecret = await this.r.secrets.get(roomScope(id), "room");
    const current = await this.r.secrets.get(pushScope(id), "token");
    signal.throwIfAborted();
    if (current !== saved || !this.r.devices.active(id).pushToken) return fail("token_changed");
    if (!roomSecret) return fail("room_secret_missing");
    const times = (this.attempts.get(id) ?? []).filter((at) => Date.now() - at < 60_000);
    if (times.length >= 3) return fail("rate_limited");
    times.push(Date.now());
    this.attempts.set(id, times);
    try {
      await link.push({
        relayUrl,
        room: device.room,
        roomSecret,
        token: parsed.data.token,
        language: parsed.data.language,
        kind: "wake",
        route: { id: randomUUID(), expires: String(Date.now() + 30_000) },
        signal,
      });
      this.lastSentAt.set(id, Date.now());
      new AuditRepo(this.r.ctx.db, this.r.ctx.redactor).append({
        botId: new BotsRepo(this.r.ctx.db).getMain()?.id ?? "",
        kind: "phone.wake",
        summary: "Phone wake / 唤醒手机",
        detail: { deviceId: id, reasonCode: "sent" },
      });
      return { ok: true };
    } catch (error) {
      if (error instanceof Error && error.message === "remote_push_unregistered") {
        await this.forgetToken(id, parsed.data.token).catch(() => {
          this.r.ctx.logger.warn("Remote wake push token cleanup unavailable");
        });
        return fail("push_unregistered");
      }
      return fail(signal.aborted ? "cancelled" : "push_failed");
    }
  }
  private async forgetToken(id: string, token: string) {
    const saved = await this.r.secrets.get(pushScope(id), "token");
    const current = parseStoredPush(saved);
    if (!current?.success || current.data.token !== token) return;
    transaction(this.r.ctx.db, () => {
      this.r.secrets.remove(pushScope(id), "token");
      this.r.devices.pushReference(id, null);
    });
    this.r.audit(id, "remote.push", "token_unregistered", "automatic");
  }
}
