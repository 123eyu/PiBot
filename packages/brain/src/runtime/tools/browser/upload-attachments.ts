import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { expandHome } from "@pibot/policy";
import { AttachmentsRepo, isStoredAttachmentPath } from "@pibot/storage";
import type { ToolRunContext } from "../../../core/local-types.ts";
import type { LocalService } from "../../../local-service.ts";

/** A file the person attached in this conversation, which an upload may hand to a page. */
export interface ChatAttachmentUpload {
  /** The attachments folder that holds it (judged by policy as the Bot's own attachments). */
  folder: string;
  /** The person's own file name, shown on the card instead of the stored name. */
  name: string;
}

/**
 * Which upload paths are files the person attached to their own messages in this conversation.
 * Those are exactly what the person handed over in this chat, so an upload of one is asked on the
 * usual upload card; every other file outside the working folders is still refused. The Bot
 * browser runs on this computer, so the files are looked up here even in a remote workplace.
 */
export async function chatAttachmentUploads(
  local: LocalService,
  context: ToolRunContext,
  paths: readonly string[],
  cwd: string,
  home: string,
): Promise<Map<string, ChatAttachmentUpload>> {
  const found = new Map<string, ChatAttachmentUpload>();
  if (!context.conversationId) return found;
  const dataDir = await realpath(local.deps.dataDir).catch(() => undefined);
  if (!dataDir) return found;
  const repo = new AttachmentsRepo(local.deps.db);
  for (const path of paths) {
    const absolute = isAbsolute(path) ? path : resolve(cwd, expandHome(path, home));
    // A missing file or an unreadable link is simply not an attachment; policy reports it.
    const real = await realpath(absolute).catch(() => undefined);
    if (!real) continue;
    const stored = relative(dataDir, real).split(sep).join("/");
    if (!isStoredAttachmentPath(stored)) continue;
    const name = repo.userAttachmentName(context.conversationId, [stored, real]);
    if (name) found.set(path, { folder: dirname(real), name });
  }
  return found;
}
