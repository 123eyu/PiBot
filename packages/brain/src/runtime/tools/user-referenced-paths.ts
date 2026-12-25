import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, parse, resolve } from "node:path";
import { samePathSpelling } from "@pibot/execution";
import { expandHome } from "@pibot/policy";
import { chatReplyTo, messageVisibleText } from "@pibot/protocol-base";
import { MessagesRepo, RunsRepo, resolveAttachmentPath } from "@pibot/storage";
import { abortable } from "../../core/abort.ts";
import type { ToolRunContext } from "../../core/local-types.ts";
import type { LocalService } from "../../local-service.ts";
import { MAX_TYPED_PATHS, typedPaths } from "./typed-paths.ts";

function isTooBroad(canonical: string, userHome: string): boolean {
  const parsed = parse(canonical);
  if (parsed.root && samePathSpelling(canonical, parsed.root)) return true;
  if (userHome && samePathSpelling(canonical, userHome)) return true;
  if (userHome && samePathSpelling(canonical, dirname(userHome))) return true;
  return false;
}

/** The message this part of the reply answers: the run's own, or one sent while it was working. */
function requestMessage(
  local: LocalService,
  context: ToolRunContext,
  userMessageId: string | null | undefined,
) {
  const messages = new MessagesRepo(local.deps.db);
  const reply = messages.get(context.messageId);
  const segmented =
    reply?.usage && typeof reply.usage === "object" && Object.hasOwn(reply.usage, "chatReplyTo");
  const sourceId = segmented && reply ? chatReplyTo(reply) : userMessageId;
  return sourceId ? messages.get(sourceId) : undefined;
}

/** Whether the person typed this turn's request in Pi Bot, here or on the paired phone. */
export function typedByPerson(local: LocalService, context: ToolRunContext) {
  const run = new RunsRepo(local.deps.db).get(context.runId);
  const usage = requestMessage(local, context, run?.userMessageId)?.usage;
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return false;
  const { inputOrigin, botContact, channel } = usage as Record<string, unknown>;
  return (inputOrigin === "user" || inputOrigin === "phone") && !botContact && !channel;
}

/**
 * The paths a command may open without asking because the person named them: the list below, and
 * only from words the person typed in Pi Bot (this computer or the paired phone). A message from
 * another Bot is stored as a user message too, and a messaging app's turn can carry what others
 * in the group wrote; a path named there is not the person's.
 */
export async function commandReferencedPaths(
  local: LocalService,
  context: ToolRunContext,
  signal: AbortSignal,
): Promise<readonly string[]> {
  if (!typedByPerson(local, context)) return [];
  // Not the run's cached list: another Bot's message may have started this run and filled it, and
  // the file tools also take a name that may have been cut at a space.
  return extractUserReferencedPaths(
    local,
    { ...context, userReferencedPaths: undefined },
    signal,
    true,
  );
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
  wholeNamesOnly = false,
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
  const source = requestMessage(local, context, run.userMessageId);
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
  const typed = await typedPaths(messageVisibleText(source), {
    absolute(value) {
      const expanded = value.startsWith("~") ? expandHome(value, local.deps.userHome) : value;
      return isAbsolute(expanded) ? resolve(expanded) : undefined;
    },
    home: local.deps.userHome,
    signal,
    wholeNamesOnly,
  });
  candidates.push(...typed);
  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (resolved.length >= MAX_TYPED_PATHS) break;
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
