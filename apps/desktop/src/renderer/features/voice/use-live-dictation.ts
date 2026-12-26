import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  VOICE_MAX_SECONDS,
  VOICE_SAMPLE_RATE,
  type VoiceDictationEvent,
} from "../../../shared/voice.ts";
import {
  allSettled,
  type Dictated,
  type DictatedSpan,
  dictated,
  dictationEnd,
  edited,
  moved,
  runs,
  withoutDictation,
  written,
} from "./dictation-text.ts";
import { captureFailure, openCapture, resample } from "./microphone.ts";
import type { VoiceNotice } from "./use-voice-recorder.ts";

export type LiveDictationPhase = "idle" | "starting" | "recording" | "settling";

/** Said once per window: the person cannot change how fast this computer is. */
let slowTold = false;

interface Session {
  id: number | undefined;
  earlyEnds: Set<number>;
  capture: { stop(): void } | undefined;
  /** Closes the microphone, also one that is still being opened. */
  closed: AbortController;
  /** What was recorded before main answered with the dictation's id. */
  early: Float32Array[];
  seconds: number;
  ended: Promise<boolean>;
  end(failed: boolean): void;
}

/** Sets the box without React noticing, so the one change that follows is the one it can undo. */
const rawSetter = () =>
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

/**
 * Dictation whose text appears in the composer while the person speaks. The text box stays
 * theirs: the caret is kept where they have it, an input method's composition is never touched
 * (updates wait for it), Escape takes back only what was dictated, and one undo takes back the
 * whole dictation.
 */
