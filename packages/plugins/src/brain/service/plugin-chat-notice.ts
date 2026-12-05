// Generic host-side handlers for trusted built-in stdio plugins:
// 1. `pibot/chat-notice`: post and update standalone local-only chat messages (optionally with
//    a bounded image attachment, e.g. a QR sign-in card) that appear on desktop and mobile and
//    are never forwarded to messaging apps.
// 2. `pibot/audit`: write strictly bounded, output-free runtime lifecycle and operation audit rows.
import type { DatabaseSync } from "node:sqlite";
import { AttachmentService } from "@pibot/brain/kit";
import {
  type ConnectorCallContext,
  connectorAuditEvents,
  IdSchema,
  type Message,
} from "@pibot/plugins-contract/full";
import { AttachmentsRepo, type AuditRepo, MessagesRepo, transaction } from "@pibot/storage";
import { z } from "zod";

const MAX_NOTICE_TEXT = 4_000;
const MAX_NOTICE_IMAGE_BYTES = 1024 * 1024;
const MAX_OWNED_NOTICES = 32;

const localizedTextSchema = z.union([
  z.string().trim().min(1).max(MAX_NOTICE_TEXT),
  z.strictObject({
    zh: z.string().trim().min(1).max(MAX_NOTICE_TEXT),
    en: z.string().trim().min(1).max(MAX_NOTICE_TEXT),
  }),
]);

const noticeImageSchema = z.strictObject({
  data: z
    .string()
    .min(1)
    .max(Math.ceil((MAX_NOTICE_IMAGE_BYTES * 4) / 3) + 64),
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  name: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,120}$/)
    .refine((value) => !value.startsWith(".") && !value.includes("..")),
});

const chatNoticeRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("create"),
    text: localizedTextSchema,
    image: noticeImageSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("update"),
    noticeId: IdSchema,
    text: localizedTextSchema,
    clearAttachments: z.boolean().optional(),
  }),
]);

const pluginAuditRequestSchema = z.strictObject({
  kind: z.enum(["changed", "called"]),
  event: z.enum([
    "runtime_installed",
    "runtime_install_failed",
    "runtime_tampered",
    "runtime_disconnected",
    "runtime_operation",
  ]),
  operation: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,47}$/)
    .optional(),
  resultCode: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/)
    .optional(),
  durationMs: z.number().int().min(0).max(660_000).optional(),
});

const LIFECYCLE_AUDIT_EVENT = {
  runtime_installed: connectorAuditEvents.runtimeInstalled,
  runtime_install_failed: connectorAuditEvents.runtimeInstallFailed,
  runtime_tampered: connectorAuditEvents.runtimeTampered,
  runtime_disconnected: connectorAuditEvents.runtimeDisconnected,
} as const;

function pickText(text: z.output<typeof localizedTextSchema>, language: "zh" | "en"): string {
  return typeof text === "string" ? text : text[language];
}

export interface PluginChatNoticeHost {
  db: DatabaseSync;
  dataDir: string;
  attachments?: ConstructorParameters<typeof AttachmentService>[2];
  language(): "zh" | "en";
  emitChatMessage(payload: {
    botId: string;
    conversationId: string;
    runId: string;
    messageId: string;
    message: Message;
  }): void;
}

/**
 * Per-connection notice handler. A built-in plugin can create local-only chat notices during an
 * active interactive tool call, and can only update notices created by its own connection.
 */
