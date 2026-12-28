import {
  type Api,
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Model,
} from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { RequestAccounting } from "../src/runtime/request-observer.ts";
import { retryStream } from "../src/runtime/retry-stream.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

it.each([true, false])(
  "never delivers stale buffered text on a held response with steer=%s",
  async (steer) => {
    const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const model = { id: "fake", api: "openai-completions", provider: "fake", cost } as Model<Api>;
    const partial: AssistantMessage = {
      role: "assistant",
      api: model.api,
      model: model.id,
      provider: model.provider,
      content: [{ type: "text", text: "before" }],
      timestamp: 1,
      usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
      stopReason: "stop",
    };
    const released = deferred(),
      entered = deferred();
    let signal: AbortSignal | undefined,
      checks = 0;
    const stream = retryStream({
      model,
      accounting: new RequestAccounting(),
      waitForDispatch() {
        if (++checks === 3) {
          entered.resolve();
          return released.promise;
        }
        return;
      },
      hasSteering: () => steer,
      open(opts) {
        signal = opts.signal;
        const source = createAssistantMessageEventStream();
        source.push({ type: "start", partial });
        source.push({ type: "text_delta", contentIndex: 0, delta: "before", partial });
        const later: AssistantMessage = {
          ...partial,
          content: [{ type: "text", text: "beforeafter" }],
        };
        source.push({ type: "text_delta", contentIndex: 0, delta: "after", partial: later });
        source.push({ type: "done", reason: "stop", message: later });
        return source;
      },
    });
    let visible = "";
    const read = (async () => {
      for await (const event of stream) if (event.type === "text_delta") visible += event.delta;
    })();
    await entered.promise;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(visible).toBe("before");
    released.resolve();
    await read;
    expect(visible).toBe(steer ? "before" : "beforeafter");
    expect((await stream.result()).content).toEqual([{ type: "text", text: visible }]);
    expect(signal?.aborted).toBe(steer);
  },
);
