// The person's "allow in this conversation" for operating a phone (in memory only).
import type { PolicyResult } from "@pibot/policy";
import type { ConversationPhones } from "@pibot/protocol-base";
import { ConversationsRepo } from "@pibot/storage";
import type { LocalDependencies, ToolRunContext } from "./local-types.ts";

interface PhoneConsent {
  conversationId: string;
  botId: string;
  phoneId: string;
  phoneName: string;
}
const MAX = 512;

/**
 * Bound to one conversation, one Bot and one phone: another of any of them asks again. It covers
 * only what policy would ask about at normal risk; sending, paying, deleting and the like are
 * danger and never reach it. Nothing is written down, so a restart asks again as well.
 */
export class PhoneConsents {
  private readonly consents = new Map<string, PhoneConsent>();
  private readonly conversations: ConversationsRepo;
  constructor(private readonly deps: Pick<LocalDependencies, "db" | "peer">) {
    this.conversations = new ConversationsRepo(deps.db);
  }

  /** What an answer on this call's card would cover; undefined where it cannot be offered. */
  scope(context: ToolRunContext, result: PolicyResult): PhoneConsent | undefined {
    if (
      result.category !== "phone_control" ||
      !result.phone ||
      !context.conversationId ||
      context.delegatedHumanApproval ||
      context.routineRunId ||
      context.routineSource ||
      context.executionTaskId
    )
      return undefined;
    return {
      conversationId: consentConversation(this.conversations, context.conversationId),
      botId: context.botId,
      phoneId: result.phone.id,
      phoneName: result.phone.name,
    };
  }

  allows(context: ToolRunContext, result: PolicyResult): boolean {
    if (!this.consents.size) return false;
    const scope = this.scope(context, result);
    return !!scope && this.consents.has(key(scope));
  }

  grant(scope: PhoneConsent) {
    // Bounded memory; eviction narrows authority and merely asks again.
    const oldest = this.consents.entries().next().value;
    const evicted = this.consents.size >= MAX && !this.consents.has(key(scope)) && oldest;
    if (evicted) this.consents.delete(evicted[0]);
    this.consents.set(key(scope), scope);
    for (const id of new Set([
      scope.conversationId,
      ...(evicted ? [evicted[1].conversationId] : []),
    ]))
      this.changed(id);
  }

  list(conversationId: string): ConversationPhones {
    return {
      conversationId,
      phones: [...this.consents.values()]
        .filter((consent) => consent.conversationId === conversationId)
        .slice(0, 100)
        .map(({ botId, phoneId, phoneName }) => ({ botId, phoneId, phoneName })),
    };
  }

  /** Returns what was taken back, for the audit log. */
  revoke(matches: (consent: PhoneConsent) => boolean): PhoneConsent[] {
    const revoked = [...this.consents.values()].filter(matches);
    for (const consent of revoked) this.consents.delete(key(consent));
    for (const id of new Set(revoked.map((consent) => consent.conversationId))) this.changed(id);
    return revoked;
  }

  clear() {
    this.consents.clear();
  }

  private changed(conversationId: string) {
    this.deps.peer.emit("conversations.phones.changed", this.list(conversationId));
  }
}

/** A group task thread shows its group conversation's controls. */
export function consentConversation(
  conversations: Pick<ConversationsRepo, "get">,
  conversationId: string,
): string {
  const conversation = conversations.get(conversationId);
  return conversation?.kind === "thread" && conversation.threadOf
    ? conversation.threadOf
    : conversationId;
}

const key = ({ conversationId, botId, phoneId }: PhoneConsent) =>
  JSON.stringify([conversationId, botId, phoneId]);
