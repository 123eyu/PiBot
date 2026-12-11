import type { EventPayloads, Message } from "@pibot/protocol";

/** True when a delta starts past what we already have, so a history catch-up is needed first. */
export function hasReplyDeltaGap(
  message: Message | undefined,
  delta: EventPayloads["chat.delta"],
): boolean {
  return delta.offset !== undefined && delta.offset > (message?.content.length ?? 0);
}

/**
 * Both chat controllers consume the same native reply boundary, including buffered deltas.
 * When the host includes a character `offset`, overlapping replays are deduplicated and gaps are
 * never stitched onto a truncated prefix.
 */
export function appendReplyDelta(message: Message, delta: EventPayloads["chat.delta"]): Message {
  let addition = delta.text;
  let boundary = message.content.length;
  if (delta.offset !== undefined) {
    if (delta.offset > message.content.length) return message;
    if (delta.offset < message.content.length) {
      const overlap = message.content.length - delta.offset;
      if (overlap >= delta.text.length) return message;
      addition = delta.text.slice(overlap);
    }
    boundary = delta.offset;
  }
  const usage = message.usage;
  return {
    ...message,
    content: message.content + addition,
    ...(delta.newReply
      ? {
          usage: {
            ...(usage && typeof usage === "object" && !Array.isArray(usage) ? usage : {}),
            progressTextStart: boundary,
          },
        }
      : {}),
  };
}

/** A lagging history read must keep the boundary paired with the live text it retains. */
export function preserveLiveReply(snapshot: Message, live: Message): Message {
  const current = live.usage;
  const usage = snapshot.usage;
  return {
    ...snapshot,
    content: live.content,
    ...(current &&
    typeof current === "object" &&
    !Array.isArray(current) &&
    typeof current.progressTextStart === "number"
      ? {
          usage: {
            ...(usage && typeof usage === "object" && !Array.isArray(usage) ? usage : {}),
            progressTextStart: current.progressTextStart,
          },
        }
      : {}),
  };
}
