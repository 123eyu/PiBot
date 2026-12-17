// The person's "allow in this conversation" for commands outside the sandbox (in memory only).
import type { ConversationCommand, PolicyResult } from "@pibot/policy";
import type { ConversationCommands } from "@pibot/protocol-base";
import { ConversationsRepo } from "@pibot/storage";
import type { LocalDependencies, ToolRunContext } from "./local-types.ts";
import { consentConversation } from "./phone-consent.ts";

interface CommandConsent {
  conversationId: string;
  botId: string;
  command: ConversationCommand;
}
const MAX = 512;

/**
 * Bound to one conversation, one Bot, one folder and the same programs. Policy decides what may be
 * offered and applies the keys, so deleting, publishing and anything read from the web still ask.
 */
export class CommandConsents {
  private readonly consents = new Map<string, CommandConsent>();
  private readonly conversations: ConversationsRepo;
  constructor(private readonly deps: Pick<LocalDependencies, "db" | "peer">) {
    this.conversations = new ConversationsRepo(deps.db);
  }

  /** What an answer on this call's card would cover; undefined where it cannot be offered. */
  scope(context: ToolRunContext, result: PolicyResult): CommandConsent | undefined {
    const conversationId = this.conversation(context);
    return conversationId && result.conversationCommand
      ? { conversationId, botId: context.botId, command: result.conversationCommand }
      : undefined;
  }

  /** Policy input: the keys that hold for this Bot in this conversation. */
  keys(context: ToolRunContext): string[] {
    if (!this.consents.size) return [];
    const conversationId = this.conversation(context);
    return [...this.consents.values()]
      .filter((item) => item.conversationId === conversationId && item.botId === context.botId)
      .map((item) => item.command.key);
  }

  grant(scope: CommandConsent) {
    // Bounded memory; eviction narrows authority and merely asks again.
    const oldest = this.consents.entries().next().value;
    const evicted = this.consents.size >= MAX && !this.consents.has(key(scope)) && oldest;
    if (evicted) this.consents.delete(evicted[0]);
    this.consents.set(key(scope), scope);
    if (evicted) this.changed(evicted[1].conversationId);
    this.changed(scope.conversationId);
  }

  list(conversationId: string): ConversationCommands {
    return {
      conversationId,
      commands: [...this.consents.values()]
        .filter((item) => item.conversationId === conversationId)
        .slice(0, 100)
        .map(({ botId, command }) => ({ botId, programs: command.programs })),
    };
  }

  /** Returns what was taken back, for the audit log. */
  revoke(conversationId: string): CommandConsent[] {
    const revoked = [...this.consents.values()].filter(
      (item) => item.conversationId === conversationId,
    );
    for (const item of revoked) this.consents.delete(key(item));
    if (revoked.length) this.changed(conversationId);
    return revoked;
  }

  clear() {
    this.consents.clear();
  }

  /** The conversation that holds the consent; none for a run nobody is watching. */
  private conversation(context: ToolRunContext): string | undefined {
    return !context.conversationId ||
      context.delegatedHumanApproval ||
      context.externalRequest ||
      context.routineRunId ||
      context.routineSource ||
      context.executionTaskId
      ? undefined
      : consentConversation(this.conversations, context.conversationId);
  }

  private changed(conversationId: string) {
    this.deps.peer.emit("conversations.commands.changed", this.list(conversationId));
  }
}

const key = ({ conversationId, botId, command }: CommandConsent) =>
  JSON.stringify([conversationId, botId, command.key]);
