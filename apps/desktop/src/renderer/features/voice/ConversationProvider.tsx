import { activeRun, type ChatTarget, chatController } from "@pibot/client-core";
import { useComputerStates } from "@pibot/computer-use/ui";
import {
  COMPUTER_MUTED,
  chatAddition,
  type DraftTopicOptions,
  type ExecutionMode,
  type Message,
  type VoiceConversationNotice,
  type VoiceConversationState,
} from "@pibot/protocol";
import { hostPlatform, useNavigation, useRpc, useSettings, useT } from "@pibot/renderer-kit";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { dmDraftKey, useSpokenDraft } from "../chat/composer/composer-drafts.tsx";
import { useLocalActivity } from "../chat/tools/local-activity.ts";
import {
  endedForApproval,
  openQuestion,
  questionClosed,
  questionLine,
  questionReply,
} from "./conversation-question.ts";
import {
  bareAnswer,
  completeUpTo,
  type SpokenCommand,
  speakable,
  spokenCommand,
} from "./conversation-text.ts";
import { MUTED_KEY, useConversation } from "./use-conversation.ts";
import { CONVERSATION_END, endConversation, useConversationReady } from "./use-voice-status.ts";
import { matchesVoiceShortcut } from "./VoiceButton.tsx";

/** A progress line is at most one short sentence, and lines come no closer than this. */
const PROGRESS_MAX_CHARS = 60;
const PROGRESS_GAP_MS = 5_000;
/** Streaming text counts as said once it has not grown for this long. */
const SETTLE_MS = 900;
/** The end of a reply: its first sentences, not the whole answer. */
const ANSWER_MAX_CHARS = 140;
/** A choice card answered or closed by voice waits as long as its own buttons do. */
const QUESTION_TIMEOUT_MS = 35_000;
/** The card is gone or was answered elsewhere, as opposed to an answer nobody heard back about. */
const QUESTION_GONE = new Set([
  "question_unavailable",
  "question_changed",
  "question_already_answered",
]);
/** As much of a waiting utterance as the live island shows. */
const HEARD_SHOWN_CHARS = 120;

/**
 * Whether something said shows up in the chat, compared with the messages there when it was sent:
 * as a message of its own, or at the end of one that was still waiting to start.
 */
function arrived(messages: readonly Message[], text: string, before: readonly Message[]) {
  const known = new Map(before.map((message) => [message.id, message.content]));
  // Not among older ones: "continue" may have been said before, and older pages can load later.
  const lastId = before.at(-1)?.id;
  const from = lastId ? messages.findLastIndex((message) => message.id === lastId) + 1 : 0;
  return messages.some((item, index) => {
    if (
      item.role !== "user" ||
      // An addition that was turned down stands in the chat as well.
      ["interrupted", "unsent", "cancelled"].includes(chatAddition(item)?.state ?? "")
    )
      return false;
    const had = known.get(item.id);
    if (had !== undefined)
      return (
        item.content.startsWith(`${had}\n`) &&
        `${item.content.slice(had.length)}\n`.includes(`\n${text}\n`)
      );
    if (index < from || (lastId && !from)) return false;
    return item.content === text || item.content.startsWith(`${text}\n`);
  });
}

/** A chat as its composer knows it. */
export interface ConversationChat {
  /** What the chat was opened with; the same target shares the chat's own controller. */
  target: ChatTarget;
  botId: string;
  conversationId: string | undefined;
  /** Where its composer keeps unsent text. */
  composerKey: string;
  /** Choices made in a new topic's composer, for a first message that is spoken. */
  draft?: { mode: ExecutionMode; options?: DraftTopicOptions };
}

interface ConversationValue {
  /** The chat it talks to; undefined until a chat is opened with the mode on. */
  bound: ConversationChat | undefined;
  botName: string;
  state: VoiceConversationState;
  notice: VoiceConversationNotice | undefined;
  heard: string | undefined;
  /** Heard while not in conversation: shown with an undo before it is sent. */
  unsent: string | undefined;
  undo(): void;
  muted: boolean;
  speaking: boolean;
  /** Paused until the person says "continue" or presses resume. */
  paused: boolean;
  talkTo(chat: ConversationChat): void;
  /** Its band is on the page; returns the undo. */
  showBand(): () => void;
  /** The composer of the chat it talks to is on the page; returns the undo. */
  showComposer(key: string): () => void;
  mute(on: boolean): void;
  quiet(): void;
  dismiss(): void;
  resume(): void;
  off(): void;
}

