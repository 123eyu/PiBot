import type {
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  ToolCall,
} from "@earendil-works/pi-ai";

function object(value: unknown): value is ToolCall["arguments"] {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function parse(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    // pi surfaces argumentsError as a failed tool result, even for a no-argument tool.
    return undefined;
  }
}

function decode(
  call: ToolCall,
  raw: string | undefined,
  active: ReadonlyMap<string, unknown>,
): ToolCall {
  const invalid = (name: string): ToolCall => ({
    ...call,
    name,
    arguments: {},
    argumentsError: "Invalid arguments or unavailable tool",
  });
  if (call.name !== "tool_call") return active.has(call.name) ? call : invalid(call.name);
  // pi's incremental parser can repair invalid escapes. Accept only the complete original JSON.
  const envelope = parse(raw || call.arguments);
  if (!object(envelope)) return invalid("invalid_tool");
  const name = envelope.name;
  if (typeof name !== "string" || !name || name === "tool_call") return invalid("invalid_tool");
  const args = parse(envelope.arguments);
  if (call.argumentsError || !active.has(name) || !object(args)) return invalid(name);
  return { ...call, name, arguments: args };
}

/** retryStream consumes events before result(). Never preview a partial wrapper as a real call. */
export function localToolResponse(
  stream: AssistantMessageEventStream,
  active: ReadonlyMap<string, unknown>,
) {
  const raw = new Map<number, string>();
  const finished = new Map<number, ToolCall>();
  const decoded = (message: AssistantMessage, partial = false): AssistantMessage => ({
    ...message,
    content: message.content.map((part, i) => {
      if (part.type !== "toolCall") return part;
      const ready = finished.get(i);
      if (ready) return ready;
      // Interleaved text or direct calls must not expose or repeatedly parse a partial envelope.
      if (partial && part.name === "tool_call") return { ...part, name: "", arguments: {} };
      return decode(part, raw.get(i), active);
    }),
  });
  return {
    async *[Symbol.asyncIterator](): AsyncGenerator<AssistantMessageEvent> {
      for await (const event of stream) {
        if (event.type === "done") yield { ...event, message: decoded(event.message) };
        else if (event.type === "error") yield { ...event, error: decoded(event.error) };
        else if (event.type === "toolcall_start" || event.type === "toolcall_delta") {
          const part = event.partial.content[event.contentIndex];
          if (part?.type === "toolCall" && active.has(part.name))
            yield { ...event, partial: decoded(event.partial, true) };
          else if (event.type === "toolcall_delta")
            raw.set(event.contentIndex, (raw.get(event.contentIndex) ?? "") + event.delta);
        } else if (event.type === "toolcall_end") {
          const { contentIndex } = event;
          const toolCall = decode(event.toolCall, raw.get(contentIndex), active);
          finished.set(contentIndex, toolCall);
          const partial = decoded(event.partial, true);
          if (!active.has(event.toolCall.name))
            yield { type: "toolcall_start", contentIndex, partial };
          yield { ...event, toolCall, partial };
        } else yield { ...event, partial: decoded(event.partial, true) };
      }
    },
    result: async () => decoded(await stream.result()),
  };
}
