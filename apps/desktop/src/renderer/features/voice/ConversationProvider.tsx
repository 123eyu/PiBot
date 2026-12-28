import { activeRun, type ChatState, type ChatTarget, chatController } from "@pibot/client-core";
import { useComputerStates } from "@pibot/computer-use/ui";
import {
  type Approval,
  COMPUTER_MUTED,
  chatAddition,
  type DraftTopicOptions,
  type ExecutionMode,
  type Message,
  narrowestComputerAnswer,
  PI_DISPATCH_TOOLS,
  type PiDispatchTarget,
  spokenBasis,
  type VoiceConversationNotice,
  type VoiceConversationState,
} from "@pibot/protocol";
import { hostPlatform, useNavigation, useRpc, useSettings, useT } from "@pibot/renderer-kit";
import {
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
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
import { type ApprovalReply, approvalReply } from "./approval-answer.ts";
import { type ApprovalAsk, approvalAsk } from "./approval-question.ts";
import {
  appChoiceReply,
  binaryHint,
  endedForApproval,
  openCard,
  openQuestion,
  questionClosed,
  questionLine,
  questionReply,
} from "./conversation-question.ts";
import { bareAnswer, type SpokenCommand, safeToSay, spokenCommand } from "./conversation-text.ts";
import { receiptSpeech, spokenFigures } from "./dispatch-speech.ts";
import { FRESH, nextPieces, type PieceState } from "./spoken-pieces.ts";
import { type Caption, MUTED_KEY, type StopTarget, useConversation } from "./use-conversation.ts";
import { DispatchReports, useDispatchReports } from "./use-dispatch-reports.ts";
import { useDispatchSpeech } from "./use-dispatch-speech.ts";
import { CONVERSATION_END, endConversation, useConversationReady } from "./use-voice-status.ts";
import { matchesVoiceShortcut } from "./VoiceButton.tsx";
import { confirmName, needsRoster, reviewDelegation } from "./voice-names.ts";
import {
  needsVoiceReview,
  reviewCandidate,
  rosterDraft,
  rosterKey,
  voiceDelegation,
  voiceNo,
  voiceYes,
} from "./voice-review.ts";
import { VoiceRoster } from "./voice-roster.ts";

/** A progress line is at most one short sentence, and lines come no closer than this. */
const PROGRESS_GAP_MS = 5_000;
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
/** Read out at most this often when a noise breaks it off. */
const ASK_READS = 2;
const ANSWERED_SHOWN_MS = 3_000;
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
  reviewDraft?: string;
  heard: string | undefined;
  caption?: Caption;
  /** Heard while not in conversation: shown with an undo before it is sent. */
  unsent: string | undefined;
  undo(): void;
  muted: boolean;
  speaking: boolean;
  /** Paused until the person says "continue" or presses resume. */
  paused: boolean;
  /** The page shows this chat: it is taken if there is none yet, and its choices are followed. */
  follow(chat: ConversationChat): void;
  /**
   * Another chat was chosen: the mode ends and says so. It never moves by itself, since words on
   * their way would then have two chats to go to.
   */
  endForOther(): void;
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
/** Shown for a moment after the mode has ended without a click on "off". */
interface Ending {
  botName: string;
  notice: "ended" | "other_chat";
}
interface ConversationStarter {
  /**
   * Starts conversation mode in this chat; on in another one, it ends there instead. False without
   * a connection: nothing could be saved, so nothing has started.
   */
  start(chat: ConversationChat): boolean;
  /** Ends it at once, a start on its way too, and keeps it ended until that is really saved. */
  cancel(): void;
  /** It has been told to end, which is still being saved: a press now begins anew. */
  ending(): boolean;
  /** The chat of a start on its way. */
  starting: ConversationChat | undefined;
  /** Counts the chats the person has chosen, on a page or elsewhere: the newest one counts. */
  choices: { readonly count: number; add(): void };
}
const ConversationStart = createContext<ConversationStarter>({
  start: () => false,
  cancel: () => {},
  ending: () => false,
  starting: undefined,
  choices: { count: 0, add() {} },
});
export const useStartConversation = () => useContext(ConversationStart);
const ConversationEnded = createContext<Ending["notice"] | undefined>(undefined);
/** True for a moment after the person has ended the mode by saying so. */
export const useConversationEnded = () => useContext(ConversationEnded);
const ENDED_SHOWN_MS = 3_000;

/** How long a page on the screen may take to begin a topic that the conversation then shares. */
const PAGE_TOPIC_MS = 5_000;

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
 * choose another chat for it. Following whichever chat is open instead would send
 * "wait, not that one" to a Bot the person only glanced at.
 */
export function ConversationProvider({ children }: { children: ReactNode }) {
  const { on } = useConversationReady();
  const { peer } = useRpc();
  const { settings, update } = useSettings();
  // A saved "on" is from an earlier run: nobody has asked this window to listen, and which chat it
  // was talking to is no longer known. That holds for a reload too.
  const [fresh, setFresh] = useState(true);
  const saved = settings && settings.voiceConversation === true;
  useEffect(() => {
    if (!fresh || saved === undefined) return;
    if (!saved) return setFresh(false);
    // If this fails, the mode stays blocked until it has been switched off.
    void update({ voiceConversation: false }).catch(() => {});
  }, [fresh, saved, update]);
  // Started anew, the mode listens. Losing the settings for a moment is not turning it off.
  const ended = !!settings && settings.voiceConversation !== true;
  useEffect(() => {
    if (ended) localStorage.removeItem(MUTED_KEY);
  }, [ended]);
  const [value, publish] = useState<ConversationValue | null>(null);
  /** Every start is a session of its own, and has one chat to its end. */
  const [session, setSession] = useState<Session>({ id: 1 });
  const { chat: first } = session;
  const owed = useRef<Owed[]>([]);
  const settleOwed = useCallback(() => {
    if (!peer || !owed.current.length) return;
    const all = owed.current;
    owed.current = [];
    void (async () => {
      for (const { stop, send } of all) {
        if (stop) await peer.call("chat.abort", { runId: stop });
        if (send && Date.now() <= send.acceptBefore + 90_000) {
          const { clientMessageId, acceptBefore } = send;
          await peer.call("chat.abort", { clientMessageId, acceptBefore });
        }
      }
      // Whatever they said did not reach the task, so its steps wait for the person.
      for (const { botId, holdId } of all)
        if (holdId) await peer.call("computer.resume", { botId, holdId, by: "voice", lost: true });
    })().catch(() => {
      // Lost again: both can be said twice.
      owed.current.push(...all);
    });
  }, [peer]);
  useEffect(settleOwed, [settleOwed]);
  const settleNow = useRef(settleOwed);
  settleNow.current = settleOwed;
  // The new connection may be there before the old one's failure is known.
  const owe = useCallback((what: Owed) => {
    // A lost stop must not retain a send identity beyond the brain's retry window.
    if (what.send) {
      const remaining = Math.max(0, what.send.acceptBefore + 90_000 - Date.now());
      AbortSignal.timeout(remaining).addEventListener("abort", () => delete what.send, {
        once: true,
      });
    }
    owed.current.push(what);
    settleNow.current();
  }, []);
  /** The start whose "on" is still being saved. */
  const [pending, setPending] = useState<ConversationChat>();
  /** Nothing may listen until this "off" is saved. `peer` is the connection it was sent on. */
  const [cancelled, setCancelled] = useState<{
    peer: typeof peer;
    failed?: "here" | "again";
  }>();
  useEffect(() => {
    if (!ended) return;
    // Saves are answered in order. With the "off" refused and the mode off all the same, the "on"
    // before it was refused too; on a lost connection nobody knows, so that one is sent again.
    if (cancelled?.failed === "here" && cancelled.peer === peer) setCancelled(undefined);
    // An "off" from before the newest start must not take its chat away.
    setSession((now) => (now.chat && now.chat === pending ? now : { id: now.id + 1 }));
  }, [ended, pending, cancelled, peer]);
  // Switched off by the person after all.
  useEffect(() => {
    if (ended) setCancelled((now) => (now?.failed ? undefined : now));
  }, [ended]);
  /** The same as `pending`, for what happens before the next render. */
  const newest = useRef<ConversationChat | undefined>(undefined);
  /** The save of the newest start, done or not. */
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  /** The engine has been told to end and is only waiting for that to be saved. */
  const ending = useRef(false);
  const engaged = !!value;
  useEffect(() => (engaged ? () => window.pibotVoice?.presence(null) : undefined), [engaged]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each engine begins and leaves unended.
  useEffect(() => {
    ending.current = false;
  }, [engaged]);
  const saveOff = useCallback(
    (failed: "here" | "again") => {
      const mine = { peer };
      setCancelled(mine);
      // Without a connection `update` does nothing and still succeeds.
      if (!peer) return;
      void update({ voiceConversation: false }).then(
        () => setCancelled((now) => (now === mine ? undefined : now)),
        // Refused at once, it can be back before the "on" is: then nobody knows yet what holds.
        () =>
          saving.current.then(() => setCancelled((now) => (now === mine ? { peer, failed } : now))),
      );
    },
    [peer, update],
  );
  const cancel = useCallback(() => {
    newest.current = undefined;
    setPending(undefined);
    setSession((now) => ({ id: now.id + 1 }));
    // The "on" may still be on its way: until the "off" has followed it, nothing may listen.
    saveOff("here");
  }, [saveOff]);
  const onEnd = useEffectEvent(() => {
    ending.current = true;
    // From anywhere and at any stage: nothing listens until the "off" is saved, whether an engine
    // is there, is only being set up or would be set up anew.
    cancel();
  });
  useEffect(() => {
    const end = () => onEnd();
    window.addEventListener(CONVERSATION_END, end);
    return () => window.removeEventListener(CONVERSATION_END, end);
  }, []);
  // The connection was lost before the "off" was saved: once more on the new one. If that fails too,
  // the settings shown may still be those from before, so they do not release it.
  useEffect(() => {
    if (cancelled && peer && cancelled.peer !== peer) saveOff("again");
  }, [cancelled, peer, saveOff]);
  const [choices] = useState(() => ({
    count: 0,
    add() {
      this.count++;
    },
  }));
  const start = useCallback(
    (chat: ConversationChat) => {
      if (!peer) return false;
      choices.add();
      // An engine that is ending no longer listens; this start gets a new one.
      if (value && !ending.current) {
        if (value.bound && !sameChat(value.bound, chat)) value.endForOther();
        else value.follow(chat);
        return true;
      }
      // Bind from the start so whichever chat is on screen does not claim the first words.
      setSession((now) => ({ id: now.id + 1, chat }));
      setPending(chat);
      newest.current = chat;
      setCancelled(undefined);
      // The person has just asked for it: an old "on" that could not be switched off is theirs now.
      setFresh(false);
      // A failed save may still have arrived; without its chat it must not start.
      saving.current = update({ voiceConversation: true }).then(
        () => {
          if (newest.current === chat) newest.current = undefined;
          setPending((now) => (now === chat ? undefined : now));
        },
        () => {
          if (newest.current === chat) cancel();
        },
      );
      return true;
    },
    [peer, value, update, cancel, choices],
  );
  const starter = useMemo(
    () => ({
      start,
      cancel,
      ending: () => ending.current,
      starting: engaged ? undefined : first,
      choices,
    }),
    [start, cancel, engaged, first, choices],
  );
  // Nobody clicked anything: for a moment it says that the mode has ended, on the live island too,
  // since they may be in another app.
  const [left, setLeft] = useState<Ending>();
  const over = value ? undefined : left;
  useEffect(() => {
    if (!over) return;
    window.pibotVoice?.presence({
      botName: over.botName.slice(0, 200),
      state: "off",
      notice: over.notice,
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
      {/* An earlier start's "on" must not use up the chat that the newest one has chosen. */}
      {on && !fresh && !cancelled && !pending && (
        <ConversationEngine
          key={session.id}
          publish={publish}
          onGoodbye={setLeft}
          session={session}
          change={setSession}
          owe={owe}
        />
      )}
      <ConversationStart.Provider value={starter}>
        <ConversationEnded.Provider value={over?.notice}>{children}</ConversationEnded.Provider>
      </ConversationStart.Provider>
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

/** The mode from one start to its end. Its chat gets to be known better, but never changes. */
interface Session {
  id: number;
  chat?: ConversationChat | undefined;
}

/**
 * What became of words whose task could not be told, because the connection was lost: said again on
 * the next one. Until then the brain keeps the task's steps held.
 */
interface Owed {
  botId: string;
  /** The task a "stop" was said to. */
  stop?: string;
  send?: ChatState["pendingSend"];
  /** The hold to give back. */
  holdId?: string;
}

function ConversationEngine({
  publish,
  onGoodbye,
  session,
  change,
  owe,
}: {
  publish(value: ConversationValue | null): void;
  /** Ended by saying so, or by choosing another chat. Without one: it has begun again. */
  onGoodbye(ending?: Ending): void;
  session: Session;
  change: Dispatch<SetStateAction<Session>>;
  owe(what: Owed): void;
}) {
  const t = useT();
  const { peer } = useRpc();
  const { settings, language } = useSettings();
  const { settingsOverlay, view } = useNavigation();
  const { model, canSpeak } = useConversationReady();
  const { id: sessionId, chat: bound } = session;
  /** The same chat, known better by now; a newer session's stays as it is. */
  const setBound = useCallback(
    (next: (now: ConversationChat | undefined) => ConversationChat | undefined) =>
      change((now) => {
        const chat = now.id === sessionId ? next(now.chat) : now.chat;
        return chat === now.chat ? now : { ...now, chat };
      }),
    [change, sessionId],
  );
  const [bands, setBands] = useState(0);
  useEffect(() => onGoodbye(), [onGoodbye]);

  // A topic begun as a draft exists by now: on a new connection the draft would begin another one.
  const firstPeer = useRef(peer);
  firstPeer.current ??= peer;
  const target =
    bound?.conversationId && bound.target.draftId && peer !== firstPeer.current
      ? { botId: bound.botId, topicId: bound.conversationId }
      : bound?.target;
  const controller = peer && target ? chatController(peer, target) : undefined;
  const chat = useSyncExternalStore(
    controller?.subscribe ?? nothing,
    controller?.getSnapshot ?? none,
    controller?.getSnapshot ?? none,
  );
  // The page of this chat may never have been opened: nothing can be sent before it is loaded.
  useEffect(() => {
    if (controller?.getSnapshot().loading) void controller.start().catch(() => {});
  }, [controller]);
  // A Bot without a current topic takes no message until a new one is begun. Its page does the same,
  // and then both must use one topic, or the answer would not appear on that page.
  const needsTopic =
    chat?.needsFreshTopic === true && !bound?.target.topicId && !bound?.target.draftId;
  const topicBot = bound?.botId;
  const dm = view.name === "chat" && !view.groupId && !view.topicId ? view : undefined;
  const pageDraft = dm && dm.botId === bound?.botId ? dm.draftId : undefined;
  /** The page is about to begin the topic; `pageDraft` follows. Without a Bot it shows the main one. */
  const pageBegins =
    !!dm &&
    !dm.draftId &&
    !dm.focus &&
    (dm.botId ? dm.botId === bound?.botId : chat?.bot?.isMain !== false);
  useEffect(() => {
    if (!needsTopic) return;
    const begin = () =>
      setBound((now) => {
        // It may have moved to another chat since.
        if (!now || now.botId !== topicBot || now.target.topicId || now.target.draftId) return now;
        const draftId = pageDraft ?? crypto.randomUUID();
        return {
          ...now,
          target: { ...now.target, draftId },
          composerKey: dmDraftKey(now.botId, draftId),
        };
      });
    if (!pageBegins) return begin();
    // A page that cannot load its Bot never begins one.
    const timer = setTimeout(begin, PAGE_TOPIC_MS);
    return () => clearTimeout(timer);
  }, [needsTopic, pageBegins, pageDraft, topicBot, setBound]);
  // A new topic got its conversation: other pages reopen the chat by that id. The first one known
  // is the session's: "the Bot's current topic" can be another one after a lost connection.
  const found = chat?.conversationId;
  useEffect(() => {
    if (found)
      setBound((now) => (now && !now.conversationId ? { ...now, conversationId: found } : now));
  }, [found, setBound]);
  const strayed = !!found && !!bound?.conversationId && found !== bound.conversationId;
  const conversationId = bound?.conversationId ?? found;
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
        isListening(): boolean;
        text: string;
        /** The choice card open when its first words began. */
        card: string | undefined;
        send(text: string, card?: string): Promise<boolean | "unsure">;
        /** A bare yes or no stays a message of its own. */
        alone: boolean;
        /** The stops asked for when it was said. */
        stops: number | undefined;
        run: string | undefined;
        begun: boolean;
        /** Which of their words it was made from, the oldest first. */
        parts: { by: number; text: string }[];
        done: Promise<boolean | "unsure">;
      }
    | undefined
  >(undefined);
  const live = useRef({ running, paused, computer, lapsed: !!lapsed });
  live.current = { running, paused, computer, lapsed: !!lapsed };

  const resume = useCallback(async () => {
    // Of this chat only: another one of the same Bot may be held for words of its own.
    if (peer && botId) await peer.call("computer.resume", { botId, ...(runId ? { runId } : {}) });
  }, [peer, botId, runId]);

  /** The task told by word to pause: "continue" is then for it, also without a computer step. */
  const stoodStill = useRef<string | undefined>(undefined);
  /** Every step of this task that changes something waits, in whatever tool. */
  const standStill = async (to: NonNullable<typeof peer>, bot: string) => {
    const pause = () =>
      to.call("computer.pause", {
        botId: bot,
        ...(runId ? { runId, everything: true } : {}),
      });
    await pause().catch(pause);
    stoodStill.current = runId ?? undefined;
  };

  const draftKey = ({ botId, target }: ConversationChat) =>
    composer.current ??
    dmDraftKey(
      botId,
      // Asked now: a new topic may have got its conversation since, which is where it opens again.
      bound?.conversationId ??
        controller?.getSnapshot().conversationId ??
        conversationId ??
        target.draftId ??
        target.topicId,
    );

  /** The approval of this chat, unless the mouse is asked for or several wait at once. */
  const approval = computer?.foreground?.status === "asking" ? undefined : (card ?? lapsed);
  const alone =
    !!approval &&
    activity.approvals.filter(
      ({ status, runId, conversationId }) =>
        status === "pending" &&
        (runId === approval.runId ||
          (!!conversationId && conversationId === approval.conversationId)),
    ).length === 1;
  const liveApproval = useRef<Approval | undefined>(undefined);
  liveApproval.current = alone ? approval : undefined;
  /** What they are told about it. `begunAt`: when that began, so a no before it is about nothing. */
  const asking = useRef<
    | {
        ask: ApprovalAsk;
        reads: number;
        reading: boolean;
        heard: boolean;
        begunAt?: number;
        run?: string;
      }
    | undefined
  >(undefined);
  /** The card an answer is on its way for: it is not read out meanwhile. */
  const answering = useRef<string | undefined>(undefined);
  const [shownAsk, setShownAsk] = useState<ApprovalAsk>();
  const [answeredNow, setAnsweredNow] = useState<"card_allowed" | "card_denied">();
  const say = (key: "how" | "denied" | "notSent" | "uncertain" | "answerFailed") => {
    if (canSpeak) void conversation.speak(t(`voice.conversation.say.${key}`, { bot: botName }));
  };
  const readAsk = async () => {
    const now = asking.current;
    if (!now || now.reading || !canSpeak) return;
    now.reading = true;
    now.reads++;
    now.begunAt ??= performance.now();
    const run = liveApproval.current?.runId ?? undefined;
    if (run) now.run = run;
    const whole = await conversation.read(now.ask.line, now.run).catch(() => false);
    now.reading = false;
    if (whole) now.heard = true;
    setAskTurn((turn) => turn + 1);
  };
  const [askTurn, setAskTurn] = useState(0);
  /** The card a question is being put together for. */
  const putting = useRef<string | undefined>(undefined);
  const askedAt = (at: number) => {
    const now = asking.current;
    const to = liveApproval.current;
    if (now?.begunAt === undefined || at < now.begunAt) return undefined;
    return to && spokenBasis(to) === now.ask.read ? now.ask.read : undefined;
  };
  const sendAnswer = async (to: Approval, decision: "allow" | "deny", byVoice = false) => {
    if (!peer) throw new Error("closed");
    let answered: object | null = null;
    const spoken = { spoken: { read: spokenBasis(to) } };
    if (byVoice && decision !== "deny") throw new Error("approval_requires_card");
    if (to.computer) {
      const answer =
        decision === "deny"
          ? { approvalId: to.id, decision, ...(byVoice ? spoken : {}) }
          : (narrowestComputerAnswer(to) ?? undefined);
      if (!answer) throw new Error("approval_requires_card");
      answered = await peer.call("computer.grant.resolve", answer);
    } else if (to.draft)
      answered = await peer.call("drafts.resolve", {
        approvalId: to.id,
        action: decision === "allow" ? "send" : "discard",
        ...(decision === "allow" ? { reviewedDigest: to.draft.contentDigest } : {}),
      });
    else
      answered = await peer.call("approvals.resolve", {
        id: to.id,
        decision,
        remember: false,
        ...(byVoice ? spoken : {}),
      });
    // The chat has moved on: the answer was taken, but nothing was done.
    if (answered && "superseded" in answered && answered.superseded)
      throw new Error("approval_superseded");
  };
  const answerAs = async (
    to: Approval,
    decision: "allow" | "deny",
    byVoice = false,
    track = (job: Promise<void>) => job,
  ) => {
    const before = asking.current;
    const about = spokenBasis(to);
    if (answering.current === about) return;
    answering.current = about;
    asking.current = undefined;
    setShownAsk(undefined);
    try {
      await track(sendAnswer(to, decision, byVoice));
      setAnsweredNow(decision === "allow" ? "card_allowed" : "card_denied");
      if (byVoice) say("denied");
    } catch (error) {
      answering.current = undefined;
      // Still open: it stays on the screen for a click and is not read out again.
      const same = liveApproval.current && before?.ask.read === spokenBasis(liveApproval.current);
      if (same && !asking.current) {
        asking.current = { ...before, reading: false, heard: true };
        setShownAsk(before.ask);
      }
      say(
        error instanceof Error && error.message === "draft_execution_uncertain"
          ? "uncertain"
          : "answerFailed",
      );
    }
  };
  /** A no to a draft leaves it where it is, unless a click has already sent it on its way. */
  const leaveDraft = async (to: Approval) => {
    const view = await peer
      ?.call("drafts.get", { approvalId: to.id, conversationId: to.conversationId ?? "" })
      .catch(() => undefined);
    if (view?.status === "pending") return say("notSent");
    say(
      view && ["sending", "sent", "unknown"].includes(view.status) ? "uncertain" : "answerFailed",
    );
  };
  const answerSpoken = (
    reply: ApprovalReply,
    asked: string,
    track: <T>(job: Promise<T>) => Promise<T>,
  ) => {
    const to = liveApproval.current;
    // Answered elsewhere, changed or gone while they spoke: nothing happens.
    if (mutedNow.current || !to || spokenBasis(to) !== asked || asking.current?.ask.read !== asked)
      return;
    if (reply !== "no") return say("how");
    // Refusing a draft on its card throws its text away: a no only leaves it unsent there.
    if (to.draft) return void track(leaveDraft(to));
    void answerAs(to, "deny", true, track);
  };
  const putAsk = async (to: Approval) => {
    const about = spokenBasis(to);
    if (putting.current === about || answering.current === about) return;
    putting.current = about;
    const { draft } = to;
    let content: string | undefined;
    if (draft && draft.operation !== "calendar_create" && to.conversationId) {
      const view = await peer
        ?.call("drafts.get", { approvalId: to.id, conversationId: to.conversationId })
        .catch(() => undefined);
      if (view?.draft.contentDigest === draft.contentDigest) content = view.content;
    }
    const options = {
      t,
      language: language.startsWith("zh") ? ("zh" as const) : ("en" as const),
      botName,
      draft: content,
    };
    let ask = approvalAsk(to, options);
    if (ask.told && ask.text) {
      const all = await window.pibotVoice?.saysAll(ask.text).catch(() => false);
      if (all !== true) ask = approvalAsk(to, { ...options, gaps: true });
    }
    if (putting.current !== about) return;
    putting.current = undefined;
    if (!liveApproval.current || spokenBasis(liveApproval.current) !== about || mutedNow.current)
      return;
    asking.current = {
      ask,
      reads: 0,
      reading: false,
      heard: false,
      // Nothing is read out: a no counts as soon as the card is there.
      ...(canSpeak ? {} : { begunAt: performance.now() }),
    };
    setShownAsk(ask);
    await readAsk();
  };
  const onApproval = () => {
    if (!askId) return false;
    const now = asking.current;
    // Still being read, or about to be: that is the answer.
    if (now?.ask.id === askId && now.reading) return true;
    if (now?.ask.id === askId) say("how");
    else if (canSpeak)
      void conversation.speak(t("voice.conversation.say.confirm", { bot: botName }));
    return true;
  };
  /** The choice card the person has been told about: the only one that words can answer. */
  const told = useRef<string | undefined>(undefined);
  const prompted = useRef<{ card: string; times: number } | undefined>(undefined);
  const askAgain = (card: string | undefined) => {
    if (!question || question.messageId !== card) return false;
    if (canSpeak) {
      // Do not loop on an ambiguous answer. The same card still accepts a later clear choice.
      if (prompted.current?.card !== card) prompted.current = { card, times: 0 };
      const times = ++prompted.current.times;
      if (times === 1)
        void conversation.speak(
          binaryHint(question.question, t) ?? t("voice.conversation.say.which"),
        );
      if (times === 2) void conversation.speak(t("voice.conversation.say.pickOnScreen"));
    }
    return true;
  };
  /** The choice card what is said now may answer. An approval on the screen comes first. */
  const cardFor = (messages: readonly Message[] | undefined) =>
    askId || live.current.running ? undefined : openCard(messages ?? []);
  const tell = (
    key: "settled" | "dismissed" | "closeFailed" | "stopOrGoOn" | "clickScreen" | "noAppList",
  ) => {
    if (canSpeak) void conversation.speak(t(`voice.conversation.say.${key}`));
  };
  /** The reply they do not want to hear any more. */
  const hushed = useRef<string | undefined>(undefined);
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
  /** Closes an app-choice card without picking; closing twice is harmless, so it is tried again. */
  const closeAppChoice = async (messageId: string): Promise<"closed" | "gone" | "failed"> => {
    for (let left = 2; peer && left > 0; left--)
      try {
        await peer.call(
          "computer.appChoice.pick",
          { messageId, pick: null, spoken: true },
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
  const askedCard = useRef<ReturnType<typeof openCard>>(undefined);
  /** Counts what they said to be passed on; `halted`: a stop, also with nothing running, came after. */
  const saying = useRef(0);
  const halted = useRef(0);
  /** The spoken choice last given to a card, and the task that goes on with it. */
  const chosen = useRef<{ card: string; id: string } | undefined>(undefined);
  /**
   * Their last spoken messages that started a task, the newest at the end. `by`: from which words,
   * the oldest ones when several went out as one message.
   */
  const spokenSends = useRef<
    {
      send: ChatState["pendingSend"];
      by: number;
      parts: readonly { by: number; text: string }[];
      key: string;
    }[]
  >([]);
  const answerCard = async (
    text: string,
    card: string | undefined,
  ): Promise<{ sent: boolean | "unsure" } | { rest: string; closed?: string }> => {
    const open = cardFor(controller?.getSnapshot().messages);
    const before = askedCard.current;
    if (card && open?.messageId !== card && before?.messageId === card) {
      // Answered elsewhere while they spoke: to the task that goes on it would mean something else.
      const chose =
        before.kind === "appChoice"
          ? appChoiceReply(text, botName)?.kind === "screen"
          : questionReply(text, before, botName)?.kind === "choose";
      if (!chose) return { rest: text };
      tell("settled");
      return { sent: true };
    }
    if (!peer || !open || open.messageId !== card) return { rest: text };
    if (open.kind === "appChoice") {
      const reply = appChoiceReply(text, botName);
      if (!reply) return { rest: text };
      if (reply.kind === "screen") {
        // Too old, or from before a restart: there is nothing to click any more.
        const left = await peer
          .call("computer.appChoice.get", { messageId: open.messageId }, { timeoutMs: 2000 })
          .then(
            ({ apps }) => apps.length > 0,
            (error) =>
              error instanceof Error && QUESTION_GONE.has(error.message) ? false : undefined,
          );
        // Answered or closed while that was asked: nothing is left to click either.
        const still = cardFor(controller?.getSnapshot().messages)?.messageId === card;
        tell(!still || left === false ? "settled" : left ? "clickScreen" : "noAppList");
        return { sent: true };
      }
      const outcome = await closeAppChoice(open.messageId);
      if (reply.rest)
        return { rest: reply.rest, ...(outcome === "failed" ? {} : { closed: open.messageId }) };
      tell(outcome === "closed" ? "dismissed" : outcome === "gone" ? "settled" : "closeFailed");
      return { sent: outcome === "failed" ? "unsure" : true };
    }
    const reply = questionReply(text, open, botName);
    if (!reply) return { rest: text };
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
    const id = crypto.randomUUID();
    chosen.current = { card: messageId, id };
    try {
      await peer.call(
        "execution.question.answer",
        {
          messageId,
          reply: { optionId: reply.optionId },
          spoken: true,
          voiceRun: { id, sentAt: Date.now() },
        },
        { timeoutMs: QUESTION_TIMEOUT_MS },
      );
      return { sent: true };
    } catch (error) {
      if (!(error instanceof Error && QUESTION_GONE.has(error.message))) return { sent: "unsure" };
      if (chosen.current?.id === id) chosen.current = undefined;
      // Answered elsewhere meanwhile: sent as a message it would start a second task.
      tell("settled");
      return { sent: true };
    }
  };
  const off = endConversation;
  /** Only the mode ends: a running task goes on, and cards stay where they are. */
  const leaveTaking = () => {
    onGoodbye({ botName, notice: "ended" });
    off();
  };
  // Off is off at once: words still waiting are not sent while the setting is being saved, and a
  // failed save does not open the microphone again.
  const [ended, setEnded] = useState(false);
  /** Nothing listens: words not yet on their way stay in the composer. */
  const deaf = useRef(false);
  useEffect(() => {
    const end = () => {
      deaf.current = true;
      setEnded(true);
    };
    window.addEventListener(CONVERSATION_END, end);
    return () => window.removeEventListener(CONVERSATION_END, end);
  }, []);
  /** Tasks ended by what the person said next. */
  const tookOver = useRef(new Map<string, NonNullable<ChatState["pendingSend"]>>());
  /**
   * The reply that was being written when they said something new. It is not read any further:
   * only what the task writes once it has their words is an answer to them.
   */
  const outdated = useRef<{ id: string; known: ReadonlySet<string> } | undefined>(undefined);
  const added = (list: readonly Message[]) => list.filter((message) => chatAddition(message));
  /** The words are taken. Returns the task that has nothing to do but write: it is ended for them. */
  const goOnWith = (text: string) => {
    // "Yes", "go on" and the like leave the answer as it is.
    if (bareAnswer(text) || spokenCommand(text, botName)) return undefined;
    const state = controller?.getSnapshot();
    const list = state?.messages ?? [];
    // Others may wait their turn behind the task that is answering: they are not ended for this.
    const active = state && activeRun(state);
    const reply = list.findLast(
      (message) => message.role === "assistant" && (!active || message.runId === active),
    );
    if (reply?.status !== "streaming") return undefined;
    outdated.current = { id: reply.id, known: new Set(added(list).map(({ id }) => id)) };
    // Steps wait while somebody speaks, so none can have begun meanwhile unseen.
    const steps = list.some(({ runId, tools }) => runId === reply.runId && !!tools?.length);
    const only = !steps && !live.current.computer && chat?.bot?.kind !== "agent" && !waiting;
    return only ? (reply.runId ?? undefined) : undefined;
  };
  const listens = !!peer && !!bound && !ended && !strayed;
  /** A stop has not arrived: what it was meant for must not go on because the talking is over. */
  const unstopped = useRef(false);
  const halt = async (meant?: string, send?: ChatState["pendingSend"], sends?: number) => {
    const run = meant ?? (send ? undefined : (runId ?? undefined));
    const failed = controller ? await controller.abort(run, send, sends) : [run, send];
    for (const target of failed) {
      if (!botId || !target) continue;
      unstopped.current = true;
      owe(typeof target === "string" ? { botId, stop: target } : { botId, send: target });
    }
    return !failed.length;
  };
  /**
   * Whether what was said to `run` is still for the task that runs now: the same one, the one their
   * own words started instead of it, or none at all. Without `run`, nothing ran when they began.
   */
  const sameRun = (run?: string) => {
    const state = controller?.getSnapshot();
    const active = (state && activeRun(state)) ?? undefined;
    if (!active || active === run) return true;
    let id = run;
    for (let next = id && tookOver.current.get(id); next; next = id && tookOver.current.get(id)) {
      if (next.runId === active) return true;
      if (next.runId === id) break;
      id = next.runId;
    }
    return !run && spokenSends.current.at(-1)?.send?.runId === active;
  };
  /** Taken when they begin to speak; called, it ends what it was said to, also in a chat left since. */
  const stopTarget = (meant?: string): StopTarget => {
    const state = controller?.getSnapshot();
    const run = meant ?? runId ?? (state && activeRun(state)) ?? lapsed?.runId;
    const send = run ? undefined : state?.pendingSend;
    const sends = state?.sends ?? 0;
    const open = cardFor(state?.messages);
    const answer = chosen.current;
    const earlier = spokenSends.current;
    const before = earlier.at(-1)?.send;
    // Said earlier and still on its way behind that task: its receipt may be lost.
    const behind = run && before && before === state?.pendingSend ? before : undefined;
    return async (then) => {
      const said = then?.said ?? saying.current;
      halted.current = Math.max(halted.current, said);
      const ends: Promise<boolean>[] = [];
      if (run) ends.push(halt(run, behind, sends));
      if (send) ends.push(halt(undefined, send, sends));
      // Speech is recognised in order: what was started since came from words before this stop.
      // Once the microphone was off, only what they had said by then.
      for (const item of spokenSends.current)
        if (item.send && item.by <= said && !earlier.includes(item) && item.send !== send) {
          // Words said after that stop had joined it: they are not sent again by themselves. While
          // it is still on its way, its whole text comes back anyway.
          const later = item.parts.filter(({ by }) => by > said).map(({ text }) => text);
          if (later.length && item.send.runId) spokenDraft.keep(item.key, later.join("\n"));
          ends.push(halt(undefined, item.send, sends));
        }
      const choice = then ? then.choice : chosen.current;
      if (choice && (choice !== answer || (!run && !send && !over(choice.id))))
        ends.push(halt(choice.id, undefined, sends));
      // The task ended on a choice of app and would go on with a click.
      if (open?.kind === "appChoice" && (await closeAppChoice(open.messageId)) === "failed") {
        tell("closeFailed");
        ends.push(Promise.resolve(false));
      }
      return (await Promise.all(ends)).every(Boolean);
    };
  };
  /** Whether that task has come to its end. */
  const over = (id: string) =>
    !!controller
      ?.getSnapshot()
      .messages.some(
        (message) =>
          message.runId === id && message.role === "assistant" && message.status !== "streaming",
      );
  const dispatchMessage = useMemo(() => {
    if (!listens || !chat?.bot?.isMain) return;
    // A blocked status check did not create a batch. Keep the original controls bound.
    const isDispatch = ({
      tool,
      denialReason,
    }: {
      tool: string;
      denialReason?: string | undefined;
    }) =>
      denialReason !== "dispatch_follow_up" &&
      (PI_DISPATCH_TOOLS as readonly string[]).includes(tool);
    const sending = new Set(activity.tools.filter(isDispatch).map((item) => item.messageId));
    return chat.messages.findLast(
      (message) => message.tools?.some(isDispatch) || sending.has(message.id),
    )?.id;
  }, [listens, chat?.bot?.isMain, chat?.messages, activity.tools]);
  const [reports] = useState(() => new DispatchReports());
  const [snapshot, setSnapshot] = useState<PiDispatchTarget[]>();
  const [reviewDraft, setReviewDraft] = useState("");
  const plan = useRef<
    | {
        key: string;
        draft: string;
        roster: string;
        last?: string | undefined;
        stops: number | undefined;
        until: number;
        id: number;
        ready: boolean;
        originalNameDraft?: string;
        question: string;
      }
    | undefined
  >(undefined);
  const checking = useRef(false);
  const clearPlan = useCallback(() => {
    plan.current = undefined;
    checking.current = false;
    setReviewDraft("");
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new chat, run, permission or microphone session invalidates the spoken suggestion.
  useEffect(() => {
    clearPlan();
  }, [botId, conversationId, listens, runId, approval?.id]);
  const dispatch = useDispatchSpeech(
    botId,
    conversationId,
    dispatchMessage,
    botName,
    setSnapshot,
    (item) => reports.read(item),
  );
  const namesAhead = useMemo(() => new VoiceRoster(), []);
  const loadNames = async () => {
    const bots = await peer
      ?.call("bots.list", { limit: 200 }, { timeoutMs: 1600 })
      .catch(() => undefined);
    return bots?.map(({ id, name }) => ({ id, name }));
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: candidates belong to one listening context only.
  useEffect(() => {
    const off = peer?.on("bots.changed", namesAhead.clear);
    return () => {
      off?.();
      namesAhead.clear();
    };
  }, [peer, namesAhead, botId, conversationId, target?.draftId, listens, approval?.id, runId]);
  const conversation = useConversation(listens, model, {
    prepareRoster(text) {
      if (
        !peer ||
        !chat?.bot?.isMain ||
        !listens ||
        running ||
        approval ||
        plan.current ||
        checking.current ||
        deaf.current ||
        cardFor(controller?.getSnapshot().messages)
      )
        return;
      if (text === undefined) namesAhead.begin(loadNames);
      else namesAhead.preview(text, loadNames);
    },
    reviewId: () => (checking.current ? 0 : plan.current?.id),
    dispatch: dispatch
      ? (text) => (plan.current || checking.current ? undefined : dispatch(text))
      : undefined,
    botId,
    speaks: canSpeak,
    botName,
    nameOnly: settings?.voiceNameOnly === true,
    running,
    draftPending: activity.approvals.some(
      (item) => item.botId === botId && item.status === "pending" && !!item.draft,
    ),
    async hold(holdId) {
      if (!peer || !botId) return false;
      try {
        await peer.call("computer.pause", { botId, holdId, by: "voice" });
      } catch {
        // It may have arrived all the same: it is given back like any other.
      }
      return true;
    },
    release(said, holdId, missed) {
      if (!peer || !botId) return;
      const failed = unstopped.current;
      const lost = failed || said;
      unstopped.current = false;
      void peer
        .call("computer.resume", {
          botId,
          holdId,
          by: "voice",
          ...(lost ? { said: lost } : {}),
          ...(missed || failed ? { lost: true as const } : {}),
        })
        .catch(() => owe({ botId, holdId }));
    },
    keep(text) {
      if (bound) spokenDraft.keep(draftKey(bound), text);
    },
    stopTarget: () => stopTarget(),
    async left(text, run, stop) {
      if (spokenCommand(text, botName) !== "stop") {
        if (bound) spokenDraft.keep(draftKey(bound), text);
        return;
      }
      if (stop) await stop();
      else if (run) await stopTarget(run)();
    },
    run: runId ?? undefined,
    stops: () => controller?.getSnapshot().stops ?? 0,
    started: () => ({ said: saying.current, choice: chosen.current }),
    tookOver: sameRun,
    sending: () => !!controller?.getSnapshot().pending || !!handing.current,
    pendingSend: () => controller?.getSnapshot().pendingSend,
    async command(command: SpokenCommand, run?: string) {
      const now = live.current;
      if (command === "stop" || command === "goodbye" || command === "mute") clearPlan();
      if (command === "mute") {
        setMuted(true);
        return "done";
      }
      if (command === "goodbye") {
        leaveTaking();
        return "done";
      }
      if (command === "resume") {
        // Said to a task that has ended meanwhile: the next one was not meant.
        // Nor is the one their own next words started: only words go over to that.
        if (runId && run !== runId) return "done";
        // With a card open "continue" answers it as little as "yes" does.
        const stood = !!runId && stoodStill.current === runId;
        if (!now.paused && !stood) {
          if (onApproval()) return "done";
          // A step may be waiting for this word after something they said did not get through.
          if (now.running) await resume();
          return "passed_on";
        }
        stoodStill.current = undefined;
        await resume();
        return "done";
      }
      if (command === "hush") {
        reports.reset();
        // The task goes on; the rest of what it writes is there to read.
        const reply = controller?.getSnapshot().messages.findLast((m) => m.role === "assistant");
        if (reply) hushed.current = reply.id;
        return "done";
      }
      if (command === "unclear") {
        const { state, pausedBy } = now.computer ?? {};
        // Held by these very words, it is one that acts.
        const acts =
          state === "background" ||
          state === "foreground" ||
          (state === "paused" && pausedBy === "voice");
        // Without steps to hold it is something said to the Bot like anything else.
        if (!now.running || !acts || !peer || !botId) return "passed_on";
        await standStill(peer, botId);
        tell("stopOrGoOn");
        return "done";
      }
      if (command === "stop") {
        // Awaited, so the held step ends with the run instead of being let go just before it.
        await stopTarget(run)();
        return "done";
      }
      // Nothing is running, or another task by now: there is nothing to hold.
      if (!now.running || !controller || !peer || !botId || (run && !sameRun(run))) return "done";
      await standStill(peer, botId);
      // Its next step will wait; what it is doing now, thinking or writing, goes on.
      const steps = controller
        .getSnapshot()
        .messages.some((message) => message.runId === runId && !!message.tools?.length);
      const acts =
        !!now.computer && ["background", "foreground", "paused"].includes(now.computer.state);
      return acts || steps ? "done" : "cannot_pause";
    },
    onCard: (card) => onApproval() || askAgain(card),
    asked: askedAt,
    replies(text, asked) {
      const now = asking.current;
      if (!now || (asked !== undefined && asked !== now.ask.read)) return undefined;
      return approvalReply(text, botName);
    },
    answerApproval: answerSpoken,
    card() {
      const open = cardFor(controller?.getSnapshot().messages);
      // App choices are never read out by the card, so they accept dismissals right away.
      if (!open || (open.kind !== "appChoice" && open.messageId !== told.current)) return undefined;
      askedCard.current = open;
      return open.messageId;
    },
    answers(text, card) {
      const open = cardFor(controller?.getSnapshot().messages);
      if (!open || open.messageId !== card) return undefined;
      if (open.kind === "appChoice") {
        const reply = appChoiceReply(text, botName);
        return reply?.kind === "screen" ? "again" : reply?.kind;
      }
      return questionReply(text, open, botName)?.kind;
    },
    async say(text, card, run, isListening) {
      setReviewDraft("");
      if (!bound) return false;
      const now = controller?.getSnapshot().conversationId;
      if (bound.conversationId && now && now !== bound.conversationId) {
        spokenDraft.keep(draftKey(bound), text);
        return false;
      }
      hushed.current = undefined;
      // Settled before sending: by the time a refusal arrives they may be talking to another chat.
      const { target } = bound;
      const key = draftKey(bound);
      // What a plain Enter in the composer does, minus anything drafted there.
      const isDraft = !!target.draftId && !conversationId;
      const stops = controller?.getSnapshot().stops;
      const own = ++saying.current;
      let parts = [{ by: own, text }];
      const currentTarget = () =>
        isListening() &&
        (parts[0]?.by ?? own) > halted.current &&
        stops === controller?.getSnapshot().stops &&
        sameRun(run) &&
        (!conversationId || controller?.getSnapshot().conversationId === conversationId);
      const send = async (said: string, card?: string): Promise<boolean | "unsure"> => {
        const answer = await answerCard(said, card);
        if ("rest" in answer && !currentTarget()) {
          spokenDraft.keep(key, answer.rest);
          return false;
        }
        if ("sent" in answer) {
          if (answer.sent !== true) spokenDraft.keep(key, said);
          if (answer.sent === "unsure")
            unsure.current.push({ chat: bound, key, text: said, before: [], card });
          return answer.sent;
        }
        let text = answer.rest;
        // "不用了，退下": nothing runs while a card waits, so there is nothing to stop either.
        const command = text === said ? undefined : spokenCommand(text, botName);
        if (command === "mute") {
          setMuted(true);
          return true;
        }
        if (command === "goodbye") leaveTaking();
        if (command === "stop" && !answer.closed) tell("closeFailed");
        if (command === "goodbye" || command === "stop") return true;
        if (live.current.lapsed) {
          onApproval();
          spokenDraft.keep(key, text);
          return false;
        }
        const previous = plan.current;
        // The legacy phrase is only meaningful for a pending name correction.
        if (confirmName(text) && !previous?.originalNameDraft) return false;
        if (
          !card &&
          chat?.bot?.isMain &&
          peer &&
          (previous || needsRoster(text) || voiceDelegation(text))
        ) {
          const { roster, names, suggestion } = await namesAhead.read(text, loadNames, !!previous);
          const last = controller?.getSnapshot().messages.at(-1)?.id;
          if ((previous || suggestion || needsVoiceReview(text, names)) && botId) {
            const active = () =>
              currentTarget() &&
              !deaf.current &&
              !liveApproval.current &&
              !live.current.running &&
              !live.current.lapsed &&
              !cardFor(controller?.getSnapshot().messages) &&
              last === controller?.getSnapshot().messages.at(-1)?.id;
            const invalid = () => {
              clearPlan();
              setReviewDraft(t("voice.conversation.changedPlan"));
              return false;
            };
            if (!roster || run || approval || !active()) {
              if (!previous) spokenDraft.keep(key, text);
              return invalid();
            }
            const rosterId = rosterKey(roster);
            if (
              previous &&
              (previous !== plan.current ||
                previous.key !== key ||
                previous.stops !== stops ||
                previous.last !== last ||
                previous.roster !== rosterId ||
                performance.now() > previous.until ||
                !spokenDraft.matches(key, previous.draft))
            )
              return invalid();
            if (previous && voiceNo(text)) {
              if (previous.originalNameDraft) {
                if (!spokenDraft.replace(key, previous.draft, previous.originalNameDraft))
                  return invalid();
              } else spokenDraft.sent(key, previous.draft);
              clearPlan();
              if (canSpeak) void conversation.speak(t("voice.conversation.cancelPlan"));
              return true;
            }
            // A unique phonetic match needs no model rewrite. The editor and the eventual
            // send share one immutable proposal, guarded by the same review ID as a batch.
            if (suggestion) {
              if (!spokenDraft.replace(key, "", suggestion.corrected)) {
                spokenDraft.keep(key, text);
                return invalid();
              }
              plan.current = {
                key,
                draft: suggestion.corrected,
                originalNameDraft: text,
                roster: rosterId,
                last,
                stops,
                until: performance.now() + 30000,
                id: own,
                ready: true,
                question: "",
              };
              const bot = suggestion.name;
              setReviewDraft(t("voice.conversation.nameReview", { bot }));
              if (canSpeak) void conversation.speak(t("voice.conversation.nameRead", { bot }));
              return false;
            }
            if (previous && voiceYes(text) && previous.ready) {
              if (!spokenDraft.sent(key, previous.draft)) return invalid();
              clearPlan();
              text = previous.draft;
              parts = [{ by: own, text }];
            } else {
              const base = previous?.draft ?? text;
              if (!previous && !spokenDraft.replace(key, "", base)) {
                spokenDraft.keep(key, text);
                return invalid();
              }
              if (previous && voiceYes(text)) {
                setReviewDraft(previous.question || t("voice.conversation.checkPlan"));
                if (canSpeak && previous.question) void conversation.speak(previous.question);
                return false;
              }
              const amendment = previous ? text : "";
              checking.current = true;
              setReviewDraft(t("voice.conversation.checking"));
              const normalized = rosterDraft(base, names);
              const reviewed = await peer
                .call(
                  "teams.reviewVoice",
                  {
                    botId,
                    ...(conversationId ? { conversationId } : {}),
                    transcript: normalized,
                    ...(amendment ? { amendment } : {}),
                  },
                  { timeoutMs: 20500 },
                )
                .catch(() => null);
              if (!checking.current || !active() || !spokenDraft.matches(key, base))
                return invalid();
              const candidate = reviewed && reviewCandidate(normalized, amendment, reviewed, names);
              const localDraft = reviewCandidate(
                base,
                "",
                { draft: normalized, question: "" },
                names,
              );
              const draft = candidate?.draft ?? localDraft?.draft ?? base;
              if (!spokenDraft.replace(key, base, draft)) return invalid();
              const question = candidate
                ? candidate.question
                : reviewed?.question && safeToSay(reviewed.question)
                  ? reviewed.question
                  : amendment
                    ? t("voice.conversation.retryChange")
                    : !localDraft
                      ? t("voice.conversation.whichName")
                      : t("voice.conversation.reviewDetails");
              const next = {
                key,
                draft,
                roster: rosterId,
                last,
                stops,
                until: performance.now() + 90000,
                id: own,
                ready: !question,
                question,
              };
              plan.current = next;
              checking.current = false;
              setReviewDraft(question || t("voice.conversation.checkPlan"));
              if (canSpeak)
                void conversation.speak(question || t("voice.conversation.readPlan", { draft }));
              return false;
            }
          } else if (!currentTarget() || !roster || reviewDelegation(text, names)) {
            spokenDraft.keep(key, text);
            if (currentTarget()) {
              const notice = t("voice.conversation.reviewDraft");
              setReviewDraft(notice);
              if (canSpeak) void conversation.speak(notice);
            }
            return false;
          }
        }
        const written = goOnWith(text);
        if (written) {
          controller?.takeOver(written);
        }
        const before = controller?.getSnapshot();
        const passedOver = cardFor(before?.messages);
        // Only this message: another one may be on its way, and this one refused for it.
        const posted = controller?.send(
          text,
          [],
          undefined,
          waiting ? "queue" : chat?.bot?.kind === "agent" ? "followUp" : "steer",
          isDraft ? bound.draft?.mode : undefined,
          undefined,
          isDraft ? bound.draft?.options : undefined,
          bareAnswer(text) ? "answer" : "words",
          (send) => {
            const by = parts[0]?.by ?? own;
            spokenSends.current = [...spokenSends.current.slice(-31), { send, by, parts, key }];
            if (written) tookOver.current.set(written, send);
          },
        );
        const sent = await posted?.catch(() => undefined);
        const after = controller?.getSnapshot();
        if (sent || (after && arrived(after.messages, text, before?.messages ?? []))) {
          spokenDraft.sent(key, text);
          // Local receipt replies don't start a model run, so the normal end-of-run
          // narrator won't see them. Only speak the answer paired with this utterance.
          const reply = after?.messages.at(-1);
          const usage = reply?.usage;
          if (
            canSpeak &&
            currentTarget() &&
            !deaf.current &&
            !liveApproval.current &&
            reply?.role === "assistant" &&
            !reply.runId &&
            reply.status === "done" &&
            usage &&
            typeof usage === "object" &&
            "piDispatchReply" in usage &&
            usage.piDispatchReply === true &&
            "chatReplyTo" in usage &&
            after?.messages.at(-2)?.id === usage.chatReplyTo &&
            after?.messages.at(-2)?.content === text &&
            !before?.messages.some((m) => m.id === reply.id)
          ) {
            const line = receiptSpeech(
              reply.content.replace(/^[^\n]+(?:已返回结果|returned a result)[^\n]*\n/u, ""),
            );
            if (line) void conversation.speak(spokenFigures(line));
          }
          // They went on to something else. Closing the card starts nothing; only the message that
          // has arrived does. Were it lost, the question would still be there to answer.
          // App choices end in the brain as soon as a new user message arrives.
          if (passedOver?.kind === "question" && passedOver.messageId !== answer.closed)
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
      // Not on its way yet: people pause between sentences, and one message says it all. Words
      // from before a stop are not sent any more, so nothing joins those.
      if (
        ahead?.isListening() &&
        ahead.run === run &&
        ahead.card === card &&
        !ahead.begun &&
        !ahead.alone &&
        !alone &&
        ahead.stops === stops
      ) {
        ahead.text += `\n${text}`;
        ahead.parts.push(...parts);
        parts = ahead.parts;
        ahead.send = send;
        return ahead.done;
      }
      const entry: NonNullable<typeof handing.current> = {
        controller,
        isListening,
        text,
        card,
        send,
        alone,
        stops,
        run,
        begun: false,
        parts,
        done: Promise.resolve(false),
      };
      const go = (): Promise<boolean | "unsure"> => {
        entry.begun = true;
        // Also when the microphone was closed while they waited behind another message.
        if (!deaf.current && currentTarget()) return entry.send(entry.text, entry.card);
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
  const { speak, phase, muted, setMuted, notice, dismiss, speaking, heard, quiet, silence } =
    conversation;
  const { unsent, undo, answered, caption } = conversation;
  const mutedNow = useRef(muted);
  mutedNow.current = muted;
  useEffect(() => {
    deaf.current = !listens || muted;
    if (deaf.current) {
      clearPlan();
    }
    return () => {
      deaf.current = true;
    };
  }, [listens, muted, clearPlan]);

  // The task was stopped, by whichever button: words still waiting for their undo are not sent.
  const stops = chat?.stops;
  const stoppedRuns = chat?.stoppedRuns;
  const stopped = useRef({ controller, stops });
  const takeBack = useEffectEvent(() => {
    if (conversation.waitingAfter(stops)) return;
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

  // How far each reply has been said out loud.
  const spoken = useRef(new Map<string, PieceState>());
  const lastProgress = useRef(0);
  // Completed hand-offs have their own idle, redaction and deduplication checks.
  const last = chat?.messages.findLast(
    ({ role, usage }) =>
      role === "assistant" &&
      !(
        usage &&
        typeof usage === "object" &&
        ("piDispatchResult" in usage || "piDispatchReply" in usage)
      ),
  );
  const listeningNow = phase === "hearing" || phase === "thinking";

  useDispatchReports(
    reports,
    snapshot,
    dispatchMessage,
    listens && canSpeak && !muted,
    running || phase !== "listening" || speaking || !!askId || !!question || !!unsent || paused,
    stops ?? 0,
    speak,
  );

  // Before the effects that read replies out: the same change may stop the task and end its reply.
  useEffect(() => {
    if (stoppedRuns?.length) silence(stoppedRuns);
  }, [stoppedRuns, silence]);

  const wasStopped = (message: Message) => {
    if (message.runId && stoppedRuns?.includes(message.runId)) return true;
    // A task that waits for the person ends like this too, and says what it waits for.
    const { usage } = message;
    const waits = !!usage && typeof usage === "object" && "executionPause" in usage;
    return message.status === "aborted" && !(waits && usage.executionPause);
  };
  /** Says what is new in a reply; while it is too soon for that, how long it is still to wait. */
  const narrate = useEffectEvent((message: Message, finished: boolean): number | undefined => {
    // An answer that ends while a sound is heard waits for what the sound was.
    if (!canSpeak || phase === "thinking" || (listeningNow && !finished)) return;
    if (asking.current?.reading) return;
    const before = spoken.current.get(message.id);
    if (wasStopped(message) || hushed.current === message.id) return;
    const old = outdated.current;
    if (old?.id === message.id) {
      // Up to where the task got their words, all of it is from before.
      spoken.current.set(message.id, {
        ...(before ?? FRESH),
        from: message.content.length,
        full: false,
        used: 0,
      });
      const read = added(chat?.messages ?? []).some(
        (item) =>
          !old.known.has(item.id) &&
          item.runId === message.runId &&
          chatAddition(item)?.state !== "queued",
      );
      if (read) outdated.current = undefined;
      return;
    }
    // The choice card at its end is read out instead (below).
    if (finished && question?.messageId === message.id) return;
    // A new report while the task runs comes no sooner than this after the last one.
    const since = Date.now() - lastProgress.current;
    if (!finished && !before?.used && since < PROGRESS_GAP_MS) return PROGRESS_GAP_MS - since;
    const { lines, state } = nextPieces(
      before ?? FRESH,
      message.content,
      finished,
      ANSWER_MAX_CHARS,
    );
    spoken.current.set(message.id, state);
    if (!lines.length) return;
    if (!before?.used && !finished) lastProgress.current = Date.now();
    for (const line of lines) void speak(line, true, message.runId ?? undefined, message.id);
  });

  // While the reply is being written: each sentence as soon as it is complete. A streamed message
  // is replaced as it grows, so `last` changes with its text.
  // biome-ignore lint/correctness/useExhaustiveDependencies: what was held back while they spoke comes after
  useEffect(() => {
    if (!running || !last) return;
    const wait = narrate(last, false);
    if (!wait) return;
    const timer = setTimeout(() => narrate(last, false), wait);
    return () => clearTimeout(timer);
  }, [running, last, listeningNow]);

  const replyEnded = useEffectEvent((message: Message | undefined) => {
    if (!message || !wasStopped(message)) answered();
    if (message) narrate(message, true);
  });
  // The reply finished: say how it starts. Moving to an idle chat is not a finished reply.
  const was = useRef({ bound, running });
  const [silenced, setSilenced] = useState<string>();
  useEffect(() => {
    if (was.current.bound !== bound) setSilenced(undefined);
    else if (was.current.running && !running) {
      replyEnded(last);
      setSilenced(last && leftMuted(last) ? last.id : undefined);
    }
    was.current = { bound, running };
  }, [bound, running, last]);
  const computerMuted = useComputerMuted(!running && !!silenced && last?.id === silenced);

  // Waiting for the person's OK: a fixed line, said once per card.
  // An approval of this chat is read out with what it would do, once they are not speaking.
  const asked = useRef<string | undefined>(undefined);
  const cardStopped = !!approval?.runId && !!stoppedRuns?.includes(approval.runId);
  const spokenCard = alone && !cardStopped ? approval : undefined;
  const basis = spokenCard && spokenBasis(spokenCard);
  useEffect(() => {
    if (!canSpeak || !askId || spokenCard || cardStopped || asked.current === askId) return;
    asked.current = askId;
    void speak(t("voice.conversation.say.confirm", { bot: botName }));
  }, [askId, spokenCard, cardStopped, canSpeak, botName, speak, t]);
  const putApproval = useEffectEvent(() => {
    const now = asking.current;
    if (!spokenCard) {
      // The card is gone: nothing more is said about it.
      if (now?.reading && now.run) silence([now.run]);
      asking.current = undefined;
      setShownAsk(undefined);
      return;
    }
    if (muted || paused) return;
    if (now?.ask.read !== basis) void putAsk(spokenCard);
    // Broken off by a noise or another line: said again as soon as it is quiet.
    else if (now && !now.reading && !now.heard && now.reads < ASK_READS) void readAsk();
  });
  const calm = phase === "listening" && !speaking;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each of these is a reason to look again
  useEffect(() => {
    if (!basis || calm || muted || paused) putApproval();
  }, [basis, calm, muted, paused, askTurn]);
  useEffect(
    () => () => {
      asking.current = undefined;
      liveApproval.current = undefined;
    },
    [],
  );
  useEffect(() => {
    if (!answeredNow) return;
    const timer = setTimeout(() => setAnsweredNow(undefined), ANSWERED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [answeredNow]);

  // A choice card that comes up while they talk is read out, once; one from before is not, they
  // have seen it. From then on they can answer it.
  const talking = useRef<{ chat: ConversationChat; since: number; ran: boolean } | undefined>(
    undefined,
  );
  const readOut = useRef<string | undefined>(undefined);
  const cardRun = useEffectEvent((messageId: string) => {
    const run = chat?.messages.find(({ id }) => id === messageId)?.runId ?? undefined;
    return { run, stopped: !!run && !!stoppedRuns?.includes(run) };
  });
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
    const { run: of, stopped } = cardRun(messageId);
    if (!canSpeak || before || stopped) told.current = messageId;
    else
      void speak(questionLine(question, t), true, of).finally(() => {
        told.current = messageId;
      });
  }, [bound, running, askId, question, canSpeak, speak, t]);

  const state: VoiceConversationState =
    muted && listens
      ? "muted"
      : phase === "off" || phase === "starting"
        ? phase
        : speaking
          ? "speaking"
          : paused && !listeningNow
            ? "paused"
            : phase;

  // With the computer muted nobody hears the answer that says so.
  const shownNotice = answeredNow ?? notice ?? (computerMuted ? "computer_muted" : undefined);

  // The settings page covers the chat and its band.
  const onPage = bands > 0 && !settingsOverlay;
  const islandCard = useMemo(() => {
    if (!shownAsk) return undefined;
    const { id: approvalId, text, risky, line, told } = shownAsk;
    return {
      approvalId,
      note: !told ? line : t(`voice.conversation.card.${muted ? "click" : "how"}`),
      ...(text ? { text } : {}),
      ...(risky ? { confirmLabel: t("voice.conversation.card.confirm") } : {}),
    };
  }, [shownAsk, muted, t]);
  const shown = !!bound;
  const islandCaption =
    caption &&
    settings?.liveIsland !== false &&
    (hostPlatform() === "darwin" || hostPlatform() === "win32") &&
    !shownNotice &&
    !islandCard &&
    !unsent
      ? caption
      : undefined;
  useEffect(() => {
    window.pibotVoice?.presence(
      shown
        ? {
            botName: botName.slice(0, 200),
            ...(islandCaption
              ? { caption: { text: islandCaption.text, final: islandCaption.final } }
              : {}),
            state,
            ...(shownNotice ? { notice: shownNotice } : {}),
            // For the undo on the live island; gone again the moment it is sent or taken back.
            ...(unsent ? { unsent: unsent.slice(0, HEARD_SHOWN_CHARS) } : {}),
            onPage,
            ...(islandCard ? { card: islandCard } : {}),
          }
        : null,
    );
  }, [shown, botName, state, shownNotice, unsent, onPage, islandCard, islandCaption]);
  /** A click on the island's card: for what it showed, and only while that is still the card. */
  const clicked = useEffectEvent((id: string, decision: "allow" | "deny") => {
    const to = liveApproval.current;
    if (to?.id !== id || shownAsk?.id !== id || spokenBasis(to) !== shownAsk.read) return;
    if (decision === "allow" && !shownAsk.text) return;
    void answerAs(to, decision);
  });
  useEffect(
    () =>
      window.pibotVoice?.onAction((action) => {
        if (typeof action === "object") clicked(action.approvalId, action.decision);
        else if (action === "off") off();
        else if (action === "undo") undo();
        else setMuted(action === "mute");
      }),
    [setMuted, undo],
  );

  const follow = useCallback(
    (shown: ConversationChat) =>
      setBound((now) => {
        if (now && !sameChat(now, shown)) return now;
        // A page that is still loading does not know yet which topic it shows.
        return shown.conversationId || !now?.conversationId
          ? shown
          : { ...shown, conversationId: now.conversationId };
      }),
    [setBound],
  );
  const endForOther = useCallback(() => {
    onGoodbye({ botName, notice: "other_chat" });
    off();
  }, [onGoodbye, botName]);
  useEffect(() => {
    if (strayed) endForOther();
  }, [strayed, endForOther]);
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
      reviewDraft,
      heard,
      caption,
      unsent,
      undo,
      muted,
      speaking,
      paused,
      follow,
      endForOther,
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
      reviewDraft,
      heard,
      caption,
      unsent,
      undo,
      muted,
      speaking,
      paused,
      follow,
      endForOther,
      showBand,
      showComposer,
      setMuted,
      quiet,
      dismiss,
      resume,
    ],
  );
  useEffect(() => publish(value), [publish, value]);
  useEffect(() => () => publish(null), [publish]);
  return null;
}
