import { parseHTML } from "linkedom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { assert, expect, it, onTestFinished, vi } from "vitest";
import type { VoiceConversationEvent } from "../../../shared/voice.ts";
import { approvalReply } from "./approval-answer.ts";
import { spokenCommand } from "./conversation-text.ts";
import { type DispatchIntent, dispatchIntent } from "./dispatch-speech.ts";
import { SpeechQueue } from "./speech-queue.ts";
import {
  type ConversationHandlers,
  HEARD_WAIT_MS,
  MUTED_KEY,
  useConversation,
} from "./use-conversation.ts";
import type { DispatchSpeech } from "./use-dispatch-speech.ts";

vi.mock("./use-voice-status.ts", () => ({ CONVERSATION_END: "end-conversation" }));

it("distinguishes mic commands from speech, parting, approval and other people's audio", () => {
  for (const text of [
    "静音",
    "关麦",
    "关闭麦克风",
    "小派，请把麦克风关掉吧。",
    "mute",
    "Please mute my mic",
    "Turn the microphone off",
    "Turn off the mic",
  ]) {
    expect(spokenCommand(text, "小派"), text).toBe("mute");
    expect(approvalReply(text, "小派"), text).toBeUndefined();
  }
  for (const text of ["别念了", "停止播报", "stop reading", "mute yourself"])
    expect(spokenCommand(text), text).toBe("hush");
  for (const text of ["退下", "关闭对话模式", "goodbye"])
    expect(spokenCommand(text), text).toBe("goodbye");
  for (const text of [
    "不要静音",
    "取消静音",
    "“静音”",
    "把视频静音",
    "打开麦克风",
    "关闭麦克风后帮我退出会议",
    "unmute",
    "mute the video",
    "don't mute my mic",
  ])
    expect(spokenCommand(text), text).toBeUndefined();
});

