import type {
  Api,
  AssistantMessage,
  Model,
  ModelThinkingLevel,
  Provider,
  StreamFunction,
} from "@earendil-works/pi-ai";
import { clampThinkingLevel } from "@earendil-works/pi-ai/models";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { agentHttpStatus, mapAgentError } from "../core/errors.ts";

export interface LocalThinking {
  /** Thinking was assumed from the model's name; before that, no thinking field was sent. */
  guessed: boolean;
  /** The provider's own request shape, without the local preset's fields. */
  compat: Model<Api>["compat"];
  thinkingLevelMap: Model<Api>["thinkingLevelMap"];
}

/** The server turned the request down because of its thinking fields, before any output. */
function refusesThinking(message: AssistantMessage) {
  if (message.stopReason !== "error" || message.content.length) return false;
  const text = message.errorMessage ?? "";
  const status = agentHttpStatus(text);
  return (
    (status === undefined || status === 400 || status === 422) &&
    /reasoning|thinking|chat_template/i.test(text)
  );
}

/**
 * Local servers' thinking fields, at the provider boundary so chats, helpers and the connection
 * test all behave the same:
 * - vLLM also gets the `reasoning_effort` its preset's template switch replaced in pi: gpt-oss
 *   reads its level only from there, a template that does not know it ignores it.
 * - A server that refuses the fields is asked once more with exactly what was sent before the
 *   preset existed, and that shape is kept for the model until Pi Bot restarts.
 */
export function localThinking(
  provider: Provider,
  models: ReadonlyMap<string, LocalThinking>,
  refused: Set<string>,
): Provider {
  if (!models.size) return provider;
  const wrap = <T extends Provider["stream"] | Provider["streamSimple"]>(source: T): T => {
    const invoke = source as StreamFunction;
    const stream: StreamFunction = (model, context, options) => {
      const local = models.get(model.id);
      if (!local || !model.reasoning) return invoke(model, context, options);
      const key = `${model.provider}\n${model.baseUrl}\n${model.id}`;
      const plain = (): ReturnType<StreamFunction> =>
        invoke(
          {
            ...model,
            compat: local.compat,
            thinkingLevelMap: local.thinkingLevelMap,
            ...(local.guessed ? { reasoning: false } : {}),
          },
          context,
          options,
        );
      if (refused.has(key)) return plain();
      const wanted =
        (options as { reasoningEffort?: ModelThinkingLevel } | undefined)?.reasoningEffort ??
        (options as { reasoning?: ModelThinkingLevel } | undefined)?.reasoning;
      const level = wanted ? clampThinkingLevel(model, wanted) : "off";
      const first = invoke(model, context, {
        ...options,
        onPayload: async (payload, selected) => {
          const body = payload as Record<string, unknown>;
          const next =
            model.provider === "vllm" &&
            level !== "off" &&
            body.chat_template_kwargs !== undefined &&
            body.reasoning_effort === undefined &&
            (model.compat as { supportsReasoningEffort?: boolean } | undefined)
              ?.supportsReasoningEffort !== false
              ? { ...body, reasoning_effort: model.thinkingLevelMap?.[level] ?? level }
              : payload;
          return (await options?.onPayload?.(next, selected)) ?? next;
        },
      });
      const output = createAssistantMessageEventStream();
      void (async () => {
        let last: AssistantMessage | undefined;
        let started = false;
        const forward = async (events: ReturnType<StreamFunction>) => {
          for await (const event of events) {
            if (event.type === "error") {
              last = event.error;
              if (events === first && !options?.signal?.aborted && refusesThinking(event.error))
                return false;
            } else last = event.type === "done" ? event.message : event.partial;
            // A refusal can also come inside a stream that had begun; it begins only once here.
            if (event.type === "start") {
              if (started) continue;
              started = true;
            }
            output.push(event);
          }
          output.end(await events.result());
          return true;
        };
        try {
          if (await forward(first)) return;
          const second = plain();
          void second.result().then(
            (message) => {
              // Refused again: the fields were not the reason, so nothing is remembered.
              if (message.stopReason !== "error" && message.stopReason !== "aborted")
                refused.add(key);
            },
            () => {},
          );
          await forward(second);
        } catch (error) {
          const code = options?.signal?.aborted ? "aborted" : mapAgentError(error);
          const status = agentHttpStatus(error);
          const reason = code === "aborted" ? "aborted" : "error";
          output.push({
            type: "error",
            reason,
            error: {
              role: "assistant",
              api: model.api,
              provider: model.provider,
              model: model.id,
              timestamp: Date.now(),
              content: [],
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              ...last,
              stopReason: reason,
              errorMessage: `${code === "internal" ? "provider_error" : code}${status ? ` HTTP ${status}` : ""}`,
            },
          });
          output.end();
        }
      })();
      return output;
    };
    return stream as T;
  };
  return {
    ...provider,
    stream: wrap(provider.stream),
    streamSimple: wrap(provider.streamSimple),
  };
}
