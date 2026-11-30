import { expect, it, vi } from "vitest";
import { runPromptTurn } from "./prompt-turn.ts";
import type { AcpRuntimePort } from "./types.ts";

it.each([
  ["zh", "等待在 Pi Bot 内确认"],
  ["en", "Waiting for confirmation in Pi Bot"],
] as const)(
  "reports Pi Bot confirmation without opening an editor permission card (%s)",
  async (language, title) => {
    const signal = new AbortController().signal;
    const resolveApproval = vi.fn();
    const clientPort = vi.fn(() => undefined);
    let receive: Parameters<AcpRuntimePort["onEvent"]>[0] = () => {};
    const runtime: AcpRuntimePort = {
      ready: async () => {},
      bots: async () => [],
      settings: async () => ({ language }),
      createTopic: async () => ({ topicId: "topic" }),
      archiveTopic: async () => {},
      attachTopic: async () => ({ topicId: "topic" }),
      rebindTopic: async () => {},
      models: async () => [],
      providers: async () => [],
      setBotModel: async () => {},
      previewMcp: async () => {
        throw new Error("unexpected MCP preview");
      },
      importMcp: async () => {},
      cancelMcpPreview: async () => {},
      sendPrompt: async () => {
        receive({
          method: "approval.requested",
          payload: {
            id: "approval",
            runId: "run",
            botId: "pi",
            conversationId: "topic",
            toolCallId: "tool",
            category: "bot_management",
            risk: "normal",
            title: "Create Bot",
            facts: [],
            pibotConfirmation: true,
          },
        });
        receive({
          method: "approval.resolved",
          payload: { id: "approval", status: "allowed", remembered: false },
        });
        receive({
          method: "chat.done",
          payload: {
            runId: "run",
            botId: "pi",
            conversationId: "topic",
            messageId: "message",
            stopReason: "stop",
          },
        });
        return { runId: "run", assistantMessageId: "message" };
      },
      abort: async () => {},
      resolveApproval,
      onEvent(listener) {
        receive = listener;
        return () => {};
      },
    };
    const notify = vi.fn(async () => {});
    const result = await runPromptTurn({
      options: { version: "test", runtime },
      lifetime: signal,
      signal,
      locale: () => language,
      clientPort,
      prompts: new Set(),
      interactive: (promise) => promise,
      notify,
      state: {
        id: "session",
        botId: "pi",
        roots: [],
        topics: new Map(),
        yolo: true,
        autoCheck: false,
      },
      topicId: "topic",
      text: "Create a Bot",
    });

    expect(result.stopReason).toBe("end_turn");
    expect(clientPort).not.toHaveBeenCalled();
    expect(resolveApproval).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(
      "session",
      { sessionUpdate: "tool_call_update", toolCallId: "tool", status: "in_progress", title },
      expect.any(AbortSignal),
    );
  },
);