export function useLiveDictation({
  enabled,
  accurate,
  input: field,
  text,
  edit,
}: {
  enabled: boolean;
  /** Also run the accurate model over each finished stretch. */
  accurate: boolean;
  input: RefObject<HTMLTextAreaElement | null>;
  text: string;
  edit(value: string): void;
}) {
  const [phase, setPhase] = useState<LiveDictationPhase>("idle");
  const [notice, setNotice] = useState<VoiceNotice>();
  const [startedAt, setStartedAt] = useState<number>();
  const [spans, setSpans] = useState<readonly DictatedSpan[]>([]);
  const [announced, setAnnounced] = useState("");
  const session = useRef<Session | undefined>(undefined);
  const state = useRef<Dictated | undefined>(undefined);
  const composing = useRef(false);
  /** Where the selection that the person's next change replaces begins. */
  const cut = useRef<number | undefined>(undefined);
  const waiting = useRef(new Map<string, VoiceDictationEvent & { type: "text" }>());
  const latest = useRef({ edit, text });
  latest.current = { edit, text };

  /** Puts `next` in the box and the draft at once; the caret moves by `caret`. */
  const commit = useCallback(
    (next: Dictated, caret: (position: number) => number) => {
      state.current = next;
      setSpans(next.spans);
      const input = field.current;
      if (input && input.value !== next.text) {
        const { selectionStart, selectionEnd, selectionDirection, scrollTop } = input;
        const atBottom = scrollTop + input.clientHeight >= input.scrollHeight - 2;
        input.value = next.text;
        input.setSelectionRange(caret(selectionStart), caret(selectionEnd), selectionDirection);
        input.scrollTop = atBottom ? input.scrollHeight : scrollTop;
      }
      latest.current.edit(next.text);
    },
    [field],
  );

  /** Takes in what the person typed since the last update. */
  const catchUp = useCallback(() => {
    const current = state.current;
    if (!current) return undefined;
    const input = field.current;
    const value = input?.value ?? latest.current.text;
    const from = cut.current;
    cut.current = undefined;
    if (value === current.text) return current;
    const focused = input && document.activeElement === input;
    const next = edited(current, value, focused ? input.selectionEnd : undefined, from);
    state.current = next;
    setSpans(next.spans);
    return next;
  }, [field]);

  const show = useCallback(
    (event: VoiceDictationEvent & { type: "text" }) => {
      const current = catchUp();
      if (!current) return;
      const input = field.current;
      const caret =
        input && document.activeElement === input ? input.selectionEnd : current.text.length;
      const end = dictationEnd(current);
      // Speech goes on where it was, unless the person has put the caret somewhere else.
      const at = end === undefined || (input && document.activeElement === input) ? caret : end;
      const result = written(current, event.stretch, event.text, event.settled, at);
      commit(result.state, (position) => moved(position, result.start, result.end, result.next));
      if (event.settled) setAnnounced(event.text);
    },
    [catchUp, commit, field],
  );

  const flush = useCallback(() => {
    const events = [...waiting.current.values()];
    waiting.current.clear();
    for (const event of events) show(event);
  }, [show]);

  // An input method owns the box while it composes: writing to it would break the composition.
  const active = phase !== "idle";
  useEffect(() => {
    const input = field.current;
    if (!active || !input) return;
    const start = () => {
      composing.current = true;
    };
    const end = () => {
      composing.current = false;
      // After the composition's own input event has reached the draft.
      setTimeout(flush, 0);
    };
    const before = () => {
      cut.current = input.selectionStart;
    };
    input.addEventListener("beforeinput", before);
    input.addEventListener("compositionstart", start);
    input.addEventListener("compositionend", end);
    return () => {
      input.removeEventListener("beforeinput", before);
      input.removeEventListener("compositionstart", start);
      input.removeEventListener("compositionend", end);
      composing.current = false;
    };
  }, [active, field, flush]);

  // The person's typing re-renders the composer: the lighter words keep their places.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs for every change of the draft
  useLayoutEffect(() => {
    if (state.current) catchUp();
  }, [text, catchUp]);

  /** The dictation becomes ordinary text that one undo takes back. */
  const close = useCallback(() => {
    flush();
    const current = catchUp();
    state.current = undefined;
    setSpans([]);
    if (!current) return "";
    const done = allSettled(current);
    const input = field.current;
    const parts = runs(done);
    const setRaw = rawSetter();
    if (
      parts.length > 0 &&
      input &&
      setRaw &&
      document.activeElement === input &&
      !composing.current &&
      !input.readOnly &&
      !input.disabled
    ) {
      const { selectionStart, selectionEnd, selectionDirection, scrollTop } = input;
      setRaw.call(input, withoutDictation(done));
      for (const { start, end } of parts) {
        input.setSelectionRange(start, start);
        // The only way to add to a text box's own undo history.
        document.execCommand("insertText", false, done.text.slice(start, end));
      }
      if (input.value !== done.text) input.value = done.text;
      input.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      input.scrollTop = scrollTop;
      latest.current.edit(done.text);
    }
    return parts.length > 0 ? done.text : "";
  }, [catchUp, field, flush]);

  useLayoutEffect(() => {
    const api = window.pibotVoice;
    if (!enabled || !api) return;
    return api.onDictation((event) => {
      const current = session.current;
      if (!current) return;
      // The worker can finish before the invoke reply identifies our session.
      if (current.id === undefined && event.type === "end") current.earlyEnds.add(event.id);
      if (event.id !== current.id) return;
      if (event.type === "end") current.end(event.failed);
      else if (event.type === "slow") {
        if (!slowTold) setNotice("slow");
        slowTold = true;
      } else if (composing.current) {
        // The newest text of each stretch is enough.
        waiting.current.set(`${event.stretch}`, event);
      } else show(event);
    });
  }, [enabled, show]);

  /** Stops recording; true once the last words have settled, false if there was nothing to keep. */
  const finish = useCallback(async () => {
    const current = session.current;
    // Still opening the microphone: nothing has been said yet.
    if (!current || current.id === undefined) return false;
    if (current.capture) {
      current.closed.abort();
      current.capture.stop();
      current.capture = undefined;
      setStartedAt(undefined);
      setPhase("settling");
      void window.pibotVoice?.endDictation(true);
    }
    const failed = await current.ended;
    // Escape took it back meanwhile.
    if (session.current !== current) return false;
    session.current = undefined;
    const kept = close();
    setPhase("idle");
    if (!kept) setNotice((now) => (now === "interrupted" ? now : failed ? "failed" : "empty"));
    return true;
  }, [close]);

  const drop = useCallback(() => {
    const current = session.current;
    session.current = undefined;
    current?.closed.abort();
    current?.capture?.stop();
    if (current) void window.pibotVoice?.endDictation(false);
    current?.end(false);
    waiting.current.clear();
    setStartedAt(undefined);
    setPhase("idle");
  }, []);

  /** Takes back what this dictation put in, and nothing else. */
  const cancel = useCallback(() => {
    if (!session.current) return;
    drop();
    const current = catchUp();
    // Nothing dictated is nothing to take back: the draft and its history stay untouched.
    if (current?.spans.length) {
      const parts = runs(current);
      commit({ ...current, text: withoutDictation(current), spans: [] }, (position) => {
        let out = position;
        for (const { start, end } of parts)
          out -= Math.max(0, Math.min(position, end) - Math.min(position, start));
        return out;
      });
    }
    state.current = undefined;
    setSpans([]);
  }, [catchUp, commit, drop]);

  const start = useCallback(async () => {
    const api = window.pibotVoice;
    if (!api || !enabled || session.current) return;
    setNotice(undefined);
    setAnnounced("");
    setPhase("starting");
    let end: (failed: boolean) => void = () => {};
    const ended = new Promise<boolean>((resolve) => {
      end = resolve;
    });
    const current: Session = {
      id: undefined,
      earlyEnds: new Set(),
      capture: undefined,
      closed: new AbortController(),
      early: [],
      seconds: 0,
      ended,
      end,
    };
    session.current = current;
    const fail = (why: VoiceNotice) => {
      if (session.current !== current) return;
      drop();
      state.current = undefined;
      setNotice(why);
    };
    // Either side can fail while the other is still waiting for permission or a model.
    const lost = (why: VoiceNotice) => {
      if (session.current !== current) return;
      if (!current.capture || current.id === undefined) return fail(why);
      setNotice(why);
      void finish();
    };
    void ended.then(() => {
      if (!current.closed.signal.aborted) lost("interrupted");
    });
    await Promise.all([
      api.dictate(accurate).then(
        (started) => {
          if (session.current !== current) return;
          if (!started.ok) {
            const { reason } = started;
            return fail(reason === "no_model" ? "no_model" : reason === "busy" ? "busy" : "failed");
          }
          if (current.earlyEnds.has(started.id)) return fail("failed");
          current.id = started.id;
        },
        () => fail("failed"),
      ),
      openCapture({
        batchMs: 50,
        closed: current.closed.signal,
        onChunk(chunk, rate) {
          if (session.current !== current) return;
          const samples = resample(chunk, rate);
          if (current.id === undefined) current.early.push(samples);
          else api.dictateAudio(samples);
          current.seconds += samples.length / VOICE_SAMPLE_RATE;
          if (current.seconds >= VOICE_MAX_SECONDS) lost("too_long");
        },
        onLost: lost,
      }).then(
        (capture) => {
          if (session.current !== current) capture.stop();
          else current.capture = capture;
        },
        (error: unknown) => fail(captureFailure(error)),
      ),
    ]);
    if (session.current !== current) return;
    for (const samples of current.early) api.dictateAudio(samples);
    current.early = [];
    const input = field.current;
    if (input && document.activeElement !== input) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    }
    state.current = dictated(input?.value ?? latest.current.text);
    setStartedAt(Date.now());
    setPhase("recording");
  }, [accurate, drop, enabled, field, finish]);

  const toggle = useCallback(() => {
    if (phase === "recording") void finish();
    else if (phase === "starting") cancel();
    else if (phase === "idle") void start();
  }, [cancel, finish, phase, start]);

  // Leaving the conversation (or turning voice off) frees the microphone; the draft keeps the text.
  const disable = useCallback(() => {
    if (session.current) {
      drop();
      close();
    }
  }, [drop, close]);
  useLayoutEffect(() => {
    if (!enabled) disable();
  }, [enabled, disable]);
  const stop = useCallback(() => {
    const current = session.current;
    if (!current || current.closed.signal.aborted) return;
    if (current.capture && current.id !== undefined) void finish();
    else disable();
  }, [disable, finish]);
  useLayoutEffect(
    () => () => {
      const current = session.current;
      session.current = undefined;
      state.current = undefined;
      current?.closed.abort();
      current?.capture?.stop();
      if (current) void window.pibotVoice?.endDictation(false);
    },
    [],
  );

  return {
    phase,
    notice,
    startedAt,
    toggle,
    cancel,
    disable,
    finish,
    stop,
    spans,
    announced,
    dismiss: () => setNotice(undefined),
  };
}
