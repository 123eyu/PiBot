import { parseHTML } from "linkedom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { assert, expect, it, onTestFinished, vi } from "vitest";
import type { VoiceConversationEvent } from "../../../shared/voice.ts";
import { implausibleShortTranscript } from "../../../shared/voice-fillers.ts";
import { approvalReply } from "./approval-answer.ts";
import { type OpenQuestion, questionReply } from "./conversation-question.ts";
import { misheardHush, spokenCommand } from "./conversation-text.ts";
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

it("limits a misheard hush to playback and its short tail", () => {
  expect(misheardHush("拜见了。", 101, 100, 0)).toBe(true);
  expect(misheardHush("拜见了。", 92, 100, 900, true)).toBe(true);
  expect(misheardHush("别练了。", 200, 100, 180)).toBe(true);
  expect(misheardHush("拜见了。", 5000, 100, 180)).toBe(false);
  expect(misheardHush("拜见了。", 101, -Infinity, -Infinity)).toBe(false);
  for (const text of ["把拜见了写下来", "“拜见了”", "我拜见了他", "不行。", "同意。", "停。"])
    expect(misheardHush(text, 120, 110, 0)).toBe(false);
});

/** A real hook, a fake capture device and the same session-tagged events as the voice worker. */
async function setup(
  options: {
    nameOnly?: boolean;
    cards?: Pick<ConversationHandlers, "asked" | "replies" | "card" | "answers" | "onCard">;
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
    ...options.cards,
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
    return (text: string, again?: string) =>
      emit({
        type: "heard",
        session,
        from,
        text,
        ...(again ? { again } : {}),
        speechMs: 100,
        decodeMs: 10,
      });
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

const followUp: OpenQuestion = {
  messageId: "question",
  createdAt: "2026-12-27T00:00:00Z",
  question: {
    prompt: "是否同意继续跟进销量统计任务？",
    options: [
      { id: "a", label: "不同意", description: "取消或暂停该任务" },
      { id: "b", label: "同意", description: "继续跟进销量统计任务" },
    ],
    recommendedId: "a",
  },
};

it("answers only a plain pair of opposites, never inferring consent from an id or a near match", () => {
  for (const text of ["同意，继续吧。", "同意", "小派，同意。"])
    expect(questionReply(text, followUp, "小派")).toEqual({ kind: "choose", optionId: "b" });
  for (const text of ["不同意", "不行。", "拒绝。", "no"])
    expect(questionReply(text, followUp)).toEqual({ kind: "choose", optionId: "a" });
  for (const text of [
    "同意？",
    "“同意”",
    "同音",
    "统一",
    "同意不同意",
    "可以",
    "授权",
    "好",
    "允许",
  ])
    expect(questionReply(text, followUp)?.kind, text).not.toBe("choose");
  for (const question of [
    { ...followUp.question, prompt: "同意授予权限吗？" },
    { ...followUp.question, prompt: "保留还是删除文件？" },
    {
      ...followUp.question,
      options: followUp.question.options.map((o) => ({ ...o, label: "同意" })),
    },
    {
      ...followUp.question,
      options: [...followUp.question.options, { id: "c", label: "稍后", description: "稍后再问" }],
    },
  ])
    expect(questionReply("同意", { ...followUp, question })).toEqual({ kind: "again" });
});

it("accepts the exact words on a reversed allow/deny question, without inferring consent", () => {
  const card = {
    ...followUp,
    question: {
      prompt: "是否允许操作？",
      recommendedId: "a",
      options: [
        { id: "a", label: "拒绝", description: "不执行此操作" },
        { id: "b", label: "允许", description: "授权执行此操作" },
      ],
    },
  };
  expect(questionReply("允许。", card)).toEqual({ kind: "choose", optionId: "b" });
  expect(questionReply("拒绝！", card)).toEqual({ kind: "choose", optionId: "a" });
  for (const word of ["允许？", "“允许”", "同意", "允许还是拒绝", "不要允许", "好"])
    expect(questionReply(word, card)?.kind, word).not.toBe("choose");
});

async function questionMic(open: OpenQuestion = followUp) {
  let approval = false;
  const onCard = vi.fn(() => true);
  const mic = await setup({
    cards: {
      card: () => (approval ? undefined : open.messageId),
      answers: (text, card) =>
        !approval && card === open.messageId ? questionReply(text, open, "小派")?.kind : undefined,
      asked: () => (approval ? "current" : undefined),
      replies: (text) => (approval ? approvalReply(text, "小派") : undefined),
      onCard,
    },
  });
  await act(async () => mic.port.onmessage?.({ data: { chunk: new Float32Array(800) } }));
  return {
    ...mic,
    onCard,
    openApproval: () => {
      approval = true;
    },
  };
}

it.each(["同意，继续吧。", "不行。", "同意"])(
  "routes %s to the original ordinary question instead of asking again",
  async (text) => {
    const mic = await questionMic();
    await act(async () => mic.speak(text));
    await act(async () => vi.advanceTimersByTimeAsync(HEARD_WAIT_MS));
    expect(mic.handlers.say.mock.calls.map(([said, card]) => [said, card])).toEqual([
      [text, "question"],
    ]);
    expect(mic.onCard).not.toHaveBeenCalled();
    expect(mic.handlers.answerApproval).not.toHaveBeenCalled();
  },
);

const demo: OpenQuestion = {
  ...followUp,
  question: {
    prompt: "是否演示？",
    recommendedId: "yes",
    options: [
      { id: "no", label: "拒绝", description: "拒绝演示" },
      { id: "yes", label: "允许", description: "允许演示" },
      { id: "other", label: "不要执行其他操作", description: "不执行其他操作" },
    ],
  },
};

it.each(["拒绝。", "允许！"])("routes the exact label %s on a multi-option card", async (text) => {
  const mic = await questionMic(demo);
  await act(async () => mic.speak(text));
  await act(async () => vi.advanceTimersByTimeAsync(HEARD_WAIT_MS));
  expect(mic.onCard).not.toHaveBeenCalled();
  expect(mic.handlers.answerApproval).not.toHaveBeenCalled();
  expect(mic.handlers.say).toHaveBeenCalledOnce();
  expect(mic.handlers.say.mock.calls[0]?.slice(0, 2)).toEqual([text, demo.messageId]);
  expect(questionReply(text, demo)).toEqual({
    kind: "choose",
    optionId: text === "拒绝。" ? "no" : "yes",
  });
});

it("keeps ambiguous, quoted and implied decisions out of multi-option answers", () => {
  const options = [
    { id: "later", label: "Later", description: "Ask later" },
    { id: "a", label: "Allow", description: "Allow this time" },
    { id: "b", label: "Deny", description: "Do not proceed" },
  ];
  const card = { ...demo, question: { ...demo.question, options, recommendedId: "a" } };
  expect(questionReply("DENY.", card)).toEqual({ kind: "choose", optionId: "b" });
  for (const word of ["“拒绝”", "拒绝？", "允许？", "不行", "同意", "好", "允许还是拒绝"])
    expect(questionReply(word, demo)?.kind, word).not.toBe("choose");
  options.push({ id: "duplicate", label: "Deny", description: "Never" });
  expect(questionReply("deny", card)).toEqual({ kind: "again" });
});

const cancelOption: OpenQuestion = {
  ...followUp,
  question: {
    prompt: "需要取消已派发的第二项任务吗？",
    recommendedId: "b",
    options: [
      { id: "a", label: "取消", description: "取消第二项" },
      { id: "b", label: "继续", description: "继续第二项" },
    ],
  },
};

it("answers a named cancel option, while a real stop remains a stop", async () => {
  expect(questionReply("“取消”", cancelOption)).toEqual({ kind: "again" });
  expect(questionReply("取消。", cancelOption)).toEqual({ kind: "choose", optionId: "a" });
  const mic = await questionMic(cancelOption);
  await act(async () => mic.speak("取消。"));
  await act(async () => vi.advanceTimersByTimeAsync(HEARD_WAIT_MS));
  expect(mic.handlers.say.mock.calls[0]?.slice(0, 2)).toEqual(["取消。", "question"]);
  expect(mic.stopAll).not.toHaveBeenCalled();
  await act(async () => mic.speak("停。"));
  expect(mic.stopAll).toHaveBeenCalledOnce();
});

it("never transfers a choice to a newer approval, and treats spoken consent only as a hint to click", async () => {
  const mic = await questionMic();
  await act(async () => {
    const finish = mic.begin();
    mic.openApproval();
    finish("同意，继续吧。");
  });
  expect(mic.onCard).toHaveBeenCalledOnce();
  expect(mic.handlers.answerApproval).not.toHaveBeenCalled();
  await act(async () => mic.speak("同意，继续吧。"));
  await act(async () => mic.speak("不行。"));
  expect(mic.handlers.answerApproval.mock.calls.map(([reply, id]) => [reply, id])).toEqual([
    ["unclear", "current"],
    ["no", "current"],
  ]);
  expect(mic.handlers.say).not.toHaveBeenCalled();
});

it("does not pick an ordinary option from the Bot's own reading or a quoted refusal", async () => {
  expect(approvalReply("“不行”")).toBe("unclear");
  expect(approvalReply("不行？")).toBe("unclear");
  expect(approvalReply("Don’t")).toBe("no");
  const mic = await questionMic();
  const speaking = vi.spyOn(SpeechQueue.prototype, "speaking", "get").mockReturnValue(true);
  try {
    await act(async () => mic.speak("同意"));
    await act(async () => vi.advanceTimersByTimeAsync(HEARD_WAIT_MS));
    expect(mic.handlers.say).not.toHaveBeenCalled();
    expect(mic.onCard).not.toHaveBeenCalled();
  } finally {
    speaking.mockRestore();
  }
});

it("keeps a pending Undo ahead of the named cancel option", async () => {
  const mic = await questionMic(cancelOption);
  await act(async () => mic.speak("明天天气如何"));
  expect(mic.current().unsent).toBeTruthy();
  await act(async () => mic.speak("取消"));
  await act(async () => vi.advanceTimersByTimeAsync(HEARD_WAIT_MS));
  expect(mic.current().unsent).toBeUndefined();
  expect(mic.handlers.say).not.toHaveBeenCalled();
});

it("keeps affirmative speech out of chat before the permission has been read", async () => {
  const onCard = vi.fn(() => true);
  const mic = await setup({ cards: { asked: () => undefined, replies: () => undefined, onCard } });
  await act(async () => mic.speak("同意，继续吧。"));
  await act(async () => vi.advanceTimersByTimeAsync(HEARD_WAIT_MS));
  expect(onCard).toHaveBeenCalledOnce();
  expect(mic.handlers.answerApproval).not.toHaveBeenCalled();
  expect(mic.handlers.say).not.toHaveBeenCalled();
});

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
      fragment:
        intent.action === "revisionHint" || (intent.action === "clarify" && /第二件事/u.test(text)),
      async run(current) {
        if (current()) ran.push(intent);
        return "已核对回执";
      },
    };
  };
  return { dispatch, ran };
}

