import type { Message, Tool } from "@earendil-works/pi-ai";
import {
  declarationsEqual,
  getCurrentSystemMessage,
  toToolDeclaration,
} from "@earendil-works/pi-ai/utils/transcript";
import type { ContextEvent, SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import type { LocalToolDefinition } from "../core/types.ts";
import { isLoopbackHost } from "../network/network.ts";

export function localCompletions(model?: { api?: string; baseUrl?: string }) {
  if (model?.api !== "openai-completions" || !model.baseUrl) return false;
  const url = URL.parse(model.baseUrl);
  return !!url && isLoopbackHost(url.hostname);
}

const wrapper: Tool = {
  name: "tool_call",
  description: "Call a tool loaded during this conversation using its name and argument object.",
  parameters: {
    type: "object",
    properties: { name: { type: "string" }, arguments: { type: "object" } },
    required: ["name", "arguments"],
    additionalProperties: false,
  },
};

type History = ContextEvent["messages"][number];
type Declaring = Extract<History, { role: "system" }>;

/** Checkpoints flatten the tools. Only raw declarations on this branch remember their order. */
export function localToolLayout(manager: SessionManager) {
  let leaf: SessionEntry | undefined;
  let names: string[] | undefined;
  let compacted = false;
  let afterCompaction = false;
  return (sent = false) => {
    // Walk only the append since the last estimate/request. A different branch may
    // not include our previous leaf, in which case rebuild from its own root.
    const current = manager.getLeafEntry();
    const entries: SessionEntry[] = leaf ? [] : manager.getBranch();
    if (leaf) {
      let cursor = current;
      while (cursor && cursor !== leaf) {
        entries.push(cursor);
        cursor = cursor.parentId ? manager.getEntry(cursor.parentId) : undefined;
      }
      entries.reverse();
      if (!cursor) {
        names = undefined;
        compacted = false;
        afterCompaction = false;
      }
    }
    for (const entry of entries) {
      if (entry.type === "compaction") {
        compacted = true;
        afterCompaction = true;
      }
      if (entry.type !== "message") continue;
      const message = entry.message;
      if (message.role === "assistant") afterCompaction = false;
      // A delta after an orphan checkpoint isn't the original declaration.
      if (!compacted && !names && message.role === "system" && message.toolsAdded?.length)
        names = message.toolsAdded.map((tool) => tool.name);
    }
    leaf = current;
    const layout = { initialToolNames: compacted ? names : undefined, afterCompaction };
    if (sent) afterCompaction = false;
    return layout;
  };
}

/**
 * The original deltas locate loads and drops, even when the loadout projection has
 * filtered them out. Only the projected declarations decide what can run.
 */
export function localToolRequest<M extends History>(
  history: M[],
  projected: M[],
  definitions: readonly LocalToolDefinition[],
  grouped: boolean,
  initialToolNames?: readonly string[],
) {
  // Turns handed over from elsewhere can stand before Pi's first declaration.
  const initial = history.find(
    (message) => message.role === "system" && message.toolsAdded?.length,
  ) as Declaring | undefined;
  const prompt = getCurrentSystemMessage(projected);
  // Connectors use fixed entry points, but an extension may own this name. In that
  // case leave the entire exchange native, including calls to the real tool_call.
  if (!prompt?.toolsAdded?.length || definitions.some((tool) => tool.name === wrapper.name)) return;
  const active = new Map(prompt.toolsAdded.map((tool) => [tool.name, tool]));
  const first = new Set(initialToolNames ?? initial?.toolsAdded?.map((tool) => tool.name));
  const header = [...first].flatMap((name) => active.get(name) ?? []);
  let hasLater = false;
  for (const message of history) {
    if (message.role !== "system") continue;
    for (const { name } of message.toolsAdded ?? []) {
      if (name === wrapper.name) return;
      if (!first.has(name)) hasLater = true;
    }
  }
  const canLoad =
    grouped &&
    definitions.some(
      (tool) => tool.loadGroup || tool.loadsGroups?.length || tool.name === "tool_discover",
    );
  // A model may still wrap an initial tool even if no loader was advertised.
  if (!hasLater && !canLoad) return { messages: projected, active };

  const catalog = new Map(definitions.map((tool) => [tool.name, tool]));
  const messages: (M | Message)[] = [{ ...prompt, toolsAdded: [...header, wrapper] }];
  const notes: string[] = [];
  const later = new Set<string>();
  const declared = new Set<string>();
  // Only full declarations emitted in this projection survive a drop. A checkpoint
  // that removed their text must start with an empty map again.
  const seen = new Map<string, Tool>();
  const flush = () => {
    if (!notes.length) return;
    messages.push({ role: "user", content: notes.join("\n"), timestamp: 0 });
    notes.length = 0;
  };
  for (const message of history) {
    if (message.role === "system") {
      const removed = message.toolsRemoved?.filter((tool) => declared.delete(tool.name)) ?? [];
      const added: Tool[] = [];
      const reloaded: string[] = [];
      for (const tool of message.toolsAdded ?? []) {
        if (first.has(tool.name) || declared.has(tool.name)) continue;
        // Loading a name must not rewrite a failed call made before it was declared.
        later.add(tool.name);
        // Keep an unloaded group's previous text only while its exact definition
        // remains in the permitted catalog. Never replay a revoked schema.
        const current = active.get(tool.name) ?? catalog.get(tool.name);
        if (current && declarationsEqual(tool, current)) {
          const previous = seen.get(tool.name);
          if (previous && declarationsEqual(previous, current)) reloaded.push(tool.name);
          else {
            const definition = toToolDeclaration(current);
            added.push(definition);
            seen.set(tool.name, definition);
          }
          declared.add(tool.name);
        } else removed.push({ name: tool.name });
      }
      if (removed.length)
        notes.push(`Tools no longer available: ${JSON.stringify(removed.map((t) => t.name))}`);
      if (added.length)
        notes.push(
          `Loaded tools. Call via tool_call with {"name":"<tool name>","arguments":{...}}:\n${JSON.stringify(added)}`,
        );
      if (reloaded.length)
        notes.push(`Tools available again via tool_call: ${JSON.stringify(reloaded)}`);
      continue;
    }
    // A declaration between results must not split the assistant's call batch.
    if (message.role !== "toolResult") flush();
    if (message.role === "assistant") {
      messages.push({
        ...message,
        content: message.content.map((part) =>
          part.type === "toolCall" && later.has(part.name)
            ? {
                ...part,
                name: wrapper.name,
                arguments: { name: part.name, arguments: part.arguments },
              }
            : part,
        ),
      });
    } else if (message.role === "toolResult" && later.has(message.toolName))
      messages.push({ ...message, toolName: wrapper.name });
    else messages.push(message);
  }
  flush();
  return { messages, active };
}
