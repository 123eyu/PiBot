import type { ChatState } from "@pibot/client-core";
import type { VoiceConversationNotice, VoiceConversationState } from "@pibot/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { VOICE_SAMPLE_RATE, type VoiceModelId } from "../../../shared/voice.ts";
import { type ApprovalReply, approvalReply } from "./approval-answer.ts";
import {
  addressed,
  afterStop,
  bare,
  callable,
  calledWith,
  isEcho,
  isNoise,
  misheardHush,
  misheardStop,
  readAloud,
  type SpokenCommand,
  saysGoodbye,
  spokenCommand,
  spokenGoodbye,
} from "./conversation-text.ts";
import { resample } from "./microphone.ts";
import { SpeechQueue } from "./speech-queue.ts";
import { joinSpeech, openTaskList, unfinished } from "./unfinished-speech.ts";
import type { DispatchSpeech } from "./use-dispatch-speech.ts";
import { CONVERSATION_END } from "./use-voice-status.ts";
import workletUrl from "./voice-capture.worklet.ts?worker&url";
import { voiceYes } from "./voice-review.ts";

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
/** An open microphone gives its first piece, silence or not, within this. */
const SOUND_WITHIN_MS = 5_000;
/** That many seconds without a piece of sound: the microphone gives nothing any more. */
const SILENT_TICKS = 5;
/**
 * Pause and continue allow time for a correction. A standalone stop aborts immediately.
 */
const COMMAND_GRACE_MS = 700;
/** Words that stop in the middle of a sentence wait this long for the rest of it. */
const UNFINISHED_MS = 2_500;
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
/** No line that is read out takes this long. */
const READ_LIMIT_MS = 90_000;
/** Muting outlasts a reload of the window, a crash included; turning the mode off ends it. */
export const MUTED_KEY = "pibot.voice.conversation.muted";

const SAMPLES_A_MS = VOICE_SAMPLE_RATE / 1000;
/** About ten seconds of microphone pieces. */
const PIECES_KEPT = 200;

/** Resolves to whether the stop has arrived everywhere it was meant for. */
export type StopTarget = (then?: Started) => Promise<boolean>;
/** What their words had started by a certain moment; `said`: how many had been passed on. */
interface Started {
  said: number;
  choice: { card: string; id: string } | undefined;
}

export interface ConversationHandlers {
  botId?: string | undefined;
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
  /** A draft can still be sent when its chat has no active run. */
  draftPending?: boolean;
  /** Holds the running task at its next step; resolves whether a hold was placed. */
  hold(id: string): Promise<boolean>;
  /**
   * Ends that hold (never a pause the person asked for); `said`: there were words for the task,
   * "unsure": only an "um".
   */
  release(said: boolean | "unsure", id: string, lost: boolean): void;
  /** Taken when speech begins: ends what ran then, and what their words before it started since. */
  stopTarget?(): StopTarget;
  /** Resolves a task reference against the receipts visible when speech began. */
  dispatch?: DispatchSpeech | undefined;
  reviewId?(): number | undefined;
  prepareRoster?(text: string): void;
  resetRoster?(): void;
  /**
   * Carries out a spoken command without asking the model; "goodbye" turns the mode off.
   * `run`: the task that ran when it was said, the only one it is about.
   * "passed_on": it means nothing here ("continue" with nothing paused) and is an ordinary message.
   */
  command(command: SpokenCommand, run?: string): Promise<"done" | "passed_on" | "cannot_pause">;
  /** The task that runs now. */
  run?: string;
  /** How often a task of this chat has been stopped: speech begun before a stop is not sent. */
  stops?(): number;
  started?(): Started;
  /** Whether their own words have ended that task: more of the same speech goes to the new one. */
  tookOver?(run: string | undefined): boolean;
  /** The approval the person had been told about when they began to speak at `at`. */
  asked?(at: number): string | undefined;
  /** What `text` says to that approval, or, without one, to any that is on the screen. */
  replies?(text: string, asked?: string): ApprovalReply | undefined;
  /** Gives that answer; it is checked again there that the card is still the same one. */
  answerApproval?(reply: ApprovalReply, asked: string, track: Track): void;
  /**
   * Prompts for a manual approval or clarifies a choice that was not unambiguous. Only ordinary
   * questions can accept a spoken affirmative, never approvals.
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
  say(
    text: string,
    card: string | undefined,
    run: string | undefined,
    isListening: () => boolean,
  ): Promise<boolean | "unsure">;
  /** Words that will not be sent: they are put where the person can still send them. */
  keep(text: string): void;
  /** A message is on its way: the task it starts is held too while the person speaks on. */
  sending?(): boolean;
  pendingSend?(): ChatState["pendingSend"];
  /**
   * Said while it still listened, but only known now that it is over: a stop still stops what it
   * was said to (`stop`, else `run`), also after a change of chat; anything else is kept like above.
   */
  left(text: string, run?: string, stop?: StopTarget): unknown;
}
type Track = <T>(job: Promise<T>) => Promise<T>;

export interface Caption {
  text: string;
  final: boolean;
}

/** What is open so far; a start that breaks off closes just that. */
interface Capture {
  stream: MediaStream;
  context?: AudioContext;
  node?: AudioWorkletNode;
}

interface Hold {
  id: string;
  lost?: boolean;
  placed: Promise<boolean>;
  /** There were words for its task, or nobody knows what was said. */
  said: boolean | "unsure";
  /** Where the newest speech began that nobody understood (`from` of its onset). */
  doubt?: number;
  /** Its session has ended with nothing left to recognize: no other hold waits for it. */
  spent?: true;
  release: ConversationHandlers["release"];
}
/** The holds of each Bot not given back yet: a session that has ended may still wait for words. */
const open = new Map<string, Set<Hold>>();
/** Gives a hold back. The last one of its Bot lets the task go, and knows of the words of all. */
function letGo(id: string, hold: Hold, placed: boolean) {
  const holds = open.get(id);
  if (!holds?.delete(hold)) return;
  const other = [...holds].find(({ spent }) => !spent);
  if (other) {
    if (hold.lost || hold.doubt !== undefined) other.lost = true;
    if (hold.said && other.said !== true) other.said = hold.said;
    if (placed) other.placed = other.placed.then(() => true);
    return;
  }
  // An ended session that is not over yet may know already that words were lost.
  for (const other of holds) {
    if (other.said && hold.said !== true) hold.said = other.said;
    if (other.lost || other.doubt !== undefined) hold.lost = true;
  }
  if (!holds.size) open.delete(id);
  if (placed)
    hold.release(
      hold.said,
      hold.id,
      !!hold.lost || (hold.said === true && hold.doubt !== undefined),
    );
}