it("keeps the original task through a split correction and never creates another send", async () => {
  const original = receipts();
  const mic = await setup({ dispatch: original.dispatch, cards: { asked: () => undefined } });
  await act(async () => mic.speak("第二件事。"));
  await act(async () => vi.advanceTimersByTimeAsync(1550));
  await act(async () => mic.speak("只写三句话。"));
  await act(async () => vi.advanceTimersByTimeAsync(300));
  await act(async () => mic.speak("继续。"));
  await act(async () => vi.advanceTimersByTimeAsync(2600));
  expect(original.ran).toEqual([{ action: "resume", ids: ["draft"], revision: "只写三句话" }]);
  expect(mic.handlers.say).not.toHaveBeenCalled();
  expect(mic.handlers.command).not.toHaveBeenCalled();
});
it.each(["停，第二项。", "停一下，第二项。"])(
  "does not split a scoped verb into a global stop: %s",
  async (text) => {
    const original = receipts();
    const mic = await setup({ dispatch: original.dispatch });
    await act(async () => mic.speak(text));
    expect(original.ran).toEqual([
      { action: text.includes("一下") ? "pause" : "stop", ids: ["draft"] },
    ]);
    expect(mic.stopAll).not.toHaveBeenCalled();
    expect(mic.handlers.say).not.toHaveBeenCalled();
  },
);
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

