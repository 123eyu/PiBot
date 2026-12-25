import { lookup } from "node:dns/promises";
import type { BrainRedactor, LocalService } from "@pibot/brain/kit";
import { abortable } from "@pibot/brain/kit";
import {
  isApprovablePrivateIp,
  isCloudMetadataAddress,
  isCloudMetadataHost,
  isIpLiteral,
  isLoopbackOrUnspecifiedAddress,
  isProxyFakeIp,
  isPublicIpAddress,
  matchesPibotServiceEndpoint,
  type Routine,
  type RoutineRun,
  type RoutineWebhookDelivery,
  type RoutineWebhookFormat,
} from "@pibot/protocol";
import { AuditRepo } from "@pibot/storage";
import { bareHost } from "../checks/origin.ts";

const OUTBOUND_TIMEOUT_MS = 10_000;
const DNS_TIMEOUT_MS = 3_000;
const MAX_SUMMARY_CHARS = 1_800;
const MAX_ANSWER_BYTES = 8 * 1024;

export interface WebhookDeliveryResult {
  ok: boolean;
  httpStatus: number | null;
  errorCode: string | null;
  durationMs: number;
}

function portOf(url: URL): number {
  return Number(url.port || (url.protocol === "https:" ? 443 : 80));
}

async function resolveTargetAddresses(url: URL, signal: AbortSignal): Promise<string[]> {
  const host = bareHost(url);
  if (isIpLiteral(host)) return [host];
  const answers = await abortable(
    lookup(host, { all: true, verbatim: true }),
    AbortSignal.any([signal, AbortSignal.timeout(DNS_TIMEOUT_MS)]),
  );
  return answers.map(({ address }) => address);
}

/**
 * SSRF safety check for outbound routine webhooks.
 * Cloud metadata and Pi Bot's own service endpoints (including the inbound webhook listener) are
 * always blocked. Loopback and RFC1918/LAN addresses are blocked unless `allowLocal` is explicitly
 * opted in by the user.
 */
async function validateWebhookTarget(
  url: URL,
  allowLocal: boolean,
  pibotEndpoints: readonly { host: string; port: number }[],
  signal: AbortSignal,
): Promise<{ ok: true } | { ok: false; errorCode: string }> {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, errorCode: "unsupported_url" };
  }
  const host = bareHost(url);
  const port = portOf(url);
  if (isCloudMetadataHost(host)) return { ok: false, errorCode: "cloud_metadata_denied" };
  if (matchesPibotServiceEndpoint(host, port, pibotEndpoints)) {
    return { ok: false, errorCode: "pibot_local_service_denied" };
  }
  let addresses: string[];
  try {
    addresses = await resolveTargetAddresses(url, signal);
  } catch {
    signal.throwIfAborted();
    return { ok: false, errorCode: "dns_failed" };
  }
  if (!addresses.length || addresses.length > 64) {
    return { ok: false, errorCode: "dns_failed" };
  }
  if (addresses.some(isCloudMetadataAddress)) {
    return { ok: false, errorCode: "cloud_metadata_denied" };
  }
  if (addresses.some((addr) => matchesPibotServiceEndpoint(addr, port, pibotEndpoints))) {
    return { ok: false, errorCode: "pibot_local_service_denied" };
  }
  const allPublic = addresses.every((addr) => isPublicIpAddress(addr) || isProxyFakeIp(addr));
  if (allPublic) return { ok: true };
  if (!allowLocal) return { ok: false, errorCode: "private_address_denied" };
  const allAllowedLocal = addresses.every(
    (addr) =>
      isLoopbackOrUnspecifiedAddress(addr) ||
      isApprovablePrivateIp(addr) ||
      isPublicIpAddress(addr) ||
      isProxyFakeIp(addr),
  );
  return allAllowedLocal ? { ok: true } : { ok: false, errorCode: "private_address_denied" };
}

function buildPayload(
  format: RoutineWebhookFormat,
  data: {
    event: "routine.run.completed" | "routine.webhook.test";
    routineId: string | null;
    routineName: string;
    runId: string | null;
    status: string;
    attention: boolean;
    attentionReason: string | null;
    errorCode: string | null;
    summary: string;
    finishedAt: string;
  },
): Record<string, unknown> {
  if (format === "generic") {
    return data;
  }
  const statusLabel = data.event === "routine.webhook.test" ? "Test" : data.status;
  const header = `Pi Bot · ${data.routineName} (${statusLabel})`;
  const lines = [header];
  if (data.attentionReason) lines.push(`Attention: ${data.attentionReason}`);
  if (data.errorCode) lines.push(`Error: ${data.errorCode}`);
  if (data.summary) lines.push(data.summary);
  const text = lines.join("\n").slice(0, 2000);

  if (format === "feishu") {
    return { msg_type: "text", content: { text } };
  }
  if (format === "dingtalk") {
    return { msgtype: "text", text: { content: text } };
  }
  // Slack incoming webhook format.
  return { text };
}

