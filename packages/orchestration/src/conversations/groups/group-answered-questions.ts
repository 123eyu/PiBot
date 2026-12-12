import type { DatabaseSync } from "node:sqlite";
import { UserQuestionPauseSchema } from "@pibot/protocol-base";
import { ConversationsRepo, MessagesRepo } from "@pibot/storage";

export interface TaskAnswer {
  question?: string;
  answer: string;
  answeredAt?: string;
}

const MAX_THREADS = 8;
const MAX_PAGES_PER_THREAD = 2;
const PAGE_LIMIT = 100;
const MAX_ANSWERS = 12;
const MAX_CHARS = 2_400;

function clip(text: string, max: number) {
  const clean = text.trim();
  return clean.length > max ? `${Array.from(clean).slice(0, max).join("")}…` : clean;
}

/**
 * Collects user answers already given in the specific task thread(s) of the same group, so a
 * fresh repair, retry or send-back thread receives earlier decisions instead of asking again.
 */
export function collectTaskAnswers(
  db: DatabaseSync,
  groupId: string,
  threadIds: readonly string[],
  redact: (text: string) => string,
): TaskAnswer[] {
  const conversations = new ConversationsRepo(db);
  const messages = new MessagesRepo(db);
  const uniqueThreads = [...new Set(threadIds.filter(Boolean))].slice(0, MAX_THREADS);
  const results: TaskAnswer[] = [];
  const seen = new Set<string>();
  let usedChars = 0;

  for (const threadId of uniqueThreads) {
    const conversation = conversations.get(threadId);
    if (!conversation || conversation.groupId !== groupId || conversation.kind !== "thread")
      continue;
    const chronological = [];
    let before: string | undefined;
    for (let pageIndex = 0; pageIndex < MAX_PAGES_PER_THREAD; pageIndex++) {
      const page = messages.list(threadId, { before, limit: PAGE_LIMIT });
      chronological.unshift(...page);
      if (page.length < PAGE_LIMIT) break;
      before = page[0]?.id;
    }

    const answeredQuestionIds = new Set<string>();
    const push = (entry: TaskAnswer) => {
      if (results.length >= MAX_ANSWERS) return;
      const key = `${entry.question ?? ""}\u0000${entry.answer}`;
      if (seen.has(key)) return;
      const size = (entry.question?.length ?? 0) + entry.answer.length + 32;
      if (usedChars + size > MAX_CHARS) return;
      seen.add(key);
      usedChars += size;
      results.push(entry);
    };

    for (const message of chronological) {
      if (message.role !== "assistant" || message.status !== "done") continue;
      const usage = message.usage;
      if (!usage || typeof usage !== "object" || Array.isArray(usage)) continue;
      const parsed = UserQuestionPauseSchema.safeParse(usage.executionPause);
      if (!parsed.success || !parsed.data.answer?.text.trim()) continue;
      answeredQuestionIds.add(message.id);
      if (parsed.data.sourceMessageId) answeredQuestionIds.add(parsed.data.sourceMessageId);
      push({
        question: clip(redact(parsed.data.question.prompt), 300),
        answer: clip(redact(parsed.data.answer.text), 300),
        answeredAt: parsed.data.answer.answeredAt,
      });
    }

    for (const message of chronological) {
      if (message.role !== "user" || message.status !== "done") continue;
      const usage = message.usage;
      const questionId =
        usage &&
        typeof usage === "object" &&
        !Array.isArray(usage) &&
        typeof usage.questionMessageId === "string"
          ? usage.questionMessageId
          : undefined;
      if (questionId && answeredQuestionIds.has(questionId)) continue;
      const content = clip(redact(message.content), 400);
      if (!content) continue;
      push({ answer: content, answeredAt: message.createdAt });
    }
  }

  return results;
}

export function formatAnsweredQuestionsNote(answers: readonly TaskAnswer[]): string {
  if (!answers.length) return "";
  return [
    "用户在此前同一任务中已回答以下问题，请直接使用这些既有决定，不要再次向用户重复提问（除非出现真正新的阻塞性决定）。 / The user already answered these questions earlier in the same task. Use these decisions directly and do not ask the user the same questions again unless a genuinely new blocking decision arises.",
    JSON.stringify(answers),
  ].join("\n");
}
