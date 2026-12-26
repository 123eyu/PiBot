import { chatController, chatReadCache, readCurrentTopic } from "@pibot/client-core";
import type { Bot } from "@pibot/protocol";
import { useNavigation, useRpc, useSettings, useWorkspace } from "@pibot/renderer-kit";
import { useCallback, useEffect, useEffectEvent, useRef } from "react";
import type { QuickAskTalkCommand, QuickAskTalk as TalkState } from "../../../shared/quick-ask.ts";
import { dmDraftKey } from "../chat/composer/composer-drafts.tsx";
import {
  type ConversationChat,
  useStartConversation,
  useVoiceConversation,
} from "../voice/ConversationProvider.tsx";
import {
  CONVERSATION_END,
  useConversationReady,
  useVoiceInput,
} from "../voice/use-voice-status.ts";
import { LAST_BOT_KEY, readStorage } from "./quick-ask-storage.ts";

function canTalk(bot: Bot) {
  return !bot.archivedAt && bot.category !== "image";
}

function chatFor(botId: string, topicId?: string): ConversationChat {
  return {
    target: { botId, ...(topicId ? { topicId } : {}) },
    botId,
    conversationId: topicId,
    composerKey: dmDraftKey(botId, topicId),
  };
}

const TOPIC_WAIT_MS = 5000;

function pickLastBot(bots: readonly Bot[]): Bot | undefined {
  const usable = bots.filter(canTalk);
  const lastId = readStorage(LAST_BOT_KEY);
  // The one chosen last can't be talked to: who gets the words is then the person's to say.
  if (lastId) return usable.find((bot) => bot.id === lastId);
  return usable.find((bot) => bot.isMain) ?? usable[0];
}

/**
 * Carries the quick-ask panel's button and the shortcut to conversation mode, and tells the panel
 * what the microphone is doing.
 */
export function QuickAskTalk() {
  const conversation = useVoiceConversation();
  const { start, cancel, ending, starting, choices } = useStartConversation();
  const { ready } = useConversationReady();
  const { status } = useVoiceInput();
  const { peer } = useRpc();
  const { settings } = useSettings();
  const { bots } = useWorkspace();
  const { openSettings, view } = useNavigation();
  const looking = useRef(0);

  // A start on its way counts as talking: the next press takes it back.
  const chat = conversation?.bound ?? starting;
  const state: TalkState["state"] | undefined = !status
    ? undefined
    : chat
      ? "talking"
      : status.engine === "unavailable" || !bots.some(canTalk)
        ? "unsupported"
        : settings?.voiceInput !== true
          ? "voice_off"
          : ready
            ? "ready"
            : "no_models";
  const talkingBotId = chat?.botId;
  const report = useCallback(() => {
    if (!state) return;
    window.pibot?.quickAsk?.pushTalk({ state, ...(talkingBotId ? { botId: talkingBotId } : {}) });
  }, [state, talkingBotId]);
  useEffect(report, [report]);

  /**
   * The very chat the words go to, settled before the first of them. A chat of this Bot that is on
   * the page is that one; otherwise its current topic, asked for now: what was open earlier may
   * still be at work in another.
   */
  const chatOf = async (botId: string): Promise<ConversationChat> => {
    // A page without a Bot shows the main one.
    const onPage = view.botId ?? bots.find((bot) => bot.isMain)?.id;
    if (view.name === "chat" && !view.groupId && onPage === botId) {
      if (view.topicId) return chatFor(botId, view.topicId);
      const { draftId } = view;
      const target = { ...(view.botId ? { botId } : {}), ...(draftId ? { draftId } : {}) };
      const shown = peer && chatController(peer, target).getSnapshot().conversationId;
      if (shown) return chatFor(botId, shown);
      if (draftId)
        return {
          target: { botId, draftId },
          botId,
          conversationId: undefined,
          composerKey: dmDraftKey(botId, draftId),
        };
    }
    if (!peer) return chatFor(botId);
    const signal = AbortSignal.timeout(TOPIC_WAIT_MS);
    return chatFor(botId, await readCurrentTopic(peer, chatReadCache(peer), botId, signal));
  };
  /** The lookup under way, and the choices made on a page before it. */
  const pending = useRef<number | undefined>(undefined);
  const begin = useEffectEvent((mine: number, next: ConversationChat | undefined) => {
    // Ended or started again meanwhile.
    if (looking.current !== mine) return;
    const before = pending.current;
    pending.current = undefined;
    // They have chosen another chat on its page meanwhile, or nothing can start.
    if (before !== choices.count || !next || !(ready || conversation) || !start(next)) report();
  });
  // Switched off meanwhile, anywhere: the lookup must not switch it on again.
  useEffect(() => {
    const end = () => {
      looking.current++;
      pending.current = undefined;
    };
    window.addEventListener(CONVERSATION_END, end);
    return () => window.removeEventListener(CONVERSATION_END, end);
  }, []);

  const handleTalk = useEffectEvent((command: QuickAskTalkCommand) => {
    looking.current++;
    pending.current = undefined;
    if (command.action === "settings") return openSettings("voice");
    if (command.action === "end" || (command.action === "toggle" && chat && !ending())) {
      // Without a connection "off" cannot be saved yet: `cancel` keeps it off and saves it later.
      if (conversation && peer) conversation.off();
      // Also a start this has not been rendered with yet.
      else {
        cancel();
        report();
      }
      return;
    }
    const bot =
      command.action === "start"
        ? bots.find((item) => item.id === command.botId && canTalk(item))
        : pickLastBot(bots);
    if (!bot && command.action === "toggle" && state)
      return window.pibot?.quickAsk?.pushTalk({ state, choose: true });
    // The main process expects talking now: if nothing has changed here, say it again.
    if (!bot || !(ready || conversation)) return report();
    if (conversation && !ending()) return conversation.endForOther();
    // An earlier start must not open its microphone while this one is being looked up.
    if (starting) cancel();
    const mine = looking.current;
    pending.current = choices.count;
    void chatOf(bot.id).then(
      (next) => begin(mine, next),
      () => begin(mine, undefined),
    );
  });

  useEffect(() => window.pibot?.quickAsk?.onTalk((command) => handleTalk(command)), []);

  return null;
}