/** A real hook, a fake capture device and the same session-tagged events as the voice worker. */
async function setup(
  options: {
    nameOnly?: boolean;
    dispatch?: DispatchSpeech;
    opening?: Promise<void>;
    denied?: boolean;
    stalled?: boolean;
  } = {},
) {
  const { window, document } = parseHTML("<html><body><main></main></body></html>");
  const storage = new Map<string, string>();
  const listeners = new Set<(event: VoiceConversationEvent) => void>();
  const sessions: number[] = [];
  const stopListening = vi.fn(async () => true);
  const stop = vi.fn();
  const disconnect = vi.fn();
  const close = vi.fn(async () => {});
  const track = Object.assign(new EventTarget(), { stop, readyState: "live" });
  const getUserMedia = vi.fn(async () => {
    await options.opening;
    return { getTracks: () => [track], getAudioTracks: () => [track] };
  });
  const hear = vi.fn();
  const port = { onmessage: null as null | ((event: { data: { chunk: Float32Array } }) => void) };
  const emit = (event: VoiceConversationEvent) => {
    for (const listener of listeners) listener(event);
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("pibotVoice", {
    microphone: async () => (options.denied ? "denied" : "granted"),
    async listen(session: number) {
      sessions.push(session);
      if (options.stalled) await new Promise<void>(() => {});
      return { ok: true };
    },
    hear,
    stopListening,
    onConversation(listener: (event: VoiceConversationEvent) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  vi.stubGlobal(
    "AudioContext",
    class {
      sampleRate = 16_000;
      audioWorklet = { addModule: async () => {} };
      close = close;
      createMediaStreamSource() {
        return { connect: vi.fn() };
      }
    },
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      port = port;
      disconnect = disconnect;
    },
  );
  const stopAll = vi.fn(async () => true);
  const handlers = {
    stopTarget: () => stopAll,
    botName: "小派",
    nameOnly: options.nameOnly,
    asked: () => "open-approval",
    replies: (text: string) => approvalReply(text),
    answerApproval: vi.fn(),
    hold: vi.fn(async () => false),
    release: vi.fn(),
    command: vi.fn<ConversationHandlers["command"]>(async () => "done" as const),
    say: vi.fn<ConversationHandlers["say"]>(async () => true as const),
    keep: vi.fn(),
    left: vi.fn(),
  } satisfies ConversationHandlers;
  let value: ReturnType<typeof useConversation>;
  function Capture({ dispatch }: { dispatch?: DispatchSpeech }) {
    value = useConversation(true, "x-asr-zh-en", { ...handlers, dispatch });
    return null;
  }
  const host = document.querySelector("main");
  assert(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    for (const session of sessions) emit({ type: "over", session });
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const show = async (dispatch?: DispatchSpeech) =>
    act(async () => root.render(<Capture dispatch={dispatch} />));
  await show(options.dispatch);
  let cursor = 0;
  const begin = (session = sessions.at(-1)) => {
    assert(session);
    cursor += 100;
    const from = cursor;
    emit({ type: "onset", session, from });
    return (text: string) =>
      emit({ type: "heard", session, from, text, speechMs: 100, decodeMs: 10 });
  };
  const speak = (text: string, session = sessions.at(-1)) => begin(session)(text);
  return {
    current: () => value,
    begin,
    show,
    stopAll,
    handlers,
    sessions,
    storage,
    stop,
    close,
    disconnect,
    stopListening,
    port,
    hear,
    speak,
    getUserMedia,
    track,
  };
}

it("mutes without a name, stops capture immediately and ignores late samples and approval answers", async () => {
  const mic = await setup({ nameOnly: true });
  const session = mic.sessions[0];
  assert(session);
  const receive = mic.port.onmessage;
  assert(receive);
  const chunk = new Float32Array(800);
  await act(async () => {
    receive({ data: { chunk } });
    mic.speak("关闭麦克风");
    // Even before React commits the next frame the old callback cannot forward a sample.
    expect(mic.stop).toHaveBeenCalledTimes(1);
    receive({ data: { chunk } });
    mic.speak("允许", session);
    await vi.advanceTimersByTimeAsync(3_000);
  });
  expect(mic.hear).toHaveBeenCalledTimes(1);
  expect(mic.port.onmessage).toBeNull();
  expect(mic.stopListening).toHaveBeenCalledTimes(1);
  expect(mic.disconnect).toHaveBeenCalledTimes(1);
  expect(mic.close).toHaveBeenCalledTimes(1);
  expect(mic.current().muted).toBe(true);
  expect(mic.storage.get(MUTED_KEY)).toBe("1");
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1);
  expect(mic.handlers.say).not.toHaveBeenCalled();
  expect(mic.handlers.command).not.toHaveBeenCalled();
  expect(mic.handlers.answerApproval).not.toHaveBeenCalled();
  await act(async () => mic.current().setMuted(false));
  expect(mic.sessions).toHaveLength(2);
  expect(mic.sessions[1]).not.toBe(session);
  expect(mic.storage.has(MUTED_KEY)).toBe(false);
  await act(async () => mic.speak("静音", session));
  expect(mic.current().muted).toBe(false);
});

it("keeps listening after hush and never flushes an Undo or a prior capture on mute", async () => {
  const mic = await setup();
  await act(async () => mic.speak("把这句话发到群里"));
  expect(mic.current().unsent).toBeTruthy();
  await act(async () => mic.speak("静音"));
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  expect(mic.handlers.say).not.toHaveBeenCalled();
  await act(async () => mic.current().setMuted(false));
  await act(async () => mic.speak("别念了"));
  expect(mic.handlers.command.mock.calls[0]?.[0]).toBe("hush");
  expect(mic.current().muted).toBe(false);
  await act(async () => mic.speak("小派，整理一下报告。"));
  const active = mic.handlers.say.mock.calls[0]?.[3];
  assert(active);
  expect(active()).toBe(true);
  await act(async () => mic.current().setMuted(true));
  await act(async () => mic.current().setMuted(false));
  expect(active()).toBe(false);
  await act(async () => mic.speak("退下"));
  expect(mic.handlers.command.mock.calls.map(([kind]) => kind)).toEqual(["hush", "goodbye"]);
});

it("releases a track granted after a manual mute without starting a listener", async () => {
  let grant!: () => void;
  const opening = new Promise<void>((resolve) => {
    grant = resolve;
  });
  const mic = await setup({ opening });
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1);
  await act(async () => mic.current().setMuted(true));
  await act(async () => grant());
  expect(mic.stop).toHaveBeenCalledTimes(1);
  expect(mic.sessions).toEqual([]);
  expect(mic.current().muted).toBe(true);
});

it("leaves a denied microphone closed", async () => {
  const mic = await setup({ denied: true });
  expect(mic.current().notice).toBe("denied");
  expect(mic.getUserMedia).not.toHaveBeenCalled();
});

it("closes a microphone on device loss and ignores further input", async () => {
  const mic = await setup();
  await act(async () => {
    mic.track.dispatchEvent(new Event("ended"));
  });
  expect(mic.stop).toHaveBeenCalledTimes(1);
  expect(mic.current().notice).toBe("mic_lost");
  expect(mic.port.onmessage).toBeNull();
});

it("releases capture if the voice engine never finishes starting", async () => {
  const mic = await setup({ stalled: true });
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(mic.stop).toHaveBeenCalledTimes(1);
  expect(mic.current().notice).toBe("failed");
  expect(mic.stopListening).toHaveBeenCalledTimes(1);
});

const feedback = { id: "feedback", targetName: "小研", title: "整理反馈" };
const draft = { id: "draft", targetName: "小营", title: "撰写介绍" };

function receipts(tasks = [feedback, draft]) {
  const ran: DispatchIntent[] = [];
  const dispatch: DispatchSpeech = (text) => {
    const intent = dispatchIntent(text, "小派", tasks);
    if (!intent) return;
    return {
      protective: intent.action === "stop" || intent.action === "pause",
      resumes: intent.action === "resume",
      async run(current) {
        if (current()) ran.push(intent);
        return "已核对回执";
      },
    };
  };
  return { dispatch, ran };
}

it("uses the receipt order at speech onset and never widens a scoped stop to Pi's task tree", async () => {
  const original = receipts();
  const refreshed = receipts([draft, feedback]);
  const mic = await setup({ dispatch: original.dispatch, nameOnly: true });
  let finish!: (text: string) => void;
  await act(async () => {
    finish = mic.begin();
  });
  await mic.show(refreshed.dispatch);
  await act(async () => finish("只停第二项"));
  expect(original.ran).toEqual([{ action: "stop", ids: ["draft"] }]);
  expect(refreshed.ran).toEqual([]);
  await act(async () => mic.speak("全部停下"));
  expect(refreshed.ran).toEqual([{ action: "stop", ids: ["draft", "feedback"] }]);
  expect(mic.stopAll).not.toHaveBeenCalled();
  expect(mic.handlers.command).not.toHaveBeenCalled();
  expect(mic.handlers.say).not.toHaveBeenCalled();
});

it("requires a name to resume a dispatch in name-only mode", async () => {
  const { dispatch, ran } = receipts();
  const mic = await setup({ dispatch, nameOnly: true });
  await act(async () => mic.speak("继续第二项"));
  await act(async () => vi.advanceTimersByTimeAsync(HEARD_WAIT_MS));
  expect(ran).toEqual([]);
  expect(mic.current().notice).toBe("not_called");
  await act(async () => mic.speak("小派，继续第二项"));
  await act(async () => vi.advanceTimersByTimeAsync(HEARD_WAIT_MS));
  expect(ran).toEqual([{ action: "resume", ids: ["draft"] }]);
  expect(mic.handlers.say).not.toHaveBeenCalled();
});

it("defers a scoped resume until Undo expires and retains the snapshot while it waits", async () => {
  const original = receipts();
  const refreshed = receipts([draft, feedback]);
  const mic = await setup({ dispatch: original.dispatch });
  await act(async () => mic.speak("继续第二项"));
  expect(mic.current().unsent).toBe("继续第二项");
  await act(async () => vi.advanceTimersByTimeAsync(HEARD_WAIT_MS - 1));
  expect(original.ran).toEqual([]);
  await act(async () => mic.current().undo());
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(original.ran).toEqual([]);
  await act(async () => mic.speak("继续第二项"));
  await mic.show(refreshed.dispatch);
  await act(async () => vi.advanceTimersByTimeAsync(HEARD_WAIT_MS - 1));
  expect(original.ran).toEqual([]);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(original.ran).toEqual([{ action: "resume", ids: ["draft"] }]);
  expect(refreshed.ran).toEqual([]);
  expect(mic.handlers.say).not.toHaveBeenCalled();
});

it("never resumes a branch from speech overlapping the Bot's own output", async () => {
  const { dispatch, ran } = receipts();
  const mic = await setup({ dispatch });
  const speaking = vi.spyOn(SpeechQueue.prototype, "speaking", "get").mockReturnValue(true);
  const said = vi
    .spyOn(SpeechQueue.prototype, "said")
    .mockReturnValue(["This is a different line"]);
  try {
    await act(async () => mic.speak("小派，继续第二项"));
    await act(async () => vi.advanceTimersByTimeAsync(HEARD_WAIT_MS + 100));
    expect(ran).toEqual([]);
    expect(mic.handlers.say).not.toHaveBeenCalled();
  } finally {
    speaking.mockRestore();
    said.mockRestore();
  }
});