const ConversationContext = createContext<ConversationValue | null>(null);
/** Conversation mode, or null while it is off (or outside the main window). */
export const useVoiceConversation = () => useContext(ConversationContext);
const ConversationEnded = createContext(false);
/** True for a moment after the person has ended the mode by saying so. */
export const useConversationEnded = () => useContext(ConversationEnded);
const ENDED_SHOWN_MS = 3_000;

const nothing = () => () => {};
const none = () => undefined;

/** The same chat, also after a new topic got its conversation. */
export function sameChat(a: ConversationChat, b: ConversationChat) {
  if (a.botId !== b.botId) return false;
  if (a.target.draftId && a.target.draftId === b.target.draftId) return true;
  if (a.conversationId && b.conversationId) return a.conversationId === b.conversationId;
  // Still loading: opened the same way.
  return a.target.topicId === b.target.topicId && a.target.draftId === b.target.draftId;
}

/**
 * Conversation mode lives above the pages. Once it talks to a chat it keeps talking to that chat
 * while the person looks at the inbox, another chat or another app, and until they turn it off or
 * choose "talk here" in another chat. Following whichever chat is open instead would send
 * "wait, not that one" to a Bot the person only glanced at.
 */
export function ConversationProvider({ children }: { children: ReactNode }) {
  const { on } = useConversationReady();
  const { settings } = useSettings();
  // Started anew, the mode listens. Losing the settings for a moment is not turning it off.
  const ended = !!settings && settings.voiceConversation !== true;
  useEffect(() => {
    if (ended) localStorage.removeItem(MUTED_KEY);
  }, [ended]);
  const [value, publish] = useState<ConversationValue | null>(null);
  // Nobody clicked anything: for a moment it says that the mode has ended, on the live island too,
  // since they may be in another app.
  const [left, setLeft] = useState<string>();
  const over = !value && left;
  useEffect(() => {
    if (!over) return;
    window.pibotVoice?.presence({
      botName: over.slice(0, 200),
      state: "off",
      notice: "ended",
      onPage: true,
    });
    const timer = setTimeout(() => {
      window.pibotVoice?.presence(null);
      setLeft(undefined);
    }, ENDED_SHOWN_MS);
    // Turned on again meanwhile, the mode reports itself.
    return () => clearTimeout(timer);
  }, [over]);
  // The engine sits beside the pages, so turning the mode on or off does not remount them.
  return (
    <ConversationContext.Provider value={value}>
      {on && <ConversationEngine publish={publish} onGoodbye={setLeft} />}
      <ConversationEnded.Provider value={!!left && !value}>{children}</ConversationEnded.Provider>
    </ConversationContext.Provider>
  );
}

/** Whether this answer left the computer muted, or found it so. */
function leftMuted(message: Message): boolean {
  const level = message.tools?.findLast((tool) => tool.tool === "device_levels");
  return level?.status === "done" && Object.values<string>(COMPUTER_MUTED).includes(level.summary);
}

const MUTED_CHECK_MS = 3_000;

/** Muted by a fresh reading, repeated while it is shown; the person may unmute with a key. */
function useComputerMuted(ask: boolean): boolean {
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    if (!ask) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const look = async () => {
      const now = await (window.pibotVoice?.computerMuted() ?? Promise.resolve(false)).catch(
        () => false,
      );
      if (over) return;
      setMuted(now);
      if (now) timer = setTimeout(() => void look(), MUTED_CHECK_MS);
    };
    void look();
    return () => {
      over = true;
      clearTimeout(timer);
      setMuted(false);
    };
  }, [ask]);
  return ask && muted;
}

