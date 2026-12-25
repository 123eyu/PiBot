import type { VoiceConversationNotice, VoiceConversationState } from "@pibot/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { VOICE_SAMPLE_RATE, type VoiceModelId } from "../../../shared/voice.ts";
import {
  addressed,
  bareAnswer,
  callable,
  isEcho,
  isNoise,
  type SpokenCommand,
  saysGoodbye,
  spokenCommand,
  spokenGoodbye,
} from "./conversation-text.ts";
import { resample } from "./microphone.ts";
import { SpeechPlayer } from "./speech-player.ts";
import workletUrl from "./voice-capture.worklet.ts?worker&url";

/**
 * off: not listening. listening: waiting for speech. hearing: the person is talking (the Bot is
 * held at its next step). thinking: what they said is being turned into text.
 */
export type ConversationPhase = Extract<
  VoiceConversationState,
  "off" | "starting" | "listening" | "hearing" | "thinking"
>;

/** Microphone pieces of ~50 ms: speech onset reaches the listener a window sooner than 100 ms. */
const BATCH_MS = 50;
/**
 * If no text arrives this long after speech started (the worker's longest utterance is 20 s,
 * plus decoding), the hold on the Bot is released rather than left forever. A pause the person
 * asked for has no limit.
 */
const HOLD_LIMIT_MS = 30_000;
/**
 * A command waits this long for more speech: "stop — use the second one" with a breath in
 * between is one correction, not an order to end the task. The task stays held meanwhile.
 */
const COMMAND_GRACE_MS = 700;
/**
 * The person and the Bot are "in conversation" this long after the person last spoke to it, or
 * (with no task running) after it last finished answering. Inside that time what is heard goes
 * straight to the Bot. Outside it, it may be meant for someone else in the room or come from a
 * television: it is shown first and can be taken back.
 */
const CONVERSATION_MS = 30_000;
/** How long an utterance outside the conversation waits, shown with its undo, before it is sent. */
export const HEARD_WAIT_MS = 1_500;
/** How long speech that did not call the Bot stays visible, so a misheard name is noticed. */
const UNCALLED_SHOWN_MS = 4_000;
/** Sound that begins this soon after Pi Bot's own voice may still be that voice. */
const VOICE_TAIL_MS = 300;
/** Muting outlasts a reload of the window, a crash included; turning the mode off ends it. */
export const MUTED_KEY = "pibot.voice.conversation.muted";

export interface ConversationHandlers {
  /** Replies will be spoken: the speech model is loaded when listening starts. */
  speaks?: boolean;
  /** The Bot's name: an utterance that starts with it is sent without waiting. */
  botName?: string;
  /**
   * Only speech that starts with the Bot's name is for it; "stop" and "wait" need no name, as they
   * only hold back. Without effect for a name that cannot be called: the Bot would hear nothing.
   */
  nameOnly?: boolean;
  /** A task is running: only the person speaking keeps the conversation going, not the Bot. */
  running?: boolean;
  /** Holds the running task at its next step; resolves whether a hold was placed. */
  hold(): Promise<boolean>;
  /** Ends that hold (never a pause the person asked for); `said`: there were words for the task. */
  release(said: boolean): void;
  /**
   * Carries out a spoken command without asking the model; "goodbye" turns the mode off.
   * "passed_on": it means nothing here ("continue" with nothing paused) and is an ordinary message.
   */
  command(command: SpokenCommand): Promise<"done" | "passed_on" | "cannot_pause">;
  /**
   * A card on the screen waits for the person: says so out loud and resolves true. A spoken yes is
   * no answer to it, since it could come from a video or from somebody else in the room; nor does
   * it choose between the options of a question, which is asked again.
   */
  onCard?(card?: string): boolean;
  /**
   * The choice card open now. Asked when somebody starts to speak: only a card that was there by
   * then, and told to the person, can be meant, so it comes back with the words.
   */
  card?(): string | undefined;
  /** What `text` means to that card, if it is still the open one. */
  answers?(text: string, card: string): "choose" | "dismiss" | "again" | undefined;
  /**
   * Anything else: a steer while a task runs, a new message otherwise; false if not sent, "unsure"
   * if it may have arrived.
   */
  say(text: string, card?: string): Promise<boolean | "unsure">;
  /** Words that will not be sent: they are put where the person can still send them. */
  keep(text: string): void;
}