/**
 * What was heard: a whole command, or a stop with other words after it (`next`). The louder retry
 * can stop a task, but cannot give it new work. `lines` is what is being read aloud just now.
 * `stoppable`: there is something to stop, so a word that only sounds like "停" is `meant` as one.
 */
function heardAs(
  { text, again }: { text: string; again?: string | undefined },
  botName: string,
  lines: readonly string[],
  stoppable: (meant: string, said: string) => boolean,
  dispatch?: DispatchSpeech,
) {
  const read = (words: string) => {
    const said = words.trim();
    const meant = misheardStop(said, botName);
    // "停，听。" says it twice.
    const twice = misheardStop(afterStop(said, botName) ?? "", botName);
    const stops = meant && !isEcho(said, lines) && stoppable(meant, said);
    const whole = twice ? "停" : stops ? meant : said;
    const command = spokenCommand(whole, botName);
    const rest = command || dispatch?.(whole)?.protective ? undefined : afterStop(whole, botName);
    const next = rest && !readAloud(whole, rest, lines) ? rest : undefined;
    const named = addressed(whole, botName) || (!!next && addressed(next, botName));
    return { whole, command, next, named };
  };
  if (again && isNoise(text)) {
    const retry = read(again);
    if (retry.command === "stop" || retry.next) return { ...retry, retry: true };
  }
  return { ...read(text), retry: false };
}

/** A correction belongs to the run it interrupted, even while waiting for Undo or an abort. */
function replaced(run: string | undefined, owner: ConversationHandlers) {
  return !!owner.run && owner.run !== run && !owner.tookOver?.(run);
}

let lastSession = 0;
/** Grows across reloads of the window too: the voice process outlives them. */
function nextSession() {
  lastSession = Math.max(Date.now(), lastSession + 1);
  return lastSession;
}

