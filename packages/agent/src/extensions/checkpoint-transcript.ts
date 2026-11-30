import type { SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { AgentError } from "../core/errors.ts";
import { shortenToolText } from "./tool-result-trim.ts";

type Message = SessionBeforeCompactEvent["preparation"]["messagesToSummarize"][number];
function contentText(content: string | { type: string; text?: string }[]) {
  return typeof content === "string"
    ? content
    : content.map((p) => (p.type === "text" ? (p.text ?? "") : "[image omitted]")).join("\n");
}
function redactArguments(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((item) => redactArguments(item, redact));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [redact(key), redactArguments(item, redact)]),
    );
  return value;
}

// Only a request copy is changed. Signed history and authorized tool arguments stay untouched.
export function summaryTranscript(
  messages: Message[],
  redact: (text: string) => string,
  shorten = false,
  occurrences = new Map<string, number>(),
) {
  const lines: string[] = [];
  const calls = new Map<string, { name: string; label: string; settled: boolean }>();
  const bounded = (text: string) => (shorten ? shortenToolText(redact(text)) : redact(text));
  for (const message of messages) {
    if (message.role === "user") lines.push(`[user] ${redact(contentText(message.content))}`);
    else if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type === "text") lines.push(`[assistant] ${redact(part.text)}`);
        if (part.type !== "toolCall") continue;
        // Some providers reuse IDs for identical calls in different turns. A settled pair is
        // unambiguous, but an overlapping call with the same ID still cannot be matched safely.
        if (calls.get(part.id)?.settled === false) throw new AgentError("compaction_failed");
        const occurrence = (occurrences.get(part.id) ?? 0) + 1;
        occurrences.set(part.id, occurrence);
        const label = occurrence === 1 ? part.id : `${part.id}#${occurrence}`;
        calls.set(part.id, { name: part.name, label, settled: false });
        if (!part.name.startsWith("memory_")) {
          const parameters = redactArguments(part.arguments, redact);
          lines.push(`[call ${label} ${part.name}] ${bounded(JSON.stringify(parameters))}`);
        }
      }
    } else if (message.role === "toolResult") {
      const call = calls.get(message.toolCallId);
      if (!call || call.settled) throw new AgentError("compaction_failed");
      call.settled = true;
      if (!call.name.startsWith("memory_"))
        lines.push(
          `[result ${call.label} ${call.name}] ${message.isError ? "[error] " : ""}${bounded(contentText(message.content))}`,
        );
    } else if (message.role === "compactionSummary")
      lines.push(`[checkpoint] ${bounded(message.summary)}`);
  }
  for (const { name, label, settled } of calls.values())
    if (!settled && !name.startsWith("memory_"))
      lines.push(`[result ${label} ${name}] [未记录结果 / result not recorded; outcome unknown]`);
  return redact(lines.join("\n\n"));
}

/** End offsets let a partial checkpoint retain every unprocessed source message. */
export function transcriptGroups(messages: Message[], redact: (text: string) => string) {
  const groups: { text: string; end: number }[] = [];
  const pending = new Set<string>();
  let start = 0;
  summaryTranscript(messages, redact, true);
  const occurrences = new Map<string, number>();
  const flush = (end: number) => {
    const text = summaryTranscript(messages.slice(start, end), redact, true, occurrences);
    groups.push({ text, end });
    start = end;
  };
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    // A new user/assistant entry ends an interrupted group with missing-result placeholders.
    if (i > start && (!pending.size || message?.role === "user" || message?.role === "assistant")) {
      flush(i);
      pending.clear();
    }
    if (message?.role === "assistant")
      for (const part of message.content) if (part.type === "toolCall") pending.add(part.id);
    if (message?.role === "toolResult") pending.delete(message.toolCallId);
  }
  if (start < messages.length) flush(messages.length);
  return groups;
}
export function transcriptUnits(messages: Message[], redact: (text: string) => string) {
  return transcriptGroups(messages, redact).map((group) => group.text);
}
