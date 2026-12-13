import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { expandHome, type PolicyResult } from "@pibot/policy";
import { AttachmentsRepo, isStoredAttachmentPath } from "@pibot/storage";
import type { ToolRunContext } from "../../../core/local-types.ts";
import type { LocalService } from "../../../local-service.ts";
import { uploadFileName } from "./upload-staging.ts";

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

/**
 * The name a page receives for each upload path, in order: for a chat attachment the person's own
 * file name as it can be held on this computer (upload-staging.ts hands the page a file of that
 * name), otherwise null (the file goes under its own name). Undefined when no path is one.
 */
export function attachmentUploadNames(
  paths: readonly string[],
  attached: ReadonlyMap<string, ChatAttachmentUpload> | undefined,
  platform: "darwin" | "linux" | "win32",
): (string | null)[] | undefined {
  if (!attached?.size) return undefined;
  const names = paths.map((path) => {
    const name = attached.get(path)?.name;
    return name === undefined ? null : (uploadFileName(name, platform) ?? null);
  });
  return names.some((name) => name !== null) ? names : undefined;
}

/** The file names the page receives for an upload's paths. */
export function uploadFileNames(paths: readonly string[], names?: readonly (string | null)[]) {
  return paths.map((path, index) => names?.[index] ?? path.split(/[\\/]/).pop() ?? path);
}

/** The file names an upload card lists. */
export function uploadLabel(paths: readonly string[], names?: readonly (string | null)[]) {
  return uploadFileNames(paths, names).join(", ").slice(0, 256);
}

/** Policy wrote the upload card's file list from the paths; it names what the page receives. */
export function withUploadNames(
  facts: PolicyResult["facts"],
  paths: readonly string[],
  names: readonly (string | null)[],
): PolicyResult["facts"] {
  const value = `upload: ${uploadLabel(paths, names)}`;
  return facts.map((fact) =>
    fact.kind === "warning" && fact.value.startsWith("upload: ") ? { ...fact, value } : fact,
  );
}
