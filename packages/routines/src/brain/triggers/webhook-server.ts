import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Routine, RoutineTrigger, WebhookTrigger } from "@pibot/protocol";
import { BotsRepo } from "@pibot/storage";
import type { RoutineService } from "../service.ts";

/** Preferred loopback port so webhook URLs stay stable across restarts; falls back to ephemeral port if busy. */
const PREFERRED_PORT = 17890;
const MAX_BODY_BYTES = 64 * 1024;
/** A body over the limit is still read (and thrown away) up to here, so the sender gets its 413. */
const MAX_DISCARDED_BYTES = 1024 * 1024;
const MAX_PAYLOAD_CHARS = 4096;
const REQUEST_TIMEOUT_MS = 10_000;

function tokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function writeJson(res: ServerResponse, status: number, body: Record<string, unknown>) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function readBoundedBody(
  req: IncomingMessage,
  maxBytes: number,
  timeoutMs: number,
): Promise<{ body: string; bytes: number } | { error: "payload_too_large" | "request_timeout" }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const finish = (
      result: { body: string; bytes: number } | { error: "payload_too_large" | "request_timeout" },
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      req.destroy();
      finish({ error: "request_timeout" });
    }, timeoutMs);
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes <= maxBytes) {
        chunks.push(chunk);
        return;
      }
      chunks.length = 0;
      // Closing the connection mid-upload would show the sender a broken connection, not the reason.
      if (bytes > MAX_DISCARDED_BYTES) {
        req.destroy();
        finish({ error: "payload_too_large" });
      }
    });
    req.on("end", () => {
      if (bytes > maxBytes) {
        finish({ error: "payload_too_large" });
        return;
      }
      finish({ body: Buffer.concat(chunks).toString("utf8"), bytes });
    });
    req.on("error", () => {
      finish({ error: "request_timeout" });
    });
  });
}

function formatInboundPayload(
  raw: string,
  contentType: string,
): { payload: string; truncated: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { payload: "", truncated: false };
  let formatted = trimmed;
  if (contentType.includes("json")) {
    try {
      formatted = JSON.stringify(JSON.parse(trimmed));
    } catch {
      // Keep raw text when caller declared JSON but sent plain text.
    }
  }
  const truncated = formatted.length > MAX_PAYLOAD_CHARS;
  return {
    payload: formatted.slice(0, MAX_PAYLOAD_CHARS),
    truncated,
  };
}

/**
 * Loopback-only (`127.0.0.1`) HTTP receiver for inbound routine webhook triggers.
 * Started lazily only while at least one enabled routine has a webhook trigger, and closed
 * automatically when no webhook triggers remain or when the routine service pauses/stops.
 */
export class RoutineWebhookServer {
  private server: Server | null = null;
  private boundPort: number | null = null;
  private starting: Promise<void> | null = null;
  private readonly lastFiredAt = new Map<string, number>();
  /** Routines whose request is between the synchronous checks and the queued run. */
  private readonly inFlight = new Set<string>();

  constructor(private readonly service: RoutineService) {}

  info(): { listening: boolean; port: number | null; baseUrl: string | null } {
    if (!this.server || this.boundPort === null) {
      return { listening: false, port: null, baseUrl: null };
    }
    return {
      listening: true,
      port: this.boundPort,
      baseUrl: `http://127.0.0.1:${this.boundPort}`,
    };
  }

  /** Synchronizes listener state with active routines; binds only when needed. */
  async sync() {
    if (this.service.stopping || this.service.sleeping) {
      await this.stop();
      return;
    }
    const needed = this.hasActiveWebhookRoutine();
    if (!needed) {
      await this.stop();
      return;
    }
    await this.ensureStarted();
  }

  private hasActiveWebhookRoutine(): boolean {
    if (this.service.host.suspended || this.service.settings.pausedUntil()) return false;
    for (const routine of this.service.routines()) {
      if (!routine.enabled || routine.deletedAt || routine.pausedReason) continue;
      if (routine.triggers.some((t) => t.config.kind === "webhook")) return true;
    }
    return false;
  }