function ConversationEngine({
  publish,
  onGoodbye,
}: {
  publish(value: ConversationValue | null): void;
  /** They have just ended the mode by saying so. */
  onGoodbye(botName?: string): void;
}) {
  const t = useT();
  const { peer } = useRpc();
  const { settings, update } = useSettings();
  const { settingsOverlay } = useNavigation();
  const { model, canSpeak } = useConversationReady();
  const [bound, setBound] = useState<ConversationChat>();
  const [bands, setBands] = useState(0);
  useEffect(() => onGoodbye(), [onGoodbye]);

  const controller = peer && bound ? chatController(peer, bound.target) : undefined;
  const chat = useSyncExternalStore(
    controller?.subscribe ?? nothing,
    controller?.getSnapshot ?? none,
    controller?.getSnapshot ?? none,
  );
  // A new topic got its conversation: other pages reopen the chat by that id.
  const conversationId = chat?.conversationId ?? bound?.conversationId;
  const current = useMemo(
    () => (bound ? { ...bound, conversationId } : undefined),
    [bound, conversationId],
  );
  const botId = bound?.botId;
  const botName = chat?.bot?.name ?? "Pi Bot";
  const runId = chat ? activeRun(chat) : undefined;
  const running = !!runId;
  const { state: activity } = useLocalActivity(peer, botId);
  const card = activity.approvals.find(
    (approval) => approval.status === "pending" && !!runId && approval.runId === runId,
  );
  const waiting = !!card;
  /**
   * An approval that ran into its time limit: its task has ended and goes on once it is answered,
   * unless another message starts something new here first. Then it can never be answered.
   */
  const lapsed = runId
    ? undefined
    : activity.approvals.find(
        (approval) =>
          approval.status === "pending" &&
          !approval.draft &&
          !approval.routineRunId &&
          endedForApproval(chat?.messages ?? [], approval.messageId),
      );
  const computer = useComputerStates().get(botId ?? "");
  /** The card that waits for the person: to use the mouse and keyboard, or any approval. */
  const askId =
    computer?.foreground?.status === "asking"
      ? computer.foreground.requestId
      : (card ?? lapsed)?.id;
  const paused = running && computer?.pausedBy === "user";
  /** A choice card (ask_user): the task ended with it, so nothing runs while it waits. */
  const question = useMemo(
    () => (running || !chat ? undefined : openQuestion(chat.messages)),
    [running, chat],
  );

  /** The Bot a hold was placed on: "talk here" can move the conversation before it is released. */
  const heldBot = useRef<string | undefined>(undefined);
  const spokenDraft = useSpokenDraft();
  /** The composer on the page. Its chat can be open as a new topic or by its conversation. */
  const composer = useRef<string | undefined>(undefined);
  /** Said, put into a composer, and possibly sent all the same. */
  const unsure = useRef<
    {
      chat: ConversationChat;
      key: string;
      text: string;
      before: readonly Message[];
      card?: string | undefined;
    }[]
  >([]);
  /** The last speech handed over, until the Bot has it. What is said meanwhile queues behind it. */
  const handing = useRef<
    | {
        controller: unknown;
        text: string;
        /** The choice card open when its first words began. */
        card: string | undefined;
        send(text: string, card?: string): Promise<boolean | "unsure">;
        /** A bare yes or no stays a message of its own. */
        alone: boolean;
        /** The stops asked for when it was said. */
        stops: number | undefined;
        begun: boolean;
        done: Promise<boolean | "unsure">;
      }
    | undefined
  >(undefined);
  const live = useRef({ running, paused, computer, lapsed: !!lapsed });
  live.current = { running, paused, computer, lapsed: !!lapsed };

  const resume = useCallback(async () => {
    if (peer && botId) await peer.call("computer.resume", { botId });
  }, [peer, botId]);

  const draftKey = ({ botId, target }: ConversationChat) =>
    composer.current ?? dmDraftKey(botId, conversationId ?? target.draftId ?? target.topicId);

  const onApproval = () => {
    if (!askId) return false;
    if (canSpeak) void conversation.speak(t("voice.conversation.say.confirm", { bot: botName }));
    return true;
  };
  /** The choice card the person has been told about: the only one that words can answer. */
  const told = useRef<string | undefined>(undefined);
  const askAgain = (card: string | undefined) => {
    if (!question || question.messageId !== card) return false;
    if (canSpeak) void conversation.speak(t("voice.conversation.say.which"));
    return true;
  };
  /** The choice card what is said now may answer. An approval on the screen comes first. */
  const cardFor = (messages: readonly Message[] | undefined) =>
    askId || live.current.running ? undefined : openQuestion(messages ?? []);
  const tell = (key: "settled" | "dismissed" | "closeFailed") => {
    if (canSpeak) void conversation.speak(t(`voice.conversation.say.${key}`));
  };
  /** Closes a choice card everywhere. Closing it twice does no harm, so it is tried again. */
  const closeCard = async (messageId: string): Promise<"closed" | "gone" | "failed"> => {
    for (let left = 2; peer && left > 0; left--)
      try {
        await peer.call(
          "execution.question.dismiss",
          { messageId, spoken: true },
          { timeoutMs: QUESTION_TIMEOUT_MS },
        );
        return "closed";
      } catch (error) {
        if (error instanceof Error && QUESTION_GONE.has(error.message)) return "gone";
      }
    return "failed";
  };
  /**
   * Takes what was said as the answer to the card that was open when they began to say it.
   * `rest` is left to be sent: all of it when it is something else, or what came after "不用了".
   */
  const answerCard = async (
    text: string,
    card: string | undefined,
  ): Promise<{ sent: boolean | "unsure" } | { rest: string; closed?: string }> => {
    const open = cardFor(controller?.getSnapshot().messages);
    const reply = open?.messageId === card && open && questionReply(text, open, botName);
    if (!peer || !open || !reply) return { rest: text };
    if (reply.kind === "again") return { sent: askAgain(card) };
    const { messageId } = open;
    if (reply.kind === "dismiss") {
      const outcome = await closeCard(messageId);
      // Not closed yet: once the message is there it is tried again, and told if it fails.
      if (reply.rest)
        return { rest: reply.rest, ...(outcome === "failed" ? {} : { closed: messageId }) };
      tell(outcome === "closed" ? "dismissed" : outcome === "gone" ? "settled" : "closeFailed");
      return { sent: outcome === "failed" ? "unsure" : true };
    }
    try {
      await peer.call(
        "execution.question.answer",
        { messageId, reply: { optionId: reply.optionId }, spoken: true },
        { timeoutMs: QUESTION_TIMEOUT_MS },
      );
      return { sent: true };
    } catch (error) {
      if (!(error instanceof Error && QUESTION_GONE.has(error.message))) return { sent: "unsure" };
      // Answered elsewhere meanwhile: sent as a message it would start a second task.
      tell("settled");
      return { sent: true };
    }
  };
  const off = useCallback(() => {
    endConversation();
    void update({ voiceConversation: false });
  }, [update]);
  /** Only the mode ends: a running task goes on, and cards stay where they are. */
  const leaveTaking = () => {
    onGoodbye(botName);
    off();
  };
  // Off is off at once: words still waiting are not sent while the setting is being saved, and a
  // failed save does not open the microphone again.
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    const end = () => setEnded(true);
    window.addEventListener(CONVERSATION_END, end);
    return () => window.removeEventListener(CONVERSATION_END, end);
  }, []);
  const conversation = useConversation(!!peer && !!bound && !ended, model, {
    speaks: canSpeak,
    botName,
    nameOnly: settings?.voiceNameOnly === true,
    running,
    async hold() {
      if (!peer || !botId || !live.current.running) return false;
      heldBot.current = botId;
      try {
        await peer.call("computer.pause", { botId, by: "voice" });
        return true;
      } catch {
        return false;
      }
    },
    release(said) {
      const held = heldBot.current;
      heldBot.current = undefined;
      if (peer && held)
        void peer
          .call("computer.resume", {
            botId: held,
            by: "voice",
            ...(said ? { said: true } : {}),
          })
          .catch(() => {});
    },
    keep(text) {
      if (bound) spokenDraft.keep(draftKey(bound), text);
    },
    async command(command: SpokenCommand) {
      const now = live.current;
      if (command === "goodbye") {
        leaveTaking();
        return "done";
      }
      if (command === "resume") {
        // With a card open "continue" answers it as little as "yes" does.
        if (!now.paused) {
          if (onApproval()) return "done";
          // A step may be waiting for this word after something they said did not get through.
          if (now.running) await resume();
          return "passed_on";
        }
        await resume();
        return "done";
      }
      // Nothing is running: there is nothing to stop or hold, and nothing to ask the model.
      if (!now.running || !controller || !peer || !botId) return "done";
      if (command === "stop") {
        // The same as the Stop button. Awaited, so the held step ends with the run instead of
        // being let go just before it.
        await controller.abort();
        return "done";
      }
      // Pausing holds computer steps; a run that has none has no point to wait at.
      if (!now.computer || !["background", "foreground", "paused"].includes(now.computer.state))
        return "cannot_pause";
      await peer.call("computer.pause", { botId });
      return "done";
    },
    onCard: (card) => onApproval() || askAgain(card),
    card() {
      const open = cardFor(controller?.getSnapshot().messages);
      return open?.messageId === told.current ? open?.messageId : undefined;
    },
    answers(text, card) {
      const open = cardFor(controller?.getSnapshot().messages);
      return open?.messageId === card ? questionReply(text, open, botName)?.kind : undefined;
    },
    async say(text, card) {
      if (!bound) return false;
      // Settled before sending: by the time a refusal arrives they may be talking to another chat.
      const { target } = bound;
      const key = draftKey(bound);
      // What a plain Enter in the composer does, minus anything drafted there.
      const isDraft = !!target.draftId && !conversationId;
      const send = async (said: string, card?: string): Promise<boolean | "unsure"> => {
        const answer = await answerCard(said, card);
        if ("sent" in answer) {
          if (answer.sent !== true) spokenDraft.keep(key, said);
          if (answer.sent === "unsure")
            unsure.current.push({ chat: bound, key, text: said, before: [], card });
          return answer.sent;
        }
        const text = answer.rest;
        // "不用了，退下": nothing runs while a card waits, so there is nothing to stop either.
        const command = text === said ? undefined : spokenCommand(text, botName);
        if (command === "goodbye") leaveTaking();
        if (command === "stop" && !answer.closed) tell("closeFailed");
        if (command === "goodbye" || command === "stop") return true;
        if (live.current.lapsed) {
          onApproval();
          spokenDraft.keep(key, text);
          return false;
        }
        const before = controller?.getSnapshot();
        const passedOver = cardFor(before?.messages);
        const sent = await controller
          ?.send(
            text,
            [],
            undefined,
            waiting ? "queue" : chat?.bot?.kind === "agent" ? "followUp" : "steer",
            isDraft ? bound.draft?.mode : undefined,
            undefined,
            isDraft ? bound.draft?.options : undefined,
            bareAnswer(text) ? "answer" : "words",
          )
          .catch(() => undefined);
        const after = controller?.getSnapshot();
        if (sent || (after && arrived(after.messages, text, before?.messages ?? []))) {
          spokenDraft.sent(key, text);
          // They went on to something else. Closing the card starts nothing; only the message that
          // has arrived does. Were it lost, the question would still be there to answer.
          if (passedOver && passedOver.messageId !== answer.closed)
            void closeCard(passedOver.messageId).then((outcome) => {
              if (outcome === "failed") tell("closeFailed");
            });
          return true;
        }
        spokenDraft.keep(key, text);
        // Turned down before it was tried, the session is as it was: an old doubt is not this one's.
        if (!after || after === before) return false;
        // Still pending: the session was closed under the request, and nobody heard the answer.
        if (sent === false && !after.pending && after.requestError !== "uncertain") return false;
        unsure.current.push({ chat: bound, key, text, before: before?.messages ?? [] });
        return "unsure";
      };
      const alone = bareAnswer(text);
      const ahead = handing.current?.controller === controller ? handing.current : undefined;
      const stops = controller?.getSnapshot().stops;
      // Not on its way yet: people pause between sentences, and one message says it all. Words
      // from before a stop are not sent any more, so nothing joins those.
      if (ahead && !ahead.begun && !ahead.alone && !alone && ahead.stops === stops) {
        ahead.text += `\n${text}`;
        ahead.send = send;
        return ahead.done;
      }
      const entry: NonNullable<typeof handing.current> = {
        controller,
        text,
        card,
        send,
        alone,
        stops,
        begun: false,
        done: Promise.resolve(false),
      };
      const go = (): Promise<boolean | "unsure"> => {
        entry.begun = true;
        if (stops === controller?.getSnapshot().stops) return entry.send(entry.text, entry.card);
        // The task was stopped meanwhile: these words are not sent, and stay in the composer.
        spokenDraft.keep(key, entry.text);
        return Promise.resolve(false);
      };
      handing.current = entry;
      entry.done = ahead ? ahead.done.then(go) : go();
      void entry.done.finally(() => {
        if (handing.current === entry) handing.current = undefined;
      });
      return entry.done;
    },
  });
  const { speak, phase, muted, setMuted, notice, dismiss, speaking, heard, quiet } = conversation;
  const { unsent, undo, answered, leave } = conversation;

  // The task was stopped, by whichever button: words still waiting for their undo are not sent.
  const stops = chat?.stops;
  const stopped = useRef({ controller, stops });
  const takeBack = useEffectEvent(() => {
    if (unsent && bound && !spokenCommand(unsent, botName))
      spokenDraft.keep(draftKey(bound), unsent);
    undo();
  });
  useEffect(() => {
    const before = stopped.current;
    stopped.current = { controller, stops };
    if (before.controller === controller && before.stops !== stops) takeBack();
  }, [controller, stops]);

  // It had arrived after all: it leaves the composer, unless the person has changed what is there.
  const messages = chat?.messages;
  useEffect(() => {
    if (!messages || !current || !unsure.current.length) return;
    unsure.current = unsure.current.filter((said) => {
      // By chat, not by connection: a new one may be the first to show it.
      if (!sameChat(said.chat, current)) return true;
      const there = said.card
        ? questionClosed(messages, said.card)
        : arrived(messages, said.text, said.before);
      if (!there) return true;
      if (spokenDraft.takeOut(said.key, said.text) && notice === "maybe_sent") dismiss();
      return false;
    });
  }, [messages, current, spokenDraft, notice, dismiss]);

  // What has been said out loud, per message: the length of its text already covered.
  const spoken = useRef(new Map<string, number>());
  const lastProgress = useRef(0);
  const last = chat?.messages.findLast((message) => message.role === "assistant");
  const listeningNow = phase === "hearing" || phase === "thinking";

  const narrate = useEffectEvent((message: Message, finished: boolean) => {
    // An answer that ends while a sound is heard waits for what the sound was.
    if (!canSpeak || phase === "thinking" || (listeningNow && !finished)) return;
    const from = spoken.current.get(message.id) ?? 0;
    const fresh = message.content.slice(from);
    if (finished) {
      spoken.current.set(message.id, message.content.length);
      // The choice card at its end is read out instead (below).
      if (question?.messageId === message.id) return;
      const line = speakable(fresh, ANSWER_MAX_CHARS);
      if (line) void speak(line, true);
      return;
    }
    const upTo = completeUpTo(fresh);
    if (!upTo || Date.now() - lastProgress.current < PROGRESS_GAP_MS) return;
    spoken.current.set(message.id, from + upTo);
    const line = speakable(fresh.slice(0, upTo), PROGRESS_MAX_CHARS);
    if (!line) return;
    lastProgress.current = Date.now();
    void speak(line);
  });

  // Narration while the task runs: once streaming text settles, the first sentence not yet said.
  // A streamed message is replaced as it grows, so `last` changes with its text.
  useEffect(() => {
    if (!running || !last) return;
    const timer = setTimeout(() => narrate(last, false), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [running, last]);

  // The reply finished: say how it starts. Moving to an idle chat is not a finished reply.
  const was = useRef({ bound, running });
  const [silenced, setSilenced] = useState<string>();
  useEffect(() => {
    if (was.current.bound !== bound) setSilenced(undefined);
    else if (was.current.running && !running) {
      answered();
      if (last) narrate(last, true);
      setSilenced(last && leftMuted(last) ? last.id : undefined);
    }
    was.current = { bound, running };
  }, [bound, running, last, answered]);
  const computerMuted = useComputerMuted(!running && !!silenced && last?.id === silenced);

  // Waiting for the person's OK: a fixed line, said once per card.
  const asked = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!canSpeak || !askId || asked.current === askId) return;
    asked.current = askId;
    void speak(t("voice.conversation.say.confirm", { bot: botName }));
  }, [askId, canSpeak, botName, speak, t]);

  // A choice card that comes up while they talk is read out, once; one from before is not, they
  // have seen it. From then on they can answer it.
  const talking = useRef<{ chat: ConversationChat; since: number; ran: boolean } | undefined>(
    undefined,
  );
  const readOut = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!bound) return;
    if (!talking.current || !sameChat(talking.current.chat, bound))
      talking.current = { chat: bound, since: Date.now(), ran: false };
    if (running) talking.current.ran = true;
    if (askId || !question || readOut.current === question.messageId) return;
    const { messageId } = question;
    readOut.current = messageId;
    // A reply begun before they came here still ended while they were here.
    const before = !talking.current.ran && Date.parse(question.createdAt) < talking.current.since;
    if (!canSpeak || before) told.current = messageId;
    else
      void speak(questionLine(question, t), true).finally(() => {
        told.current = messageId;
      });
  }, [bound, running, askId, question, canSpeak, speak, t]);

  const state: VoiceConversationState =
    phase === "off" || phase === "starting"
      ? phase
      : muted
        ? "muted"
        : speaking
          ? "speaking"
          : paused && !listeningNow
            ? "paused"
            : phase;

  // With the computer muted nobody hears the answer that says so.
  const shownNotice = notice ?? (computerMuted ? "computer_muted" : undefined);

  // The settings page covers the chat and its band.
  const onPage = bands > 0 && !settingsOverlay;
  const shown = !!bound;
  useEffect(() => {
    window.pibotVoice?.presence(
      shown
        ? {
            botName: botName.slice(0, 200),
            state,
            ...(shownNotice ? { notice: shownNotice } : {}),
            // For the undo on the live island; gone again the moment it is sent or taken back.
            ...(unsent ? { unsent: unsent.slice(0, HEARD_SHOWN_CHARS) } : {}),
            onPage,
          }
        : null,
    );
  }, [shown, botName, state, shownNotice, unsent, onPage]);
  useEffect(() => () => window.pibotVoice?.presence(null), []);
  useEffect(
    () =>
      window.pibotVoice?.onAction((action) => {
        if (action === "off") off();
        else if (action === "undo") undo();
        else setMuted(action === "mute");
      }),
    [off, setMuted, undo],
  );

  /** Moving to another chat: a stop said to this one stops it, other words stay in its composer. */
  const moveOn = useRef<(next: ConversationChat) => void>(() => {});
  moveOn.current = (next) => {
    if (!current || sameChat(current, next)) return;
    const key = draftKey(current);
    leave((text) => {
      const command = spokenCommand(text, botName);
      if (command === "stop") return controller?.abort();
      if (!command) spokenDraft.keep(key, text);
    });
  };
  const talkTo = useCallback((next: ConversationChat) => {
    moveOn.current(next);
    setBound(next);
  }, []);
  // Works on every page: the microphone listens on all of them.
  const toggleMute = useEffectEvent((event: KeyboardEvent) => {
    if (!bound || event.defaultPrevented || event.repeat) return;
    if (!matchesVoiceShortcut(event, hostPlatform() === "darwin")) return;
    if (document.querySelector("dialog[open]")) return;
    event.preventDefault();
    setMuted(!muted);
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => toggleMute(event);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const showBand = useCallback(() => {
    setBands((count) => count + 1);
    return () => setBands((count) => count - 1);
  }, []);
  const showComposer = useCallback((key: string) => {
    composer.current = key;
    return () => {
      if (composer.current === key) composer.current = undefined;
    };
  }, []);
  const value = useMemo(
    () => ({
      bound: current,
      botName,
      state,
      notice: shownNotice,
      heard,
      unsent,
      undo,
      muted,
      speaking,
      paused,
      talkTo,
      showBand,
      showComposer,
      mute: setMuted,
      quiet,
      dismiss,
      resume: () => void resume().catch(() => {}),
      off,
    }),
    [
      current,
      botName,
      state,
      shownNotice,
      heard,
      unsent,
      undo,
      muted,
      speaking,
      paused,
      talkTo,
      showBand,
      showComposer,
      setMuted,
      quiet,
      dismiss,
      resume,
      off,
    ],
  );
  useEffect(() => publish(value), [publish, value]);
  useEffect(() => () => publish(null), [publish]);
  return null;
}