export function createPluginChatNoticeHandler(host: PluginChatNoticeHost) {
  const owned = new Map<string, { botId: string; conversationId: string; runId: string }>();
  const messages = new MessagesRepo(host.db, host.dataDir);
  const attachmentsRepo = new AttachmentsRepo(host.db);
  const attachmentService = new AttachmentService(host.db, host.dataDir, host.attachments);

  return async (
    rawParams: unknown,
    callContext: ConnectorCallContext | undefined,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> => {
    const params = chatNoticeRequestSchema.parse(rawParams);
    const content = pickText(params.text, host.language());

    if (params.action === "create") {
      if (!callContext?.interactive) throw new Error("chat_notice_unavailable");
      let prepared: Awaited<ReturnType<AttachmentService["prepareOutput"]>> | undefined;
      if (params.image) {
        const bytes = Buffer.from(params.image.data, "base64");
        if (!bytes.length || bytes.length > MAX_NOTICE_IMAGE_BYTES)
          throw new Error("chat_notice_image_invalid");
        prepared = await attachmentService.prepareOutput(
          callContext.botId,
          [{ name: params.image.name, bytes }],
          signal,
        );
      }
      let message: Message;
      try {
        message = transaction(host.db, () => {
          const created = messages.create({
            conversationId: callContext.conversationId,
            botId: callContext.botId,
            role: "assistant",
            content,
            status: "done",
            runId: callContext.runId,
            // Marks this message as local-only so messaging-app adapters never forward it.
            usage: { localOnly: true },
          });
          if (prepared) attachmentService.persist(created.id, prepared, callContext.botId);
          return messages.get(created.id) ?? created;
        });
      } catch (error) {
        await prepared?.discard();
        throw error;
      }
      if (owned.size >= MAX_OWNED_NOTICES) {
        const oldest = owned.keys().next().value;
        if (oldest) owned.delete(oldest);
      }
      owned.set(message.id, {
        botId: callContext.botId,
        conversationId: callContext.conversationId,
        runId: callContext.runId,
      });
      host.emitChatMessage({
        botId: callContext.botId,
        conversationId: callContext.conversationId,
        runId: callContext.runId,
        messageId: message.id,
        message,
      });
      return { noticeId: message.id };
    }

    const owner = owned.get(params.noticeId);
    if (!owner) throw new Error("chat_notice_not_found");
    const updated = transaction(host.db, () => {
      if (params.clearAttachments) attachmentsRepo.removeForMessage(params.noticeId, host.dataDir);
      messages.update(params.noticeId, { content });
      return messages.get(params.noticeId);
    });
    if (!updated) throw new Error("chat_notice_not_found");
    host.emitChatMessage({
      botId: owner.botId,
      conversationId: owner.conversationId,
      runId: owner.runId,
      messageId: updated.id,
      message: updated,
    });
    return {};
  };
}

/**
 * Per-connector structured audit handler for trusted built-in plugins. Accepts only fixed event
 * identifiers, operation codes, result codes and durations — never output, URLs, paths or secrets.
 */
export function createPluginAuditHandler(deps: {
  audit: AuditRepo;
  connectorId: string;
  actorBotId: string;
}) {
  return (
    rawParams: unknown,
    callContext: ConnectorCallContext | undefined,
  ): Record<string, never> => {
    const params = pluginAuditRequestSchema.parse(rawParams);
    const botId = callContext?.botId ?? deps.actorBotId;
    const runId = callContext?.runId;
    if (params.event === "runtime_operation") {
      deps.audit.append({
        botId,
        ...(runId ? { runId } : {}),
        kind: "connector.called",
        summary: "Plugin runtime operation / 插件程序操作",
        detail: {
          connectorId: deps.connectorId,
          ...(params.operation ? { toolName: params.operation } : {}),
          ...(params.resultCode ? { reasonCode: params.resultCode } : {}),
          ...(params.durationMs !== undefined ? { durationMs: params.durationMs } : {}),
        },
      });
      return {};
    }
    deps.audit.append({
      botId,
      ...(runId ? { runId } : {}),
      kind: "connector.changed",
      summary: LIFECYCLE_AUDIT_EVENT[params.event],
      detail: {
        connectorId: deps.connectorId,
        ...(params.operation ? { toolName: params.operation } : {}),
        ...(params.resultCode ? { reasonCode: params.resultCode } : {}),
        ...(params.durationMs !== undefined ? { durationMs: params.durationMs } : {}),
      },
    });
    return {};
  };
}
