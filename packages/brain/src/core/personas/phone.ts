import type { LocalToolDefinition } from "@pibot/agent";
import type { Bot, CapabilityToolRegistry, ModelInfo } from "@pibot/protocol-base";
import { botSystemPrompt } from "./bot.ts";
import { phonePrompts } from "./prompts/phone.ts";

/**
 * The fixed part of a phone's offline prompt. It follows the Bot's own prompt and never
 * changes between snapshots, so a phone's request prefix stays cacheable.
 */
export function phoneOfflineRule(language: "zh" | "en", fallback = false) {
  return (fallback ? phonePrompts.phoneFallbackRule : phonePrompts.phoneOfflineRule)[language];
}
/**
 * The computer's texts for runs a phone carries on with while no host is reachable: a group
 * round's coordinator and member, and a routine run. `{{group}}`, `{{members}}` and
 * `{{routine}}` are the only parts the phone fills in.
 */
export function phoneFallbackTexts(language: "zh" | "en") {
  return {
    // The phone fills the names in, so the placeholders go out as they are.
    group: phonePrompts.groupCoordinatorRule[language]({
      group: "{{group}}",
      members: "{{members}}",
    }),
    member: phonePrompts.groupMemberRule[language]({ group: "{{group}}" }),
    routine: phonePrompts.routineRule[language]({ routine: "{{routine}}" }),
  };
}

/**
 * The computer's own prompt for a Bot answering on a phone: the same assembly as a desktop run
 * (persona, norms, capability scope for exactly these tools, memory proposals only), plus the
 * fixed phone rule. The phone sends it as it is and never rebuilds a prompt itself.
 */
export function phoneSystemPrompt(
  bot: Bot,
  language: "zh" | "en",
  model: ModelInfo,
  providerName: string,
  definitions: readonly Pick<LocalToolDefinition, "name">[],
  capabilityTools: CapabilityToolRegistry,
  /** The phone stands in for every host (its fallback tools are among the definitions). */
  fallback = false,
) {
  return [
    botSystemPrompt(
      bot,
      language,
      model,
      providerName,
      // Every phone tool is direct on the phone (no load groups), and memory writes only propose.
      { definitions, memoryMode: "ask", group: false, workplace: false, search: null },
      capabilityTools,
    ),
    phoneOfflineRule(language, fallback),
  ].join("\n\n");
}