function release(capture: Capture) {
  for (const track of capture.stream.getTracks()) track.stop();
  if (capture.node) {
    capture.node.port.onmessage = null;
    capture.node.disconnect();
  }
  void capture.context?.close().catch(() => {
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
  const [caption, show] = useState<Caption>();
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clearCaption = useCallback(() => {
    clearTimeout(expiry.current);
    show(undefined);
  }, []);
  const latest = useRef(handlers);
  latest.current = handlers;
  /** Those of the last time it listened: a lost connection ends that, and has none to stop with. */
  const heardBy = useRef(handlers);
  if (active) heardBy.current = handlers;
  const player = useRef<SpeechQueue | undefined>(undefined);
  const held = useRef(false);
  const carrying = useRef(0);
  /** A command that may still turn out to start a longer correction. */
  const pending = useRef<
    | {
        text: string;
        command: SpokenCommand;
        stops: number | undefined;
        owner: string | undefined;
        card?: string;
        run(): void;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined
  >(undefined);
  /** Heard outside the conversation: waiting, with its undo, before it is sent. */
  const [unsent, setUnsent] = useState<string>();
  const waiting = useRef<
    | {
        text: string;
        /** Said in the conversation, not perhaps by a video. */
        own?: boolean;
        dispatch?: DispatchSpeech | undefined;
        command?: SpokenCommand;
        /** Where it began, for a command. */
        from?: number | undefined;
        run: string | undefined;
        stops?: number | undefined;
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
  const unsaid = useRef<{ text: string; run?: string } | undefined>(undefined);
  /** The reply that is being said, piece by piece as it is written, and its turn. */
  const replying = useRef<{ id: string; turn: number } | undefined>(undefined);
  /** The task the line that is being said, or made, belongs to. */
  const sayingFor = useRef<string | undefined>(undefined);

  /** When Pi Bot's own voice last began and last fell silent. */
  const voiced = useRef(Number.NEGATIVE_INFINITY);
  const silent = useRef(Number.NEGATIVE_INFINITY);
  /** How each of them began: after Pi Bot's voice was over, and with which choice card open. */
  const begun = useRef<
    {
      from: number;
      at: number;
      clear: boolean;
      duringPlayback: boolean;
      reviewId: number | undefined;
      preview?: boolean;
      card: string | undefined;
      asked: string | undefined;
      stops: number | undefined;
      /** The task that ran then, and whom they could call. */
      run: string | undefined;
      stop: StopTarget | undefined;
      dispatch: DispatchSpeech | undefined;
      send: ChatState["pendingSend"];
      botName: string;
      nameOnly: boolean;
      /** Their task was told to stop before these words: they are a new message after it. */
      halted?: true;
      /** A stop said before these words did not arrive: the task that goes on doesn't get them. */
      unstopped?: true;
      /** Their words are overdue: nothing waits for them any more, but they still count. */
      overdue?: true;
      timer: ReturnType<typeof setTimeout>;
    }[]
  >([]);
  /**
   * When the microphone's samples were taken. Word of an utterance comes late, by the detector and
   * whatever keeps the window busy; counted in samples it is known when it was really said. For
   * each of the last pieces: the time the first sample would have had. The smallest came quickest.
   */
  const taken = useRef<{ count: number; starts: number[] }>({ count: 0, starts: [] });
  /** Somebody is speaking, or what they said is still being recognized. */
  const talking = useCallback(() => begun.current.some(({ overdue }) => !overdue), []);
  /**
   * The holds placed, one a Bot: a release must not overtake its own hold, and goes to the Bot
   * that was held, whichever chat is open by then. `said`: there were words for its task.
   */
  const holding = useRef(new Map<string, Hold>());
  /** Lets the task go on, unless something said is still open: speech, a command, a message. */
  const unhold = useCallback(() => {
    if (talking() || pending.current || waiting.current || carrying.current) return;
    unsaid.current = undefined;
    if (!held.current) return;
    held.current = false;
    for (const [id, h] of holding.current) {
      void h.placed.then((placed) => {
        if (held.current || holding.current.get(id) !== h) return;
        holding.current.delete(id);
        letGo(id, h, placed);
      });
    }
  }, [talking]);
  /** What they were saying is lost, though it may have been a correction: the task is told. */
  const missed = useCallback((from: number) => {
    for (const h of holding.current.values()) {
      h.said = true;
      h.doubt = Math.max(h.doubt ?? -1, from);
    }
  }, []);
  /** The same jobs, for when listening ends meanwhile. */
  const jobs = useRef(new Set<Promise<unknown>>());
  /** The session that listens; 0 without one. */
  const listening = useRef(0);
  /** Something on its way for the person: the task stays held until it is there. */
  const track = useCallback<Track>(
    (job) => {
      carrying.current++;
      jobs.current.add(job);
      return job.finally(() => {
        carrying.current--;
        jobs.current.delete(job);
        unhold();
      });
    },
    [unhold],
  );

  /** Ends what is being said and what waits behind it. */
  const hush = useCallback(() => {
    for (const id of player.current?.stop(turn.current) ?? [])
      void window.pibotVoice?.cancelSpeech(id);
    turn.current++;
  }, []);
  const quiet = useCallback(() => {
    unsaid.current = undefined;
    hush();
  }, [hush]);

  /** Falls silent about tasks that were stopped; what is said about others goes on. */
  const silence = useCallback(
    (runs: readonly string[]) => {
      if (unsaid.current?.run && runs.includes(unsaid.current.run)) unsaid.current = undefined;
      if (!sayingFor.current || !runs.includes(sayingFor.current)) return;
      sayingFor.current = undefined;
      hush();
    },
    [hush],
  );

  /**
   * Speaks a short line; a newer line replaces one still being said. `keep`: if the person is
   * talking it waits, and is said when what was heard turns out to be no words. `run`: the task
   * it is about. `reply`: more of a reply that is being said joins it instead of replacing it.
   */
  const speak = useCallback(async (text: string, keep = false, run?: string, reply?: string) => {
    const api = window.pibotVoice;
    if (!api || !text.trim()) return;
    const joins =
      !!reply && replying.current?.id === reply && replying.current.turn === turn.current;
    const mine = joins ? turn.current : ++turn.current;
    replying.current = reply ? { id: reply, turn: mine } : undefined;
    sayingFor.current = run;
    const result = await api.speak(text);
    if (!result.ok) return;
    const voice = player.current;
    // The person started talking, or a newer line came, while this one was being accepted.
    if (!voice || mine !== turn.current || held.current) {
      void api.cancelSpeech(result.id);
      if (keep && mine === turn.current) {
        const before = joins ? unsaid.current?.text : undefined;
        unsaid.current = { text: before ? `${before} ${text}` : text, ...(run ? { run } : {}) };
      }
      return;
    }
    for (const id of voice.add({ id: result.id, text, turn: mine }).cancel)
      void api.cancelSpeech(id);
  }, []);

  /** Speaks a line and resolves whether the person could hear it to its end. */
  const read = useCallback(async (text: string, run?: string): Promise<boolean> => {
    const api = window.pibotVoice;
    if (!api || held.current) return false;
    const mine = ++turn.current;
    replying.current = undefined;
    sayingFor.current = run;
    const result = await api.speak(text);
    if (!result.ok) return false;
    const voice = player.current;
    if (!voice || mine !== turn.current || held.current) {
      void api.cancelSpeech(result.id);
      return false;
    }
    return new Promise((resolve) => {
      // Sound output that has gone away never reports an end.
      const timer = setTimeout(() => resolve(false), READ_LIMIT_MS);
      const ended = (whole: boolean) => {
        clearTimeout(timer);
        resolve(whole);
      };
      const { accepted, cancel } = voice.add({ id: result.id, text, turn: mine, ended });
      for (const id of cancel) void api.cancelSpeech(id);
      if (!accepted) ended(false);
    });
  }, []);

  useEffect(() => {
    const voice = new SpeechQueue((talking) => {
      const now = performance.now();
      if (!talking) answeredAt.current = now;
      else clearCaption();
      (talking ? voiced : silent).current = now;
      setSpeaking(talking);
    });
    player.current = voice;
    return () => {
      quiet();
      voice.dispose();
      if (player.current === voice) player.current = undefined;
    };
  }, [quiet, clearCaption]);

  /** Words can wait with Undo while the stop travels, but must never overtake it. */
  const stopping = useRef<Promise<boolean> | undefined>(undefined);
  const stopsSaid = useRef(0);
  const waitAgain = useRef<typeof wait>(() => {});
  /** Passes text on; the steer is queued for the next step, which the released hold lets run. */
  const pass = useCallback(
    async (
      text: string,
      said = true,
      card?: string,
      owner = latest.current,
      run?: string,
      dispatch?: DispatchSpeech,
    ) => {
      if (stopping.current) {
        const at = listening.current;
        const count = stopsSaid.current;
        const stops = owner.stops?.();
        carrying.current++;
        const arrived = await stopping.current;
        carrying.current--;
        // A task that could not be stopped goes on: these words were not meant for it.
        if (
          !arrived ||
          at !== listening.current ||
          count !== stopsSaid.current ||
          stops !== owner.stops?.() ||
          replaced(run, latest.current)
        ) {
          owner.keep(text);
          setNotice((now) => now ?? "not_sent");
          unhold();
          return;
        }
        // They began to speak while the stop travelled: it may correct these words.
        if (talking()) {
          const later = waiting.current;
          const all = later && !later.command ? joinSpeech(text, later.text) : text;
          waitAgain.current(all, undefined, card, true, stops, run, undefined, dispatch);
          return;
        }
      }
      // Words still on their way when the microphone closed do not bring the display back.
      setPhase((current) => (current === "off" || current === "starting" ? current : "thinking"));
      spokeAt.current = performance.now();
      const session = listening.current;
      const directive = dispatch?.(text);
      if (directive) {
        const count = owner.stops?.();
        const at = turn.current;
        const current = () =>
          !!session &&
          listening.current === session &&
          latest.current.stops?.() === count &&
          !replaced(run, latest.current) &&
          (directive.protective || (at === turn.current && !talking()));
        const report = await track(directive.run(current));
        if (session && listening.current === session && at === turn.current && !talking()) {
          setHeard(report);
          if (latest.current.speaks) void speak(report);
        }
        setPhase((state) => (state === "thinking" ? "listening" : state));
        return;
      }
      const h = holding.current.get(owner.botId ?? "");
      if (h && said) h.said = true;
      const sent = await track(
        owner
          .say(text, card, run, () => session !== 0 && listening.current === session)
          .catch(() => false)
          .then((result) => {
            // Record refusal before track releases the last hold.
            if (h && said && result !== true) h.lost = true;
            return result;
          }),
      );
      if (sent !== true) setNotice(sent ? "maybe_sent" : "not_sent");
      setPhase((current) => (current === "thinking" ? "listening" : current));
    },
    [track, unhold, talking, speak],
  );

  const carryOut = useCallback(
    async (
      command: SpokenCommand,
      text: string,
      card?: string,
      run?: string,
      from = 0,
      stop?: StopTarget,
    ) => {
      spokeAt.current = performance.now();
      carrying.current++;
      const owner = latest.current;
      const at = listening.current;
      if (command === "stop") stopsSaid.current++;
      const serial = stopsSaid.current;
      const stops = owner.stops?.();
      // "Go on" also settles what was not understood before it, never what came after.
      if (command === "resume")
        for (const h of holding.current.values()) {
          if ((h.doubt ?? -1) >= from) continue;
          h.said = false;
          delete h.doubt;
        }
      let arrived = true;
      let failed = false;
      const done = (
        command === "stop" && stop
          ? stop().then((all) => {
              arrived = all;
              return "done" as const;
            })
          : owner.command(command, run)
      ).catch(() => {
        arrived = false;
        failed = true;
        return "done" as const;
      });
      jobs.current.add(done);
      // Whoever is speaking already began after these words: what they say comes after the stop.
      if (command === "stop")
        for (const item of begun.current) {
          item.stops = owner.stops?.();
          if (item.run !== run) continue;
          item.halted = true;
          item.send = undefined;
        }
      const outcome = await done;
      carrying.current--;
      jobs.current.delete(done);
      if (outcome === "passed_on" && (serial !== stopsSaid.current || stops !== owner.stops?.())) {
        unhold();
        return arrived;
      }
      // Over meanwhile: nothing more is sent.
      if (outcome === "passed_on" && listening.current !== at) {
        void owner.left(text, run);
        return arrived;
      }
      if (outcome === "passed_on") {
        await pass(text, command === "unclear", card, owner, run);
        return arrived;
      }
      if (outcome === "cannot_pause") setNotice("cannot_pause");
      if (failed && (command === "pause" || command === "unclear")) {
        // The task goes on although they told it to wait: it must read that first, and they know.
        for (const h of holding.current.values()) h.lost = true;
        setNotice("not_paused");
      }
      unhold();
      return arrived;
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
    if (held.stops !== latest.current.stops?.() || replaced(held.run, latest.current)) {
      // Stopped meanwhile: neither a "continue" nor an instruction from before it counts.
      if (!held.command) {
        latest.current.keep(held.text);
        setNotice("not_sent");
      }
      unhold();
      return;
    }
    if (held.command) void carryOut(held.command, held.text, held.card, held.run, held.from);
    else void pass(held.text, true, held.card, latest.current, held.run, held.dispatch);
  }, [pass, carryOut, unhold]);

  /**
   * Shows an utterance with its undo; it is sent when the wait passes untouched. `own`: said in the
   * conversation, so it waits only for the rest of the sentence or for a sound begun since.
   */
  const wait = useCallback(
    (
      text: string,
      command?: SpokenCommand,
      card?: string,
      own = false,
      stops?: number,
      run?: string,
      from?: number,
      dispatch?: DispatchSpeech,
    ) => {
      if (waiting.current) clearTimeout(waiting.current.timer);
      const ms =
        !card && (dispatch?.(text)?.fragment || openTaskList(text))
          ? UNFINISHED_MS
          : !own
            ? HEARD_WAIT_MS
            : dispatch?.(text)?.resumes
              ? COMMAND_GRACE_MS
              : unfinished(text)
                ? UNFINISHED_MS
                : 0;
      waiting.current = {
        text,
        own,
        dispatch,
        stops,
        ...(command ? { command } : {}),
        run,
        ...(command ? { from } : {}),
        ...(card ? { card } : {}),
        timer: setTimeout(() => {
          if (!talking()) sendWaiting();
        }, ms),
      };
      setUnsent(text);
      setPhase(talking() ? "hearing" : "listening");
    },
    [sendWaiting, talking],
  );
  waitAgain.current = wait;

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
    // Stopped since, or more was said that nobody understood: nothing goes on because of it.
    const old =
      waiting.stops !== latest.current.stops?.() || replaced(waiting.owner, latest.current);
    const more = waiting.command === "resume" && begun.current.length > 0;
    if ((old && waiting.command !== "pause") || more) unhold();
    else waiting.run();
  }, [unhold]);
  /** How long a command that lets things go on can still turn into a longer instruction. */
  const grace = useCallback(
    () =>
      setTimeout(() => {
        if (!talking()) settle();
      }, COMMAND_GRACE_MS),
    [settle, talking],
  );

  // Its own voice goes on while the microphone is muted.
  useEffect(
    () =>
      window.pibotVoice?.onConversation((event) => {
        if (event.type === "audio")
          player.current?.play(event.id, event.samples, event.sampleRate, event.last);
        else if (event.type === "speak_failed") player.current?.end(event.id);
      }),
    [],
  );

  /** Ends the session that listens at once, not when the window has been drawn again. */
  const close = useRef<() => void>(() => {});
  /** Manual and spoken mute close the very same capture. Only a manual action opens a new one. */
  const mute = useCallback((on: boolean) => {
    if (on) close.current();
    setMuted(on);
  }, []);
  useEffect(() => {
    const api = window.pibotVoice;
    if (!active || muted || !api || !model) {
      setPhase("off");
      return;
    }
    let live = true;
    /** The listener runs, so it says when the last words have come. */
    let ready = false;
    const session = nextSession();
    listening.current = session;
    taken.current = { count: 0, starts: [] };
    let capture: Capture | undefined;
    let permission: PermissionStatus | undefined;
    const fail = (why: VoiceConversationNotice) => {
      if (!live) return;
      setNotice(why);
      setPhase("off");
      shutdown();
    };
    // What is still on its way when the session ends is for this chat alone, whatever comes next.
    let soundless: ReturnType<typeof setTimeout> | undefined;
    let tick: ReturnType<typeof setInterval> | undefined;
    let last = heardBy.current;
    let entries: typeof begun.current = [];
    let holds: [string, Hold][] = [];
    const ways: unknown[] = [];
    let limit: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    /** Nobody knows what was said, or it did not reach the task: no step goes on as planned. */
    const lost = () => {
      for (const [, hold] of holds) hold.lost = true;
    };
    const left = (text: string, run?: string, stop?: StopTarget) => {
      lost();
      ways.push(Promise.resolve(last.left(text, run, stop)).catch(() => setNotice("failed")));
      // A stop does arrive; and why the microphone closed is the more useful thing to know.
      if (spokenCommand(text, last.botName ?? "") !== "stop") setNotice((now) => now ?? "not_sent");
    };
    /** For words whose beginning was not told any more before the microphone closed. */
    let unheard: StopTarget | undefined;
    const lateWords = (from: number, event: { text: string; again?: string | undefined }) => {
      const start = entries.find((item) => item.from === from);
      entries = entries.filter((item) => item !== start);
      const botName = start?.botName ?? last.botName ?? "";
      const lines = player.current?.said() ?? [];
      const {
        whole,
        command: said,
        next,
        named,
        retry,
      } = heardAs(
        event,
        botName,
        lines,
        (meant) => meant === "停" && !!(start ? start.run || start.send || start.asked : last.run),
      );
      const own = next ?? whole;
      const stop = start ? start.stop : unheard;
      if (!own) return lost();
      if (isNoise(own)) for (const [, hold] of holds) hold.said ||= "unsure";
      const nameOnly = start?.nameOnly ?? (last.nameOnly === true && callable(botName));
      if (next) {
        // The old chat understands a standalone stop. The rest can only become a draft there.
        left("stop", start ? start.run : last.run, stop);
        if (retry || isEcho(whole, lines) || isEcho(next, lines)) return;
      }
      const forIt = !nameOnly || said === "stop" || said === "pause" || said === "hush" || named;
      // A late mute belongs to the closed session, never to a new one or to the draft.
      if (!forIt || said === "mute" || isNoise(own) || spokenGoodbye(own, botName)) return;
      if (said || isEcho(own, player.current?.said() ?? []) !== "all")
        left(own, start ? start.run : last.run, stop);
    };
    const over = () => {
      if (done) return;
      done = true;
      off();
      clearTimeout(limit);
      if (entries.length) lost();
      // The task goes on only once a stop has reached it.
      void Promise.allSettled(ways).then(async () => {
        for (const [id, hold] of holds) letGo(id, hold, await hold.placed);
      });
    };
    const shutdown = () => {
      if (!live) return;
      live = false;
      // Close before draft or hold callbacks, even if one of them throws.
      window.removeEventListener(CONVERSATION_END, shutdown);
      if (capture) release(capture);
      capture = undefined;
      listening.current = 0;
      stopping.current = undefined;
      last = heardBy.current;
      entries = begun.current;
      begun.current = [];
      // Their words may be recognised late, but were said before anything started from now on.
      const then = last.started?.();
      for (const item of entries) {
        const { stop } = item;
        if (stop && then) item.stop = () => stop(then);
      }
      const target = last.stopTarget?.();
      if (target) unheard = () => target(then);
      clearCaption();
      for (const item of entries) clearTimeout(item.timer);
      holds = [...holding.current];
      if (entries.some((item) => item.overdue)) lost();
      if (entries.every(({ overdue }) => overdue)) for (const [, hold] of holds) hold.spent = true;
      holding.current.clear();
      held.current = false;
      ways.push(...jobs.current);
      unsaid.current = undefined;
      player.current?.duck(false);
      // In its grace period, or waiting for the rest of a sentence. What may come from a video and
      // still waited for its undo is not kept.
      const command = pending.current;
      const words = waiting.current;
      pending.current = undefined;
      forget();
      if (command) {
        clearTimeout(command.timer);
        left(command.text, command.owner);
      }
      if (words?.own) left(words.text, words.run);
      if (permission) permission.onchange = null;
      clearTimeout(soundless);
      clearInterval(tick);
      void api.stopListening();
      if (!ready) return over();
      limit = setTimeout(() => {
        lost();
        over();
      }, HOLD_LIMIT_MS);
    };
    close.current = shutdown;
    window.addEventListener(CONVERSATION_END, shutdown);

    const display = (start: (typeof begun.current)[number], raw: string, final: boolean) => {
      if (start.overdue || start !== begun.current.at(-1)) return;
      const text = raw.trim();
      const voice = player.current;
      // Nothing while Pi Bot speaks or has only just stopped, and nothing that is an echo of
      // what it said.
      if (
        !start.clear ||
        voiced.current >= start.at ||
        voice?.speaking ||
        // Only shown, never acted on: a rare wrong word does no harm.
        isEcho(text, voice?.said() ?? []) ||
        isNoise(text) ||
        start.botName !== (latest.current.botName ?? "") ||
        ((start.nameOnly || (latest.current.nameOnly && callable(start.botName))) &&
          !addressed(text, start.botName))
      ) {
        clearCaption();
        return;
      }
      const visible = text.slice(0, 120);
      if (final) {
        show({ text: visible, final: true });
        expiry.current = setTimeout(clearCaption, HEARD_WAIT_MS);
      } else {
        start.preview = true;
        latest.current.prepareRoster?.(text);
        show({ text: visible, final: false });
      }
    };

    /** What is said after a stop waits for it, and is kept when the stop did not arrive. */
    const stopFirst = (stopped: Promise<boolean>) => {
      stopping.current = stopped;
      void stopped.then((arrived) => {
        // A later stop answers for what was said after it.
        if (stopping.current !== stopped) return;
        stopping.current = undefined;
        if (arrived) return;
        // The task goes on: what waits to be sent was meant for after its end.
        for (const item of begun.current) item.unstopped = true;
        const words = waiting.current;
        if (!words || words.command) return;
        forget();
        latest.current.keep(words.text);
        setNotice("not_sent");
        unhold();
      });
    };

    const off = api.onConversation((event) => {
      if (!("session" in event) || event.session !== session) return;
      if (!live) {
        if (event.type === "heard") lateWords(event.from, event);
        // One utterance failed; a stop said after it is still to come.
        else if (event.type === "stopped" && event.more) lost();
        else if (event.type !== "onset" && event.type !== "preview") over();
        return;
      }
      const voice = player.current;
      switch (event.type) {
        case "stopped":
          fail(event.reason === "no_model" ? "no_model" : "failed");
          // One utterance failed; what was said after it is still recognized.
          if (!event.more) over();
          return;
        case "onset": {
          if (begun.current.some((item) => item.from === event.from)) return;
          latest.current.resetRoster?.();
          const { starts } = taken.current;
          const at = starts.length
            ? Math.min(performance.now(), Math.min(...starts) + event.from / SAMPLES_A_MS)
            : Number.NEGATIVE_INFINITY;
          clearCaption();
          begun.current.push({
            from: event.from,
            at,
            clear: !voice?.speaking && at - silent.current > VOICE_TAIL_MS,
            // Detector pre-roll can put the first sample before playback even if
            // the person interrupted the first syllable. Remember what was playing now.
            duringPlayback: !!voice?.speaking,
            reviewId: latest.current.reviewId?.(),
            card: latest.current.card?.(),
            asked: latest.current.asked?.(at),
            stops: latest.current.stops?.(),
            run: latest.current.run,
            stop: latest.current.stopTarget?.(),
            dispatch: latest.current.dispatch,
            // Recognition can finish after the receipt and even after another send has begun.
            send: latest.current.run ? undefined : latest.current.pendingSend?.(),
            botName: latest.current.botName ?? "",
            nameOnly: latest.current.nameOnly === true && callable(latest.current.botName ?? ""),
            timer: setTimeout(() => {
              const late = begun.current.find((item) => item.from === event.from);
              if (late) late.overdue = true;
              if (late?.preview && late === begun.current.at(-1)) clearCaption();
              missed(event.from);
              if (talking()) return;
              voice?.duck(false);
              setPhase((p) => (p === "hearing" ? "listening" : p));
              settle();
              // More was said to it that never came: the person decides.
              if (waiting.current && !waiting.current.command)
                latest.current.keep(waiting.current.text);
              undo();
              unhold();
            }, HOLD_LIMIT_MS),
          });
          // More speech right after a command: it was the start of a correction.
          if (pending.current) clearTimeout(pending.current.timer);
          // And after an utterance still waiting: they are still talking, it waits with them.
          if (waiting.current) clearTimeout(waiting.current.timer);
          setPhase("hearing");
          voice?.duck(true);
          held.current = true;
          const owner = latest.current;
          const id = owner.botId;
          if (id && (owner.running || owner.draftPending || owner.sending?.())) {
            const h = holding.current.get(id);
            const others = open.get(id);
            const token =
              h?.id ?? [...(others ?? [])].find((item) => !item.spent)?.id ?? crypto.randomUUID();
            const placed = owner.hold(token);
            // Asked for again, it lasts as long as they talk.
            if (h) h.placed = Promise.all([h.placed, placed]).then((all) => all.includes(true));
            else {
              const first: Hold = { id: token, placed, said: false, release: owner.release };
              holding.current.set(id, first);
              if (others) others.add(first);
              else open.set(id, new Set([first]));
            }
          }
          return;
        }
        case "preview": {
          const start = begun.current.at(-1);
          if (start?.from !== event.from) return;
          if (event.text) display(start, event.text, false);
          else clearCaption();
          return;
        }
        case "heard": {
          const start = begun.current.find((item) => item.from === event.from);
          if (!start) return;
          if (start.preview) display(start, event.text, true);
          clearTimeout(start.timer);
          begun.current = begun.current.filter((item) => item !== start);
          start.run ??= start.send?.runId;
          const { botName, nameOnly } = start;
          const clear = start.clear && voiced.current < start.at;
          const lines = clear ? [] : (voice?.said() ?? []);
          const owner = latest.current;
          const { whole, next, named, retry } = heardAs(
            event,
            botName,
            lines,
            (meant, said) => {
              const reading = !start.clear || !!voice?.speaking;
              // At a question it may be the answer.
              if (start.card) return reading && owner.answers?.(said, start.card) !== "choose";
              const task = start.run || start.send;
              // "把文件发给 … 婷婷" goes on with a sentence, and may answer what was just asked.
              if (said.includes("婷")) return !!task && !waiting.current;
              // Only what was there as they began to speak: a later task isn't meant.
              if (task) return true;
              return !!(
                reading ||
                start.asked ||
                start.unstopped ||
                owner.draftPending ||
                owner.sending?.() ||
                carrying.current ||
                pending.current ||
                (meant === "停" && waiting.current && !waiting.current.own)
              );
            },
            start.dispatch,
          );
          const own = next ?? whole;
          // "Continue" is never for a task that was just stopped.
          if (start.halted && spokenCommand(own, botName) === "resume") start.run = undefined;
          // Nothing to stop, and hardly a request either: shown, not sent. "婷婷" may be an answer.
          if (
            !start.card &&
            !next &&
            !waiting.current &&
            !pending.current &&
            !(calledWith(own, botName) ?? own).includes("婷") &&
            misheardStop(own, botName)
          ) {
            setHeard(own);
            setNotice("not_sure");
            voice?.duck(false);
            setPhase("listening");
            unhold();
            return;
          }
          const stale = replaced(start.run, owner) || start.stops !== owner.stops?.();
          // Both stopping and falling silent can reopen the conversation window.
          const liveBeforeStop = next && inConversation();
          if (next) {
            if (pending.current) clearTimeout(pending.current.timer);
            pending.current = undefined;
            forget();
            quiet();
            setPhase("listening");
            setHeard(next);
            stopFirst(carryOut("stop", whole, undefined, start.run, start.from, start.stop));
            if (retry || isNoise(next) || isEcho(whole, lines) || isEcho(next, lines)) {
              setNotice("not_sure");
              return;
            }
            if (stale) {
              if (nameOnly && !named) return showUncalled(next);
              owner.keep(next);
              setNotice("not_sent");
              return;
            }
          }
          const refuses = !!start.asked && owner.replies?.(own, start.asked) === "no";
          const words = !!own && !isNoise(own) && !spokenCommand(own, botName);
          if (start.unstopped && !next && words && !refuses) {
            if (nameOnly && !named) showUncalled(own);
            else {
              owner.keep(own);
              setNotice("not_sent");
            }
            unhold();
            return;
          }
          // A sound taken for speech, but no words in it: it may have been a "stop". The task doesn't
          // act again before the person says something, types or lets it go on.
          if (!own) {
            missed(start.from);
            // It came after a "continue" that has not been carried out yet, and may take it back.
            if (pending.current?.command === "resume") {
              clearTimeout(pending.current.timer);
              pending.current = undefined;
            }
            const awaiting = waiting.current;
            if (awaiting?.command === "resume" || awaiting?.dispatch?.(awaiting.text)?.resumes)
              forget();
          }
          // "Um" is mostly agreement: only what cannot be taken back waits for a word.
          else if (isNoise(own))
            for (const h of holding.current.values()) {
              h.said ||= "unsure";
              h.doubt = Math.max(h.doubt ?? -1, start.from);
            }
          // Holding back needs no name and waits for nobody; it also overrules a "continue".
          const halts = (said?: SpokenCommand) =>
            nameOnly && (said === "stop" || said === "pause" || said === "hush");
          // Ends the mode as soon as it is said, whichever chat it was said to: no line to wait
          // for, no undo. With others in the room it needs the name, like everything else.
          const goodbye = spokenGoodbye(own, botName);
          // Pi Bot says goodbye too.
          const ours = !!goodbye && !clear && saysGoodbye(goodbye.word, voice?.said() ?? []);
          const answer = goodbye && start?.card && latest.current.answers?.(own, start.card);
          if (goodbye && !ours && !answer && (!nameOnly || named)) {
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
          const kept = pending.current;
          const called = !nameOnly || named;
          // After a stop nothing answers what was open before it, but for a clear no.
          const to = !own || isNoise(own) || (next && !refuses) ? undefined : start.asked;
          const reply = to && latest.current.replies?.(own, to);
          // Right after "pause" only a no is still an answer.
          const said = kept && reply !== "no" ? undefined : reply;
          // A no counts at any time and needs no name, as long as it is not Pi Bot's own voice.
          const answers =
            said === "no"
              ? clear || isEcho(own, voice?.said() ?? []) !== "all"
              : said && clear && called && !waiting.current;
          if (to && said && answers) {
            quiet();
            setNotice(undefined);
            setHeard(own);
            setPhase("listening");
            spokeAt.current = performance.now();
            // What waits to be sent has nothing to do with the card: it goes on waiting.
            if (waiting.current) {
              const { text, command, card, own, stops, run, from } = waiting.current;
              wait(text, command, card, own, stops, run, from, waiting.current.dispatch);
            }
            if (kept) kept.timer = grace();
            latest.current.answerApproval?.(said, to, track);
            unhold();
            return;
          }
          if (kept && isNoise(own)) {
            // "Stop … um": the command still counts.
            clearTimeout(kept.timer);
            kept.timer = grace();
            voice?.duck(false);
            setPhase("listening");
            return;
          }
          // Words that go on from others belong to the card that was open when those began.
          if (kept && kept.owner !== start.run) {
            clearTimeout(kept.timer);
            pending.current = undefined;
          }
          const card = next ? undefined : pending.current ? pending.current.card : start.card;
          const single = spokenCommand(own, botName);
          const before =
            single === "stop" || single === "mute" || halts(single)
              ? undefined
              : pending.current?.text;
          if (pending.current) clearTimeout(pending.current.timer);
          pending.current = undefined;
          const text = before ? `${before} ${own}` : own;
          // A scoped stop must never be widened into a stop of Pi and all its descendants.
          const scope = waiting.current ? waiting.current.dispatch : start.dispatch;
          const fragment = waiting.current;
          // Bind a split correction to the batch captured at the first syllable.
          // Never widen "第二项。停。" or send "继续" to the parent conversation.
          const combined =
            fragment && !fragment.card && !card && !start.asked && scope?.(fragment.text)?.fragment
              ? scope(joinSpeech(fragment.text, text))
              : undefined;
          const directed = combined ?? start.dispatch?.(text);
          const hush =
            !start.card &&
            !start.asked &&
            !before &&
            !next &&
            misheardHush(text, start.at, voiced.current, silent.current, start.duringPlayback);
          const asks =
            goodbye || directed ? undefined : hush ? "hush" : spokenCommand(text, botName);
          const choice = card ? latest.current.answers?.(text, card) : undefined;
          // "取消" can name a visible choice. It must still stop a live task or undo a pending
          // message, and a real "停" is never an option even if a card uses that name.
          const cancelChoice =
            asks === "stop" &&
            choice === "choose" &&
            !start.asked &&
            !start.run &&
            !start.send &&
            !waiting.current &&
            !kept &&
            /^(?:取消|cancel)$/.test(calledWith(text, botName) ?? bare(text));
          // Beside an open card "不用了" is about the card.
          const command = (asks === "unclear" && card) || cancelChoice ? undefined : asks;
          const uncalled =
            nameOnly &&
            command !== "mute" &&
            !directed?.protective &&
            !halts(command) &&
            !(next ? named : addressed(text, botName));
          // A lone command is never taken for Pi Bot's own voice: "停下" must work while it is
          // saying a sentence that has the word in it.
          // "Continue" can wait for silence when it is the name of an option.
          const sure =
            command &&
            command !== "hush" &&
            command !== "mute" &&
            command !== "unclear" &&
            // "Continue" lets a held task act: Pi Bot's own voice must not say it to itself.
            !(command === "resume" && (choice === "choose" || !clear));
          // The options were just read out, so their names are in what was said. From somebody who
          // began after the voice was over they are the answer; during it they may be the voice
          // itself, which must not choose or say "continue", however the words were recognized.
          const heardBack = !before && !sure && !clear && isEcho(text, voice?.said() ?? []);
          const echo =
            ours ||
            !!heardBack ||
            (!before &&
              !sure &&
              !clear &&
              (((command === "resume" || directed?.resumes) && !!voice?.said().length) ||
                choice === "choose" ||
                choice === "again"));
          const held = waiting.current;
          // A confirmation must start after this exact proposal was presented.
          const review = latest.current.reviewId?.();
          const noise =
            echo ||
            isNoise(text) ||
            ((review !== undefined || start.reviewId !== undefined) &&
              voiceYes(text) &&
              (!clear || review !== start.reviewId || !review));
          if (noise || uncalled) {
            // A cough, a filler sound, Pi Bot hearing itself, or talk that is not for it: carry on
            // as before.
            if (!noise) showUncalled(text);
            // Perhaps theirs after all, and a "don't": not sent, but what cannot be taken back waits
            // for a word. The rest of the reply stays unsaid, or the second try would drown too.
            else if (heardBack === "part" && !ours) {
              quiet();
              void latest.current.command("hush").catch(() => {});
              setHeard(text);
              setNotice("not_sure");
              for (const h of holding.current.values()) {
                h.said ||= "unsure";
                h.doubt = Math.max(h.doubt ?? -1, start.from);
              }
            }
            voice?.duck(false);
            setPhase("listening");
            // What was waiting goes on waiting, from the start.
            if (held)
              wait(
                held.text,
                held.command,
                held.card,
                held.own,
                held.stops,
                held.run,
                held.from,
                held.dispatch,
              );
            // A command being carried out lets the task go itself when it is done.
            else if (!carrying.current) {
              const answer = unsaid.current;
              unhold();
              if (answer && !talking() && !latest.current.running)
                void speak(answer.text, true, answer.run);
            }
            return;
          }
          if (command === "mute") {
            // Never flush a pending Undo or answer a card to mute. Keep the Bot's audio playing.
            mute(true);
            setHeard(text);
            return;
          }
          // Begun before the task was stopped by hand or from elsewhere: not sent any more. Nor is
          // it said to the task that has taken the place of the one they were speaking to.
          const acts = !command || command === "resume" || command === "unclear";
          if (acts && (stale || (held && replaced(held.run, owner)))) {
            forget();
            if (!command || held) latest.current.keep(held ? joinSpeech(held.text, text) : text);
            setHeard(text);
            setNotice("not_sent");
            voice?.duck(false);
            setPhase("listening");
            unhold();
            return;
          }
          quiet();
          setNotice(undefined);
          if (directed?.protective) {
            // Preserve an unrelated unsent message without silently sending it ahead of a stop.
            if (held && combined) {
              forget();
              const scoped = joinSpeech(held.text, text);
              setHeard(scoped);
              void pass(scoped, true, card, owner, held.run, scope);
              return;
            }
            if (held && forget() && !held.command) owner.keep(held.text);
            setHeard(text);
            void pass(text, true, card, owner, start.run, start.dispatch);
            return;
          }
          // Lets a paused task act again: outside the conversation it can be taken back like
          // anything else that may come from a video, called by name or not.
          if (
            (command === "resume" || directed?.resumes) &&
            !(next ? liveBeforeStop : inConversation())
          ) {
            const all = held ? joinSpeech(held.text, text) : text;
            setHeard(all);
            wait(
              all,
              held ? undefined : command,
              held ? held.card : card,
              false,
              next ? owner.stops?.() : start.stops,
              start.run,
              start.from,
              scope,
            );
            return;
          }
          if (
            !held &&
            !before &&
            // A permission can appear before its spoken description is ready. Never forward an
            // answer to that prompt as a new command, or transfer it to a different question.
            (latest.current.replies?.(text) ||
              (choice !== "choose" && approvalReply(text, botName))) &&
            (latest.current.onCard?.(card) || start.asked)
          ) {
            setHeard(text);
            setPhase("listening");
            unhold();
            return;
          }
          if (command) {
            // "取消" after seeing what was heard takes it back, and the task stays held until
            // it is stopped; pausing or going on is about the task, and what was said before
            // it still counts.
            const run = start.run;
            if (command === "stop") forget();
            else sendWaiting();
            setHeard(text);
            setPhase("listening");
            // Among other people the next words may be somebody else's: no waiting for more.
            if (command === "stop" || command === "hush" || halts(command)) {
              const done = carryOut(command, text, card, run, start.from, start.stop);
              if (command === "stop") stopFirst(done);
              return;
            }
            pending.current = {
              text,
              command,
              owner: start.run,
              stops: start.stops,
              ...(card ? { card } : {}),
              run: () => void carryOut(command, text, card, run, start.from),
              timer: grace(),
            };
            return;
          }
          // They went on talking: one utterance.
          const all = held ? joinSpeech(held.text, text) : text;
          if (held) clearTimeout(held.timer);
          waiting.current = undefined;
          setHeard(all);
          const from = held ? held.card : card;
          // Their own stop comes before these words, so it doesn't count against them.
          const stops = next ? owner.stops?.() : start.stops;
          // Joining more speech must not turn a pending Undo into an immediate send.
          const direct = next
            ? liveBeforeStop || named
            : (held?.own ?? inConversation()) || addressed(all, botName);
          if (!direct) {
            wait(all, undefined, from, false, stops, start.run, undefined, scope);
          } else if (
            talking() ||
            scope?.(all)?.resumes ||
            (!card && (scope?.(all)?.fragment || unfinished(all) || openTaskList(all)))
          ) {
            // More is being said, or this cannot be all of it: a correction must not come too late.
            wait(all, undefined, from, true, stops, start.run, undefined, scope);
          } else {
            setUnsent(undefined);
            void pass(all, true, from, latest.current, start.run, scope);
          }
          return;
        }
      }
    });

    void (async () => {
      setNotice(undefined);
      setPhase("starting");
      const allowed = await api.microphone();
      // Switched off while the system was asking: the microphone is not opened any more.
      if (!live) return;
      if (allowed !== "granted") return fail("denied");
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
      const held: Capture = { stream };
      capture = held;
      // The flow watchdog below only starts after both the worklet and main have answered.
      soundless = setTimeout(() => fail("failed"), HOLD_LIMIT_MS);
      // An unplugged device or a permission taken back in System Settings ends listening, also
      // while it is still starting.
      const track = stream.getAudioTracks()[0];
      track?.addEventListener("ended", () => fail("mic_lost"));
      if (track?.readyState === "ended") return fail("mic_lost");
      let context: AudioContext;
      try {
        context = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE, latencyHint: "interactive" });
      } catch {
        context = new AudioContext({ latencyHint: "interactive" });
      }
      held.context = context;
      await context.audioWorklet.addModule(workletUrl);
      if (!live) return;
      const node = new AudioWorkletNode(context, "pibot-voice-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 1,
        channelCountMode: "explicit",
        processorOptions: { batchMs: BATCH_MS },
      });
      held.node = node;
      node.onprocessorerror = () => fail("failed");
      context.createMediaStreamSource(stream).connect(node);
      // Taken from the first piece on: they may speak before the listener is there.
      const early: Float32Array[] = [];
      /** Pieces come in: an open microphone alone does not mean that anything is heard. */
      let flows = false;
      let missing = 0;
      const rate = context.sampleRate;
      node.port.onmessage = (event: MessageEvent) => {
        const data = event.data as { chunk?: Float32Array };
        if (!live || !(data.chunk instanceof Float32Array)) return;
        if (!flows && ready) setPhase("listening");
        flows = true;
        missing = 0;
        const samples = resample(data.chunk, rate);
        const { starts } = taken.current;
        taken.current.count += samples.length;
        starts.push(performance.now() - taken.current.count / SAMPLES_A_MS);
        if (starts.length > PIECES_KEPT) starts.shift();
        if (ready) api.hear(samples);
        else early.push(samples);
      };
      const started = await api.listen(session, model, latest.current.speaks === true);
      if (!live) return;
      if (!started.ok) return fail(started.reason === "no_model" ? "no_model" : "failed");
      for (const piece of early.splice(0)) api.hear(piece);
      clearTimeout(soundless);
      ready = true;
      // Ticks and not the clock: after a sleep the clock has jumped, and the sound may come again.
      tick = setInterval(() => {
        if (flows && ++missing >= SILENT_TICKS) fail("mic_lost");
      }, 1_000);
      if (flows) setPhase("listening");
      // Silence comes in pieces too; none at all is a microphone that gives nothing.
      else soundless = setTimeout(() => !flows && fail("no_sound"), SOUND_WITHIN_MS);
      try {
        const status = await navigator.permissions.query({
          name: "microphone" as PermissionName,
        });
        if (!live) return;
        permission = status;
        if (status.state === "denied") return fail("mic_lost");
        permission.onchange = () => {
          if (status.state === "denied") fail("mic_lost");
        };
      } catch {
        // Not every platform reports microphone permission changes; the track still ends.
      }
      // Whatever breaks on the way closes the microphone and says so.
    })().catch(() => fail("failed"));

    return () => {
      shutdown();
      setPhase("off");
    };
  }, [
    active,
    mute,
    muted,
    talking,
    missed,
    grace,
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
    track,
    clearCaption,
  ]);

  useEffect(() => {
    if (muted) localStorage.setItem(MUTED_KEY, "1");
    else localStorage.removeItem(MUTED_KEY);
  }, [muted]);

  return {
    phase,
    muted,
    setMuted: mute,
    caption: active && !muted && !speaking ? caption : undefined,
    notice,
    dismiss: useCallback(() => setNotice(undefined), []),
    speaking,
    heard,
    /** Shown with its undo while it waits to be sent. */
    unsent,
    // A stop notification may render after its own follow-up has begun waiting.
    waitingAfter: (stops: number | undefined) =>
      !!waiting.current && waiting.current.stops === stops,
    undo,
    /** The Bot finished answering (in text): the conversation goes on from here. */
    answered: useCallback(() => {
      answeredAt.current = performance.now();
    }, []),
    speak,
    read,
    quiet,
    silence,
  };
}
