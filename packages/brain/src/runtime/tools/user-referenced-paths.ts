import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, parse, resolve } from "node:path";
import { samePathSpelling } from "@pibot/execution";
import { expandHome } from "@pibot/policy";
import { chatReplyTo, messageVisibleText } from "@pibot/protocol-base";
import { MessagesRepo, RunsRepo, resolveAttachmentPath } from "@pibot/storage";
import { abortable } from "../../core/abort.ts";
import type { ToolRunContext } from "../../core/local-types.ts";
import type { LocalService } from "../../local-service.ts";

const MAX_REFERENCED_PATHS = 32;
const TRAILING_PUNCTUATION = /[.,;:!?。，；：！？）】》」”"']+$/u;

// Matches quoted or bare absolute POSIX / tilde paths and Windows drive paths in user prose.
const QUOTED_PATH = /["'「“]((?:~\/|\/|[A-Za-z]:[\\/])[^"'」”\r\n]{1,4096})["'」”]/g;
const BARE_POSIX_PATH = /(?:^|[\s([（【「“])((?:~\/|\/)[^\s"'`<>|*?\])）】」”]{1,4096})/g;
const BARE_WIN_PATH = /(?:^|[\s([（【「“])([A-Za-z]:[\\/][^\s"'`<>|*?\])）】」”]{1,4096})/g;

function extractRawPaths(text: string): string[] {
  if (!text || text.length > 50_000) return [];
  const found: string[] = [];
  const add = (candidate: string | undefined) => {
    if (!candidate || found.length >= MAX_REFERENCED_PATHS * 2) return;
    const cleaned = candidate.trim().replace(TRAILING_PUNCTUATION, "");
    if (cleaned.length >= 2) found.push(cleaned);
  };
  for (const match of text.matchAll(QUOTED_PATH)) add(match[1]);
  for (const match of text.matchAll(BARE_POSIX_PATH)) add(match[1]);
  for (const match of text.matchAll(BARE_WIN_PATH)) add(match[1]);
  return found;
}

function isTooBroad(canonical: string, userHome: string): boolean {
  const parsed = parse(canonical);
  if (parsed.root && samePathSpelling(canonical, parsed.root)) return true;
  if (userHome && samePathSpelling(canonical, userHome)) return true;
  if (userHome && samePathSpelling(canonical, dirname(userHome))) return true;
  return false;
}

/**
 * Extracts canonical paths ONLY from the current run's own user message (explicit absolute paths)
 * and that message's user-originated attachments. Tool outputs, assistant text, web pages, emails,
 * forwarded messages, and unattended runs never contribute to this list.
 */
export async function extractUserReferencedPaths(
  local: LocalService,
  context: ToolRunContext,
  signal: AbortSignal,
): Promise<readonly string[]> {
  if (context.userReferencedPaths !== undefined) return context.userReferencedPaths;
  const empty: readonly string[] = [];
  if (
    context.routineRunId ||
    context.routineSource ||
    context.routineWorkplace ||
    context.executionTaskId ||
    context.taskId ||
    context.externalRequest
  ) {
    context.userReferencedPaths = empty;
    return empty;
  }
  const run = new RunsRepo(local.deps.db).get(context.runId);
  if (run?.kind !== "chat" || run.automatic || run.taskId) {
    context.userReferencedPaths = empty;
    return empty;
  }
  const messages = new MessagesRepo(local.deps.db);
  const reply = messages.get(context.messageId);
  const segmented =
    reply?.usage && typeof reply.usage === "object" && Object.hasOwn(reply.usage, "chatReplyTo");
  const sourceId = segmented && reply ? chatReplyTo(reply) : run.userMessageId;
  const source = sourceId ? messages.get(sourceId) : undefined;
  if (
    source?.role !== "user" ||
    source.conversationId !== run.conversationId ||
    source.imported === true
  ) {
    context.userReferencedPaths = empty;
    return empty;
  }
  if (source.usage && typeof source.usage === "object" && !Array.isArray(source.usage)) {
    const usage = source.usage as Record<string, unknown>;
    if (usage.forward || usage.dispatch || usage.systemEvent) {
      context.userReferencedPaths = empty;
      return empty;
    }
  }
  const userHomeCanonical = await abortable(
    realpath(local.deps.userHome).catch(() => local.deps.userHome),
    signal,
  );
  const candidates: string[] = [];
  const rows = local.deps.db
    .prepare("SELECT path FROM attachments WHERE message_id = ? LIMIT 32")
    .all(source.id) as { path?: unknown }[];
  for (const row of rows) {
    if (typeof row.path === "string" && row.path) {
      candidates.push(resolveAttachmentPath(local.deps.dataDir, row.path));
    }
  }
  for (const raw of extractRawPaths(messageVisibleText(source))) {
    const expanded = raw.startsWith("~") ? expandHome(raw, local.deps.userHome) : raw;
    if (isAbsolute(expanded)) candidates.push(resolve(expanded));
  }
  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (resolved.length >= MAX_REFERENCED_PATHS) break;
    signal.throwIfAborted();
    const real = await abortable(
      realpath(candidate).catch(() => undefined),
      AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
    );
    if (!real || isTooBroad(real, userHomeCanonical)) continue;
    const key = local.deps.platform === "win32" ? real.toLowerCase() : real;
    if (seen.has(key)) continue;
    seen.add(key);
    resolved.push(real);
  }
  context.userReferencedPaths = resolved;
  return resolved;
}

/**
 * Captures a restorable backup snapshot before allowing a write/edit to a user-referenced file.
 * Returns true only when the file does not exist yet or its pre-edit bytes were safely stored.
 */
export async function backupUserReferencedFile(
  local: LocalService,
  context: ToolRunContext,
  targetPath: string,
): Promise<boolean> {
  try {
    const before = await local.changes.turn.beforeWrite(context, targetPath);
    return !before.existed || before.beforeRef !== null;
  } catch {
    return false;
  }
}