  async ensureStarted() {
    if (this.server && this.boundPort !== null) return;
    if (this.starting) return this.starting;
    this.starting = this.bindServer().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async bindServer() {
    const tryListen = (port: number) =>
      new Promise<Server>((resolve, reject) => {
        const srv = createServer((req, res) => {
          void this.handleRequest(req, res).catch(() => {
            if (!res.headersSent) writeJson(res, 500, { ok: false, error: "internal" });
          });
        });
        srv.once("error", (err) => {
          srv.close();
          reject(err);
        });
        srv.listen(port, "127.0.0.1", () => resolve(srv));
      });

    let srv: Server;
    try {
      srv = await tryListen(PREFERRED_PORT);
    } catch {
      // Preferred port may be held by another Pi Bot instance or local service; fall back cleanly.
      srv = await tryListen(0);
    }
    const addr = srv.address() as AddressInfo | null;
    if (!addr || typeof addr === "string") {
      srv.close();
      return;
    }
    if (this.service.stopping || this.service.sleeping) {
      srv.close();
      return;
    }
    this.server = srv;
    this.boundPort = addr.port;
    this.service.deps.logger.info(`Routine webhook listener ready port=${addr.port}`);
  }

  async stop() {
    const srv = this.server;
    this.server = null;
    this.boundPort = null;
    if (!srv) return;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
      // Drop idle keep-alive sockets promptly on shutdown/pause.
      srv.closeAllConnections?.();
    });
  }

  private findTriggerByToken(
    token: string,
  ): { routine: Routine; trigger: RoutineTrigger & { config: WebhookTrigger } } | undefined {
    let matched:
      | { routine: Routine; trigger: RoutineTrigger & { config: WebhookTrigger } }
      | undefined;
    // Constant-time scan over every active webhook trigger to avoid token-prefix timing leaks.
    for (const routine of this.service.routines()) {
      if (routine.deletedAt) continue;
      for (const trigger of routine.triggers) {
        if (trigger.config.kind !== "webhook") continue;
        if (tokenEquals(trigger.config.token, token)) {
          matched = {
            routine,
            trigger: trigger as RoutineTrigger & { config: WebhookTrigger },
          };
        }
      }
    }
    return matched;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse) {
    if (req.method !== "POST") {
      writeJson(res, 405, { ok: false, error: "method_not_allowed" });
      return;
    }
    const urlPath = (req.url ?? "").split("?")[0] ?? "";
    const match = /^\/hooks\/(wh_[a-f0-9]{24,64})$/.exec(urlPath);
    if (!match?.[1]) {
      writeJson(res, 404, { ok: false, error: "not_found" });
      return;
    }
    const found = this.findTriggerByToken(match[1]);
    if (!found) {
      writeJson(res, 404, { ok: false, error: "not_found" });
      return;
    }
    const { routine, trigger } = found;
    const bot = new BotsRepo(this.service.deps.db).get(routine.botId);
    if (
      !routine.enabled ||
      routine.pausedReason ||
      routine.authorizationError ||
      !bot ||
      bot.archivedAt ||
      this.service.settings.pausedUntil() ||
      this.service.host.suspended
    ) {
      this.service.audit("routine.webhook.rejected", routine, {
        actor: "automatic",
        reasonCode: "routine_inactive",
      });
      writeJson(res, 404, { ok: false, error: "routine_inactive" });
      return;
    }

    // Cooldown, overlap and the claim are checked synchronously before any await, so two requests
    // arriving together cannot both pass and race into the one-active-run index (which answered 500).
    const now = Date.now();
    const cooldownMs = trigger.config.cooldownSec * 1000;
    const prev = this.lastFiredAt.get(trigger.id) ?? 0;
    if (cooldownMs > 0 && now - prev < cooldownMs) {
      this.service.audit("routine.webhook.rejected", routine, {
        actor: "automatic",
        reasonCode: "cooldown",
      });
      writeJson(res, 429, { ok: false, error: "cooldown" });
      return;
    }
    if (this.inFlight.has(routine.id) || this.service.runs.hasActive(routine.id)) {
      this.service.audit("routine.webhook.rejected", routine, {
        actor: "automatic",
        reasonCode: "already_running",
      });
      writeJson(res, 429, { ok: false, error: "already_running" });
      return;
    }
    this.inFlight.add(routine.id);
    try {
      await this.accept(req, res, routine, trigger, now);
    } finally {
      this.inFlight.delete(routine.id);
    }
  }

  private async accept(
    req: IncomingMessage,
    res: ServerResponse,
    routine: Routine,
    trigger: RoutineTrigger & { config: WebhookTrigger },
    now: number,
  ) {
    const bodyResult = await readBoundedBody(req, MAX_BODY_BYTES, REQUEST_TIMEOUT_MS);
    if ("error" in bodyResult) {
      this.service.audit("routine.webhook.rejected", routine, {
        actor: "automatic",
        reasonCode: bodyResult.error,
      });
      writeJson(res, bodyResult.error === "payload_too_large" ? 413 : 408, {
        ok: false,
        error: bodyResult.error,
      });
      return;
    }

    if (!(await this.service.authorizationReady(routine))) {
      this.service.audit("routine.webhook.rejected", routine, {
        actor: "automatic",
        reasonCode: "reauthorization_required",
      });
      writeJson(res, 409, { ok: false, error: "reauthorization_required" });
      return;
    }

    const rawContentType =
      String(req.headers["content-type"] ?? "text/plain")
        .split(";")[0]
        ?.trim()
        .slice(0, 120) || "text/plain";
    const { payload, truncated } = formatInboundPayload(bodyResult.body, rawContentType);

    this.lastFiredAt.set(trigger.id, now);
    const run = await this.service.queue.submit(async () => {
      const enqueued = this.service.runs.enqueue(
        {
          routineId: routine.id,
          botId: routine.botId,
          triggerId: trigger.id,
          reason: "webhook",
          scheduledFor: new Date(now).toISOString(),
          dedupeKey: `webhook:${randomUUID()}`,
        },
        this.service.timing.queueWaitMs,
      );
      this.service.audit("routine.webhook.triggered", routine, {
        actor: "automatic",
        routineRunId: enqueued.id,
        bytes: bodyResult.bytes,
      });
      await this.service.publish(enqueued, routine, {
        paths: [],
        total: 0,
        webhook: {
          ...(trigger.config.label ? { label: trigger.config.label } : {}),
          contentType: rawContentType,
          payload,
          truncated,
        },
      });
      return enqueued;
    });

    writeJson(res, 202, { ok: true, runId: run.id });
  }
}