it("keeps a spoken task list together through pauses before the routing instruction", async () => {
  const original = receipts();
  const mic = await setup({ dispatch: original.dispatch, cards: { asked: () => undefined } });
  const parts = [
    "第一件事：整理三条虚构的用户反馈。",
    "第二件事，写一份活动介绍。",
    "分别交给合适的助手。只在对话中回答，不发布。",
  ];
  for (const part of parts) {
    expect(mic.handlers.say).not.toHaveBeenCalled();
    await act(async () => mic.port.onmessage?.({ data: { chunk: new Float32Array(800) } }));
    await act(async () => mic.speak(part));
    await act(async () => vi.advanceTimersByTimeAsync(1800));
  }
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(original.ran).toEqual([]);
  expect(mic.handlers.say.mock.calls.map(([said]) => said)).toEqual([parts.join("")]);
});
it("sends an isolated first item once after the list grace period", async () => {
  const mic = await setup({ cards: { asked: () => undefined } });
  await act(async () => mic.speak("第一项是准备材料。"));
  await act(async () => vi.advanceTimersByTimeAsync(2600));
  expect(mic.handlers.say.mock.calls.map(([said]) => said)).toEqual(["第一项是准备材料。"]);
});

it("flags only excessive Han syllables on very short turns", () => {
  expect(implausibleShortTranscript("今天下午一起去公园散步。", 530)).toBe(true);
  expect(implausibleShortTranscript("今天下午一起去公园散步。", 1600)).toBe(false);
  expect(implausibleShortTranscript("不要，先等一下！", 530)).toBe(false);
  expect(implausibleShortTranscript("OK, use QA-2026-12.", 500)).toBe(false);
});
it("uses a retry after a discarded transcript only to stop, never to authorize or send", async () => {
  const mic = await questionMic();
  mic.openApproval();
  await act(async () => mic.begin()("", "同意，继续吧。"));
  await act(async () => mic.begin()("", "帮我发消息。"));
  expect(mic.handlers.answerApproval).not.toHaveBeenCalled();
  expect(mic.handlers.say).not.toHaveBeenCalled();
  expect(mic.stopAll).not.toHaveBeenCalled();
  await act(async () => mic.begin()("", "停。"));
  expect(mic.stopAll).toHaveBeenCalledOnce();
});