export function shouldSendWebhook(delivery: RoutineWebhookDelivery, run: RoutineRun): boolean {
  if (delivery.on === "always") return true;
  if (delivery.on === "on_error") {
    return run.status === "failed" || run.status === "timeout";
  }
  // on_attention: failed, timeout, flagged attention, or blocked approval steps.
  return run.status !== "done" || !!run.attentionReason || (run.blockedSteps?.length ?? 0) > 0;
}

/** The start of an answer as text, or null when it is longer than an acknowledgement or breaks off. */
async function readShortAnswer(response: Response): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks).toString("utf8");
      size += value.byteLength;
      if (size > MAX_ANSWER_BYTES) return null;
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/**
 * Feishu and DingTalk answer HTTP 200 even when their robot refuses a message (missing keyword,
 * signing switched on, too many messages), so only the number in the body tells. An answer without
 * that number counts as delivered: the address may be a relay that only accepts the same format.
 */
async function refusalOf(format: RoutineWebhookFormat, response: Response): Promise<string | null> {
  if (format !== "feishu" && format !== "dingtalk") {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const answer = await readShortAnswer(response);
  if (!answer) return null;
  let body: unknown;
  try {
    body = JSON.parse(answer);
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;
  const code = (body as Record<string, unknown>)[format === "feishu" ? "code" : "errcode"];
  return Number.isSafeInteger(code) && code !== 0 ? `refused_${code}` : null;
}

async function postWebhook(params: {
  delivery: RoutineWebhookDelivery;
  payload: Record<string, unknown>;
  event: string;
  deliveryId: string;
  pibotEndpoints: readonly { host: string; port: number }[];
  signal: AbortSignal;
}): Promise<WebhookDeliveryResult> {
  const started = performance.now();
  let url: URL;
  try {
    url = new URL(params.delivery.url);
  } catch {
    return { ok: false, httpStatus: null, errorCode: "unsupported_url", durationMs: 0 };
  }
  const check = await validateWebhookTarget(
    url,
    params.delivery.allowLocal,
    params.pibotEndpoints,
    params.signal,
  );
  if (!check.ok) {
    return {
      ok: false,
      httpStatus: null,
      errorCode: check.errorCode,
      durationMs: Math.max(0, Math.round(performance.now() - started)),
    };
  }
  try {
    const response = await fetch(url.href, {
      method: "POST",
      // Never follow redirects automatically so a public URL cannot bounce to a private/metadata IP.
      redirect: "manual",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": "PiBot-Routine-Webhook/1.0",
        "X-PiBot-Event": params.event,
        "X-PiBot-Delivery": params.deliveryId,
      },
      body: JSON.stringify(params.payload),
      signal: AbortSignal.any([params.signal, AbortSignal.timeout(OUTBOUND_TIMEOUT_MS)]),
    });
    const accepted = response.status >= 200 && response.status < 300;
    // Reading or cancelling the body also releases the underlying socket cleanly.
    const refusal = accepted ? await refusalOf(params.delivery.format, response) : null;
    if (!accepted) await response.body?.cancel().catch(() => {});
    const durationMs = Math.max(0, Math.round(performance.now() - started));
    if (response.status >= 300 && response.status < 400) {
      return { ok: false, httpStatus: response.status, errorCode: "redirect_blocked", durationMs };
    }
    return {
      ok: accepted && !refusal,
      httpStatus: response.status,
      errorCode: accepted ? refusal : `http_${response.status}`,
      durationMs,
    };
  } catch (error) {
    const durationMs = Math.max(0, Math.round(performance.now() - started));
    if (
      error instanceof DOMException &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    ) {
      return {
        ok: false,
        httpStatus: null,
        errorCode: error.name === "TimeoutError" ? "timeout" : "cancelled",
        durationMs,
      };
    }
    return { ok: false, httpStatus: null, errorCode: "network_failed", durationMs };
  }
}

export async function deliverRoutineWebhook(params: {
  local: LocalService;
  redactor: BrainRedactor;
  routine: Routine;
  run: RoutineRun;
  extraEndpoints: readonly { host: string; port: number }[];
  signal: AbortSignal;
}): Promise<WebhookDeliveryResult | null> {
  const delivery = params.routine.webhookDelivery;
  if (!delivery || !shouldSendWebhook(delivery, params.run)) return null;

  const attention =
    params.run.status !== "done" ||
    !!params.run.attentionReason ||
    (params.run.blockedSteps?.length ?? 0) > 0;
  const payload = buildPayload(delivery.format, {
    event: "routine.run.completed",
    routineId: params.routine.id,
    routineName: params.redactor.redact(params.routine.name).slice(0, 80),
    runId: params.run.id,
    status: params.run.status,
    attention,
    attentionReason: params.run.attentionReason
      ? params.redactor.redact(params.run.attentionReason).slice(0, 200)
      : null,
    errorCode: params.run.errorCode,
    summary: params.run.summary
      ? params.redactor.redact(params.run.summary).slice(0, MAX_SUMMARY_CHARS)
      : "",
    finishedAt: params.run.finishedAt ?? new Date().toISOString(),
  });

  const endpoints = [...params.local.pibotServiceEndpoints(), ...params.extraEndpoints];
  const result = await postWebhook({
    delivery,
    payload,
    event: "routine.run.completed",
    deliveryId: params.run.id,
    pibotEndpoints: endpoints,
    signal: params.signal,
  });

  appendDeliveryAudit(params.local, params.redactor, {
    botId: params.routine.botId,
    runId: params.run.runId,
    routineId: params.routine.id,
    routineRunId: params.run.id,
    summary: result.ok ? "Routine webhook delivered" : "Routine webhook delivery failed",
    actor: "automatic",
    delivery,
    result,
  });
  return result;
}

function appendDeliveryAudit(
  local: LocalService,
  redactor: BrainRedactor,
  entry: {
    botId: string;
    runId: string | null;
    routineId?: string;
    routineRunId?: string;
    summary: string;
    actor: "automatic" | "user";
    delivery: RoutineWebhookDelivery;
    result: WebhookDeliveryResult;
  },
) {
  let domain = "";
  try {
    domain = bareHost(new URL(entry.delivery.url)).slice(0, 253);
  } catch {
    // An unparsable URL was already rejected before sending; the entry simply omits the domain.
  }
  const { result } = entry;
  new AuditRepo(local.deps.db, redactor).append({
    botId: entry.botId,
    runId: entry.runId,
    kind: "routine.webhook.sent",
    summary: entry.summary,
    detail: {
      ...(entry.routineId ? { routineId: entry.routineId } : {}),
      ...(entry.routineRunId ? { routineRunId: entry.routineRunId } : {}),
      source: "routine",
      actor: entry.actor,
      category: "send_out",
      ...(domain ? { domain } : {}),
      webhookFormat: entry.delivery.format,
      ...(result.httpStatus !== null ? { httpStatus: result.httpStatus } : {}),
      ...(result.errorCode ? { reasonCode: result.errorCode } : {}),
      durationMs: result.durationMs,
    },
  });
}

export async function testRoutineWebhookDelivery(params: {
  local: LocalService;
  redactor: BrainRedactor;
  delivery: RoutineWebhookDelivery;
  botId: string;
  routineName?: string;
  extraEndpoints: readonly { host: string; port: number }[];
  signal: AbortSignal;
}): Promise<WebhookDeliveryResult> {
  const payload = buildPayload(params.delivery.format, {
    event: "routine.webhook.test",
    routineId: null,
    routineName: params.redactor
      .redact(params.routineName?.trim() || "Pi Bot Routine")
      .slice(0, 80),
    runId: null,
    status: "test",
    attention: false,
    attentionReason: null,
    errorCode: null,
    summary: "Pi Bot routine webhook test message / Pi Bot 例行任务 Webhook 测试消息",
    finishedAt: new Date().toISOString(),
  });
  const endpoints = [...params.local.pibotServiceEndpoints(), ...params.extraEndpoints];
  const result = await postWebhook({
    delivery: params.delivery,
    payload,
    event: "routine.webhook.test",
    deliveryId: `test-${Date.now()}`,
    pibotEndpoints: endpoints,
    signal: params.signal,
  });
  // A test send still leaves this computer, so it is audited like a real delivery.
  appendDeliveryAudit(params.local, params.redactor, {
    botId: params.botId,
    runId: null,
    summary: result.ok ? "Routine webhook test delivered" : "Routine webhook test failed",
    actor: "user",
    delivery: params.delivery,
    result,
  });
  return result;
}