interface Capture {
  stream: MediaStream;
  context: AudioContext;
  node: AudioWorkletNode;
}

function release(capture: Capture) {
  for (const track of capture.stream.getTracks()) track.stop();
  capture.node.port.onmessage = null;
  capture.node.disconnect();
  void capture.context.close().catch(() => {
    // Already closed.
  });
}

/**
 * Conversation mode: the microphone stays open while `active`, whatever page or app is in front;
 * every utterance is recognized on this computer, and the person can talk over a running task.
 * When speech starts the task is held at its next step and Pi Bot's own voice is lowered; when
 * the text arrives it is a command (stop, pause, continue), noise or Pi Bot's own echo (task
 * continues), or an instruction (passed on as a steer, then the task continues with it).
 */
export function useConversation(
  active: boolean,
  model: VoiceModelId | undefined,
  handlers: ConversationHandlers,
) {
  const [phase, setPhase] = useState<ConversationPhase>("off");
  const [muted, setMuted] = useState(() => localStorage.getItem(MUTED_KEY) === "1");
  const [notice, setNotice] = useState<VoiceConversationNotice>();
  const [speaking, setSpeaking] = useState(false);
  const [heard, setHeard] = useState<string>();
  const latest = useRef(handlers);
  latest.current = handlers;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const player = useRef<SpeechPlayer | undefined>(undefined);
  const held = useRef(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** A command that may still turn out to start a longer correction. */
  const pending = useRef<
    { text: string; card?: string; run(): void; timer: ReturnType<typeof setTimeout> } | undefined
  >(undefined);
  /** Heard outside the conversation: waiting, with its undo, before it is sent. */
  const [unsent, setUnsent] = useState<string>();
  const waiting = useRef<
    | {
        text: string;
        command?: SpokenCommand;
        card?: string;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined
  >(undefined);
  /** When the person last spoke to the Bot, and when the Bot last finished answering. */
  const spokeAt = useRef(Number.NEGATIVE_INFINITY);
  const answeredAt = useRef(Number.NEGATIVE_INFINITY);
  /** Counts lines to say and interruptions: a line whose turn has passed is not begun. */
  const turn = useRef(0);
  /** An answer that ended while a sound was heard: said if that sound brings no words. */
  const unsaid = useRef<string | undefined>(undefined);

  /** When Pi Bot's own voice last began and last fell silent. */
  const voiced = useRef(Number.NEGATIVE_INFINITY);
  const silent = useRef(Number.NEGATIVE_INFINITY);
  /** Utterances begun whose words have not come yet. */
  const open = useRef(0);
  /** How each of them began: after Pi Bot's voice was over, and with which choice card open. */
  const begun = useRef<{ at: number; clear: boolean; card: string | undefined }[]>([]);
  /** How many of those were said to the chat the person has left, and what becomes of them. */
  const late = useRef<{ count: number; rest(text: string): unknown } | undefined>(undefined);

  /** The hold request in flight: a release must not overtake it, or the pause would stick. */
  const holding = useRef<Promise<boolean>>(Promise.resolve(false));

  const unhold = useCallback((said = false) => {
    clearTimeout(holdTimer.current);
    unsaid.current = undefined;
    if (!held.current) return;
    held.current = false;
    void holding.current.then((placed) => {
      if (placed && !held.current) latest.current.release(said);
    });
  }, []);

  const quiet = useCallback(() => {
    turn.current++;
    unsaid.current = undefined;
    const unfinished = player.current?.stop();
    if (unfinished !== undefined) void window.pibotVoice?.cancelSpeech(unfinished);
  }, []);

  /**
   * Speaks a short line; a newer line replaces one still being said. `keep`: if the person is
   * talking it waits, and is said when what was heard turns out to be no words.
   */
  const speak = useCallback(async (text: string, keep = false) => {
    const api = window.pibotVoice;
    if (!api || !text.trim()) return;
    const mine = ++turn.current;
    const result = await api.speak(text);
    if (!result.ok) return;
    const voice = player.current;
    // The person started talking, or a newer line came, while this one was being accepted.
    if (!voice || mine !== turn.current || held.current) {
      void api.cancelSpeech(result.id);
      if (keep && mine === turn.current) unsaid.current = text;
      return;
    }
    const previous = voice.stop();
    if (previous !== undefined) void api.cancelSpeech(previous);
    voice.begin(result.id, text);
  }, []);

  useEffect(() => {
    const voice = new SpeechPlayer((talking) => {
      const now = performance.now();
      if (!talking) answeredAt.current = now;
      (talking ? voiced : silent).current = now;
      setSpeaking(talking);
    });
    player.current = voice;
    return () => {
      quiet();
      voice.dispose();
      if (player.current === voice) player.current = undefined;
    };
  }, [quiet]);

  /** Passes text on; the steer is queued for the next step, which the released hold lets run. */
  const pass = useCallback(
    async (text: string, said = true, card?: string) => {
      setPhase("thinking");
      spokeAt.current = performance.now();
      const sent = await latest.current.say(text, card).catch(() => false);
      if (sent !== true) setNotice(sent ? "maybe_sent" : "not_sent");
      setPhase((current) => (current === "thinking" ? "listening" : current));
      unhold(said);
    },
    [unhold],
  );

  /** Commands on their way: the task they are about stays held until they are done. */
  const carrying = useRef(0);
  const carryOut = useCallback(
    async (command: SpokenCommand, text: string, card?: string) => {
      spokeAt.current = performance.now();
      carrying.current++;
      const outcome = await latest.current.command(command).catch(() => "done" as const);
      carrying.current--;
      if (outcome === "passed_on") return pass(text, false, card);
      if (outcome === "cannot_pause") setNotice("cannot_pause");
      unhold();
    },
    [pass, unhold],
  );

  /** Whether the person is talking with the Bot right now. */
  const inConversation = useCallback(() => {
    const now = performance.now();
    return (
      now - spokeAt.current < CONVERSATION_MS ||
      (!latest.current.running && now - answeredAt.current < CONVERSATION_MS)
    );
  }, []);

  /** Forgets an utterance that was waiting: it is not sent, not kept and not shown any more. */
  const forget = useCallback(() => {
    const held = waiting.current;
    waiting.current = undefined;
    if (!held) return false;
    clearTimeout(held.timer);
    setUnsent(undefined);
    setHeard(undefined);
    setPhase((current) => (current === "thinking" ? "listening" : current));
    return true;
  }, []);

  /** The person took it back: the task it held goes on. */
  const undo = useCallback(() => {
    if (forget()) unhold();
  }, [forget, unhold]);

  /** Sends now what was waiting. */
  const sendWaiting = useCallback(() => {
    const held = waiting.current;
    waiting.current = undefined;
    if (!held) return;
    clearTimeout(held.timer);
    setUnsent(undefined);
    if (held.command) void carryOut(held.command, held.text, held.card);
    else void pass(held.text, true, held.card);
  }, [pass, carryOut]);

  /** Shows an utterance with its undo; it is sent when the wait passes untouched. */
  const wait = useCallback(
    (text: string, command?: SpokenCommand, card?: string) => {
      if (waiting.current) clearTimeout(waiting.current.timer);
      waiting.current = {
        text,
        ...(command ? { command } : {}),
        ...(card ? { card } : {}),
        timer: setTimeout(sendWaiting, HEARD_WAIT_MS),
      };
      setUnsent(text);
      setPhase("listening");
    },
    [sendWaiting],
  );

  /** Shows for a moment what was heard and not sent, because it did not call the Bot. */
  const uncalledTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const showUncalled = useCallback((text: string) => {
    clearTimeout(uncalledTimer.current);
    setHeard(text);
    // Words that are still in the message box matter more.
    setNotice((now) => (now && now !== "cannot_pause" ? now : "not_called"));
    uncalledTimer.current = setTimeout(() => {
      setHeard((now) => (now === text ? undefined : now));
      setNotice((now) => (now === "not_called" ? undefined : now));
    }, UNCALLED_SHOWN_MS);
  }, []);
  useEffect(() => () => clearTimeout(uncalledTimer.current), []);

  /** Carries out a waiting command now: no more speech can follow it. */
  const settle = useCallback(() => {
    const waiting = pending.current;
    pending.current = undefined;
    if (!waiting) return;
    clearTimeout(waiting.timer);
    waiting.run();
  }, []);

  /**
   * The conversation is about to move to another chat, which must not get what was said to this
   * one: a command is carried out here first, and words not sent yet go to `rest`.
   */
  const leave = useCallback(
    (rest: (text: string) => unknown) => {
      settle();
      if (waiting.current) rest(waiting.current.text);
      undo();
      if (open.current) late.current = { count: open.current, rest };
    },
    [settle, undo],
  );

  useEffect(() => {
    const api = window.pibotVoice;
    if (!active || !api || !model) {
      setPhase("off");
      return;
    }
    let live = true;
    open.current = 0;
    begun.current = [];
    late.current = undefined;
    let capture: Capture | undefined;
    let permission: PermissionStatus | undefined;
    const fail = (why: VoiceConversationNotice) => {
      if (!live) return;
      setNotice(why);
      setPhase("off");
      shutdown();
    };
    const shutdown = () => {
      live = false;
      // A command still in its grace period is carried out, not forgotten.
      settle();
      // Nobody is there to take back what was waiting: it is not sent.
      undo();
      if (capture) release(capture);
      capture = undefined;
      if (permission) permission.onchange = null;
      void api.stopListening();
      unhold();
    };

    const off = api.onConversation((event) => {
      if (!live) return;
      const voice = player.current;
      switch (event.type) {
        case "audio":
          voice?.play(event.id, event.samples, event.sampleRate, event.last);
          return;
        case "speak_failed":
          voice?.end(event.id);
          return;
        case "stopped":
          fail(event.reason === "no_model" ? "no_model" : "failed");
          return;
        case "onset":
          open.current++;
          begun.current.push({
            at: performance.now(),
            clear: !voice?.speaking && performance.now() - silent.current > VOICE_TAIL_MS,
            card: latest.current.card?.(),
          });
          if (mutedRef.current) return;
          // More speech right after a command: it was the start of a correction.
          if (pending.current) clearTimeout(pending.current.timer);
          // And after an utterance still waiting: they are still talking, it waits with them.
          if (waiting.current) clearTimeout(waiting.current.timer);
          setPhase("hearing");
          voice?.duck(true);
          if (!held.current) {
            held.current = true;
            holding.current = latest.current.hold();
            clearTimeout(holdTimer.current);
            holdTimer.current = setTimeout(() => {
              setPhase((current) => (current === "hearing" ? "listening" : current));
              voice?.duck(false);
              // Its words are not coming any more.
              open.current = 0;
              begun.current = [];
              late.current = undefined;
              settle();
              unhold();
            }, HOLD_LIMIT_MS);
          }
          return;
        case "heard": {
          open.current = Math.max(0, open.current - 1);
          const start = begun.current.shift();
          const left = late.current;
          if (left && --left.count <= 0) late.current = undefined;
          if (mutedRef.current) {
            setPhase("listening");
            return;
          }
          const botName = latest.current.botName ?? "";
          const nameOnly = latest.current.nameOnly === true && callable(botName);
          const own = event.text.trim();
          // Holding back needs no name and waits for nobody; it also overrules a "continue".
          const halts = (said?: SpokenCommand) => nameOnly && (said === "stop" || said === "pause");
          const clear = !!start?.clear && voiced.current < start.at;
          // Ends the mode as soon as it is said, whichever chat it was said to: no line to wait
          // for, no undo. With others in the room it needs the name, like everything else.
          const goodbye = spokenGoodbye(own, botName);
          // Pi Bot says goodbye too.
          const ours = !!goodbye && !clear && saysGoodbye(goodbye.word, voice?.said() ?? []);
          const answer = goodbye && start?.card && latest.current.answers?.(own, start.card);
          if (goodbye && !ours && !answer && (!nameOnly || addressed(own, botName))) {
            quiet();
            // What was said before it still counts. After a long silence the goodbye may come from a
            // video, like the words before it: those are not sent any earlier for it, but kept.
            const live = inConversation();
            settle();
            const held = waiting.current;
            if (live) sendWaiting();
            else if (forget() && held && !held.command) latest.current.keep(held.text);
            void carryOut("goodbye", own);
            return;
          }
          if (left) {
            const said = goodbye ? undefined : spokenCommand(own, botName);
            const forIt = !nameOnly || halts(said) || addressed(own, botName);
            const words =
              forIt && !ours && !isNoise(own) && (said || !isEcho(own, voice?.said() ?? []));
            voice?.duck(false);
            setPhase("listening");
            // The task it held goes on once a stop has reached it.
            void Promise.resolve(words && left.rest(own)).finally(() => unhold());
            return;
          }
          const kept = pending.current;
          if (kept && own && isNoise(own)) {
            // "Stop … um": the command still counts.
            clearTimeout(kept.timer);
            kept.timer = setTimeout(settle, COMMAND_GRACE_MS);
            voice?.duck(false);
            setPhase("listening");
            return;
          }
          // Words that go on from others belong to the card that was open when those began.
          const card = kept ? kept.card : start?.card;
          const before = halts(spokenCommand(own, botName)) ? undefined : pending.current?.text;
          if (pending.current) clearTimeout(pending.current.timer);
          pending.current = undefined;
          const text = before ? `${before} ${own}` : own;
          const command = goodbye ? undefined : spokenCommand(text, botName);
          const uncalled = nameOnly && !halts(command) && !addressed(text, botName);
          // A lone command is never taken for Pi Bot's own voice: "停下" must work while it is
          // saying a sentence that has the word in it.
          const reply = card ? latest.current.answers?.(text, card) : undefined;
          // "Continue" can wait for silence when it is the name of an option.
          const sure = command && !(command === "resume" && reply === "choose");
          // The options were just read out, so their names are in what was said. From somebody who
          // began after the voice was over they are the answer; during it they may be the voice
          // itself, which must not choose, however the words were recognized.
          const echo =
            ours ||
            (!before &&
              !sure &&
              !(clear && (command || reply)) &&
              (reply === "choose" || reply === "again" || isEcho(text, voice?.said() ?? [])));
          const held = waiting.current;
          const noise = echo || isNoise(text);
          if (noise || uncalled) {
            // A cough, a filler sound, Pi Bot hearing itself, or talk that is not for it: carry on
            // as before.
            if (!noise) showUncalled(text);
            voice?.duck(false);
            setPhase("listening");
            // What was waiting goes on waiting, from the start.
            if (held) wait(held.text, held.command, held.card);
            // A command being carried out lets the task go itself when it is done.
            else if (!carrying.current) {
              const answer = unsaid.current;
              unhold();
              if (answer && !latest.current.running) void speak(answer, true);
            }
            return;
          }
          quiet();
          setNotice(undefined);
          // Lets a paused task act again: outside the conversation it can be taken back like
          // anything else that may come from a video, called by name or not.
          if (command === "resume" && !inConversation()) {
            const all = held ? `${held.text} ${text}` : text;
            setHeard(all);
            wait(all, held ? undefined : command, held ? held.card : card);
            return;
          }
          if (!held && !before && bareAnswer(text) && latest.current.onCard?.(card)) {
            setHeard(text);
            setPhase("listening");
            unhold();
            return;
          }
          if (command) {
            // "取消" after seeing what was heard takes it back, and the task stays held until
            // it is stopped; pausing or going on is about the task, and what was said before
            // it still counts.
            if (command === "stop") forget();
            else sendWaiting();
            setHeard(text);
            setPhase("listening");
            // Among other people the next words may be somebody else's: no waiting for more.
            if (halts(command)) {
              void carryOut(command, text, card);
              return;
            }
            pending.current = {
              text,
              ...(card ? { card } : {}),
              run: () => void carryOut(command, text, card),
              timer: setTimeout(settle, COMMAND_GRACE_MS),
            };
            return;
          }
          // They went on talking: one utterance.
          const all = held ? `${held.text} ${text}` : text;
          if (held) clearTimeout(held.timer);
          waiting.current = undefined;
          setHeard(all);
          if (inConversation() || addressed(all, botName)) {
            setUnsent(undefined);
            void pass(all, true, held ? held.card : card);
          } else wait(all, undefined, held ? held.card : card);
          return;
        }
      }
    });

    void (async () => {
      setNotice(undefined);
      setPhase("starting");
      if ((await api.microphone()) !== "granted") return fail("denied");
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            // Echo cancellation keeps Pi Bot's own voice (played in this window) out of what
            // the listener hears; noise suppression keeps a fan from counting as speech.
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch (error) {
        const name = error instanceof DOMException ? error.name : "";
        return fail(
          name === "NotAllowedError" || name === "SecurityError"
            ? "denied"
            : name === "NotFoundError" || name === "OverconstrainedError"
              ? "no_device"
              : "failed",
        );
      }
      if (!live) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      let context: AudioContext | undefined;
      try {
        context = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE, latencyHint: "interactive" });
      } catch {
        context = new AudioContext({ latencyHint: "interactive" });
      }
      try {
        await context.audioWorklet.addModule(workletUrl);
      } catch {
        for (const track of stream.getTracks()) track.stop();
        void context.close();
        return fail("failed");
      }
      const node = new AudioWorkletNode(context, "pibot-voice-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 1,
        channelCountMode: "explicit",
        processorOptions: { batchMs: BATCH_MS },
      });
      context.createMediaStreamSource(stream).connect(node);
      capture = { stream, context, node };
      if (!live) {
        release(capture);
        return;
      }
      const started = await api.listen(model, latest.current.speaks === true);
      if (!live) return;
      if (!started.ok) return fail(started.reason === "no_model" ? "no_model" : "failed");
      const rate = context.sampleRate;
      node.port.onmessage = (event: MessageEvent) => {
        const data = event.data as { chunk?: Float32Array };
        // Muted: the microphone stays open (no system prompt again) but nothing is sent.
        if (!live || mutedRef.current || !(data.chunk instanceof Float32Array)) return;
        api.hear(resample(data.chunk, rate));
      };
      // An unplugged device or a permission taken back in System Settings ends listening.
      stream.getAudioTracks()[0]?.addEventListener("ended", () => fail("mic_lost"));
      try {
        permission = await navigator.permissions.query({
          name: "microphone" as PermissionName,
        });
        permission.onchange = () => {
          if (permission?.state === "denied") fail("mic_lost");
        };
      } catch {
        // Not every platform reports microphone permission changes; the track still ends.
      }
      setPhase("listening");
    })();

    return () => {
      off();
      shutdown();
      setPhase("off");
    };
  }, [
    active,
    model,
    unhold,
    quiet,
    speak,
    pass,
    carryOut,
    settle,
    undo,
    forget,
    sendWaiting,
    wait,
    inConversation,
    showUncalled,
  ]);

  // Muting while someone was mid-sentence lets the held task go on.
  useEffect(() => {
    if (muted) localStorage.setItem(MUTED_KEY, "1");
    else localStorage.removeItem(MUTED_KEY);
    if (!muted) return;
    settle();
    undo();
    player.current?.duck(false);
    setPhase((current) =>
      current === "hearing" || current === "thinking" ? "listening" : current,
    );
    unhold();
  }, [muted, unhold, settle, undo]);

  return {
    phase,
    muted,
    setMuted,
    notice,
    dismiss: useCallback(() => setNotice(undefined), []),
    speaking,
    heard,
    /** Shown with its undo while it waits to be sent. */
    unsent,
    undo,
    leave,
    /** The Bot finished answering (in text): the conversation goes on from here. */
    answered: useCallback(() => {
      answeredAt.current = performance.now();
    }, []),
    speak,
    quiet,
  };
}
