import {
  type GroupConversation,
  mentionOptions,
  mentionQuery,
  pickedMentions,
} from "@pibot/client-core";
import {
  type Bot,
  type ChatAdditionMode,
  type ChatNotice,
  type Message,
  resolveGroupMentions,
  slashHelpRequest,
} from "@pibot/protocol";
import {
  BotAvatar,
  FastRouteNote,
  LayoutHint,
  useNavigation,
  useT,
  useWorkspace,
} from "@pibot/renderer-kit";
import { Button, Icon, IconButton } from "@pibot/ui";
import { type MutableRefObject, type ReactNode, useEffect, useId, useRef, useState } from "react";
import chatStyles from "../../chat/chat.module.css";
import { AdditionQueueStrip } from "../../chat/composer/AdditionQueueStrip.tsx";
import {
  AttachmentButton,
  AttachmentDrafts,
  AttachmentDropOverlay,
  AttachmentIssues,
  AttachmentProgress,
} from "../../chat/composer/Attachments.tsx";
import { ComposerControls } from "../../chat/composer/ComposerControls.tsx";
import {
  groupDraftKey,
  useComposerDraft,
  useDraftTopicOptions,
} from "../../chat/composer/composer-drafts.tsx";
import { shouldSend } from "../../chat/composer/input.ts";
import { ModeSwitch } from "../../chat/composer/ModeSwitch.tsx";
import {
  NextReplyField,
  useNextReplySuggestion,
} from "../../chat/composer/NextReplySuggestion.tsx";
import { SendOptions } from "../../chat/composer/SendOptions.tsx";
import { SendPending } from "../../chat/composer/SendPending.tsx";
import { useSkillCommands } from "../../chat/composer/SkillCommands.tsx";
import { useAttachmentDrop } from "../../chat/composer/useAttachmentDrop.ts";
import { useAttachments } from "../../chat/composer/useAttachments.ts";
import { useInputHistory } from "../../chat/composer/useInputHistory.ts";
import { useTextareaHeight } from "../../chat/composer/useTextareaHeight.ts";
import { ReplyDraft, useMessageReply } from "../../chat/messages/MessageReply.tsx";
import { RunStatusNotice } from "../../chat/status/RunStatusNotice.tsx";
import { YoloBadgeHost } from "../../chat/status/YoloBadgeHost.tsx";
import { ExecutionPanel } from "../../execution/ExecutionPanel.tsx";
import { useExecution } from "../../execution/workspace.tsx";
import {
  OFFLINE_SEND_SETTLED,
  type OfflineReceipt,
  useOfflineSends,
} from "../../global-state/offline-sends.tsx";
import { VoiceButton } from "../../voice/VoiceButton.tsx";
import type { PublicRun } from "../data.ts";
import styles from "../group.module.css";
import type { useGroupExecutionMode } from "../tasks/use-group-execution-mode.ts";
import { groupSendTarget } from "./send-target.ts";
import { useAgentImageCapabilities } from "./use-agent-image-capabilities.ts";

export function GroupComposer({
  controller,
  groupMode,
  messages,
  notices,
  members,
  images,
  disabled,
  waiting = false,
  thread,
  accepted,
  beforeSend,
  models,
  conversationId,
  draftFeedbackRef,
  fillRef,
  retryRef,
  topicTools,
  statusBar,
  stopAll,
  stopping,
  stopError,
  draft = false,
  runs,
  cycleId,
  coordinatorBotId,
  threadBotId,
  dropTargetName,
  openMembers,
}: {
  controller: GroupConversation;
  groupMode: ReturnType<typeof useGroupExecutionMode>;
  runs: PublicRun[];
  cycleId?: string | null;
  coordinatorBotId?: string;
  threadBotId?: string;
  dropTargetName?: string;
  openMembers?: () => void;
  messages: Message[];
  notices: ChatNotice[];
  members: Bot[];
  images: boolean;
  disabled: boolean;
  waiting?: boolean;
  thread: boolean;
  accepted(): void;
  beforeSend(): void;
  models(): void;
  conversationId?: string;
  topicTools?: ReactNode;
  /** Maintainers 2026-11-20: the plan's pause / continue bar, shown above the mode row. */
  statusBar?: ReactNode;
  stopAll?: () => void;
  stopping?: boolean;
  stopError?: string;
  draft?: boolean;
  draftFeedbackRef?: MutableRefObject<((conversationId: string, text: string) => void) | undefined>;
  /** Quick starts fill the draft (replacing an empty one, else added below it), never send. */
  fillRef?: MutableRefObject<((text: string) => void) | undefined>;
  /** Resends the current unsent draft after a recoverable error (e.g. Keychain denial). */
  retryRef?: MutableRefObject<(() => void) | undefined>;
}) {
  const t = useT();
  const workspace = useWorkspace();
  const offline = useOfflineSends();
  const { navigate } = useNavigation();
  useEffect(() => {
    const reload = (event: Event) => {
      const detail = (event as CustomEvent<OfflineReceipt>).detail;
      if (detail.groupId !== controller.target.groupId) return;
      if (detail.conversationId === controller.target.conversationId) void controller.refresh();
      else if (draft && detail.draftId === controller.target.draftId && detail.conversationId)
        navigate({ name: "chat", groupId: detail.groupId, topicId: detail.conversationId });
    };
    window.addEventListener(OFFLINE_SEND_SETTLED, reload);
    return () => window.removeEventListener(OFFLINE_SEND_SETTLED, reload);
  }, [controller, draft, navigate]);
  const reply = useMessageReply();
  const [additionTargetError, setAdditionTargetError] = useState<"ambiguous" | "unavailable">();
  const pendingAddition = controller.getSnapshot().appendUncertain;
  const recipient = () => {
    const explicit = resolveGroupMentions(
      members,
      text,
      pickedMentions(text, picks.current, members),
    );
    return {
      ...groupSendTarget({
        runs,
        groupId: controller.target.groupId,
        conversationId: controller.target.conversationId,
        cycleId,
        coordinatorBotId,
        thread,
        explicit,
      }),
      explicit,
    };
  };
  const id = useId();
  const inputHintId = `${id}-input-hint`;
  const [text, setText] = useComposerDraft(
    controller.peer,
    groupDraftKey(
      controller.target.groupId,
      controller.target.draftId ?? controller.target.conversationId,
      controller.target.threadId,
    ),
  );
  const [, , clearDraftOptions] = useDraftTopicOptions(
    controller.peer,
    controller.target.draftId
      ? groupDraftKey(controller.target.groupId, controller.target.draftId)
      : undefined,
  );
  const [caret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [selected, setSelected] = useState(0);
  const textarea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!draftFeedbackRef || !conversationId) return;
    const append = (sourceId: string, feedback: string) => {
      if (sourceId !== conversationId) return;
      setText((current) => (current ? `${current}\n\n${feedback}` : feedback));
      textarea.current?.focus();
    };
    draftFeedbackRef.current = append;
    return () => {
      if (draftFeedbackRef.current === append) draftFeedbackRef.current = undefined;
    };
  }, [draftFeedbackRef, conversationId, setText]);
  useEffect(() => {
    if (!fillRef) return;
    const fill = (example: string) => {
      setText((current) => (current.trim() ? `${current}\n\n${example}` : example));
      textarea.current?.focus();
    };
    fillRef.current = fill;
    return () => {
      if (fillRef.current === fill) fillRef.current = undefined;
    };
  }, [fillRef, setText]);
  const composing = useRef(false);
  const picks = useRef<{ id: string; name: string }[]>([]);
  const frame = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    },
    [],
  );
  useTextareaHeight(textarea, text);
  const history = useInputHistory(
    controller.target.conversationId,
    messages,
    text,
    setText,
    textarea,
  );
  const agentImages = useAgentImageCapabilities(
    controller.peer,
    members,
    controller.target.conversationId,
  );
  const agents = members.filter((bot) => bot.kind === "agent");
  // Like catalog models, only one eligible member needs to accept images to admit a draft.
  // The run checks the actual recipient, including agents that have not initialized yet.
  const acceptsImages = images || agents.some((bot) => agentImages[bot.id] !== false);
  const attachments = useAttachments(
    acceptsImages,
    disabled,
    [],
    agents.map((bot) => bot.name).join(", ") || undefined,
  );
  const owners = members.filter((bot) => bot.category !== "image" && !bot.archivedAt);
  const fixedConnectionOwnerId = thread ? threadBotId : reply?.draft?.message.botId;
  const defaultConnectionOwnerId = fixedConnectionOwnerId ?? coordinatorBotId;
  const connectionOwners = owners
    .filter(
      (bot) =>
        bot.kind !== "agent" &&
        (thread || fixedConnectionOwnerId ? bot.id === fixedConnectionOwnerId : true),
    )
    .sort(
      (a, b) =>
        Number(b.id === defaultConnectionOwnerId) - Number(a.id === defaultConnectionOwnerId),
    );
  const skillCommands = useSkillCommands({
    owners: owners.filter(
      (bot) =>
        bot.kind !== "agent" && (!fixedConnectionOwnerId || bot.id === fixedConnectionOwnerId),
    ),
    connectionOwners,
    defaultConnectionOwnerId,
    readOnly: groupMode.mode === "plan",
    groupId: controller.target.groupId,
    text,
    edit: history.edit,
    textarea,
    disabled: disabled || attachments.reading,
  });
  const drop = useAttachmentDrop(attachments.add);
  const execution = useExecution();
  const scope =
    execution?.conversationId === controller.target.conversationId ? execution.topics : [];
  const nextReply = useNextReplySuggestion({
    conversationId: controller.target.conversationId,
    messages,
    topics: scope,
    notices,
    completion: skillCommands.helpCompletion,
    completionHidden: disabled || attachments.reading || !!attachments.drafts.length,
    hidden:
      disabled ||
      attachments.reading ||
      !!attachments.drafts.length ||
      !!reply?.draft ||
      messages.some((message) => message.status === "streaming") ||
      scope.some((topic) =>
        topic.tasks.some((task) => ["queued", "running", "stopping"].includes(task.status)),
      ),
    text,
    edit: history.edit,
    textarea,
  });
  const query = !thread && !dismissed && !composing.current ? mentionQuery(text, caret) : undefined;
  const matchingMembers = query !== undefined && !disabled ? mentionOptions(query, members) : [];
  const nonMembers =
    openMembers && query?.trim() && !disabled
      ? mentionOptions(query, workspace.bots)
          .filter((bot) => !members.some((member) => member.id === bot.id))
          .slice(0, 8)
      : [];
  const everyone = t("group.mentionEveryone");
  const showEveryone =
    query !== undefined &&
    !disabled &&
    everyone.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) &&
    members.length > 0;
  const everyoneBots = showEveryone ? members.filter((member) => !member.archivedAt) : [];
  const everyoneTokens = everyoneBots.map((member) => `@${member.name}`).join(" ");
  const allPickIds = pickedMentions(everyoneTokens, everyoneBots, everyoneBots);
  const exceedsMentionLimit = allPickIds.length !== everyoneBots.length;
  const options = [...matchingMembers, ...(everyoneBots.length ? [null] : []), ...nonMembers];
  const activeOption = Math.min(selected, Math.max(0, options.length - 1));
  const pick = (bot: Bot | null) => {
    if (query === undefined || (!bot && exceedsMentionLimit)) return;
    if (bot && !members.some((member) => member.id === bot.id)) {
      setDismissed(true);
      openMembers?.();
      return;
    }
    const start = caret - query.length - 1;
    // The token shows the name; the picked ID goes along with the message so the brain does not
    // have to guess between members (names are unique now, older data may still repeat one).
    const picked = bot ? [bot] : everyoneBots;
    picks.current = [...picks.current, ...picked.map(({ id, name }) => ({ id, name }))];
    const prefix = `${text.slice(0, start) + picked.map((member) => `@${member.name}`).join(" ")} `;
    history.edit(prefix + text.slice(caret));
    setCaret(prefix.length);
    setDismissed(true);
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(prefix.length, prefix.length);
    });
  };
  const send = async (mode: ChatAdditionMode = "steer", explicitSend = false) => {
    if (disabled || attachments.reading || (!text.trim() && !attachments.drafts.length)) return;
    textarea.current?.focus({ preventScroll: true });
    const value = text;
    let target: ReturnType<typeof recipient>;
    try {
      target = recipient();
    } catch {
      setAdditionTargetError("ambiguous");
      return;
    }
    if (target.ambiguous && !waiting) {
      setAdditionTargetError("ambiguous");
      return;
    }
    setAdditionTargetError(undefined);
    beforeSend();
    const files = attachments.drafts.map((d) => d.input);
    const mentions = pickedMentions(value, picks.current, members);
    const replyToMessageId = reply?.draft?.message.id;
    const sendQueued = async () => {
      const recipients = target.explicit.length
        ? target.explicit
        : [fixedConnectionOwnerId ?? coordinatorBotId];
      const canQueue = members.some(
        (bot) =>
          recipients.includes(bot.id) &&
          (bot.kind === "agent" || (!!bot.modelProvider && !!bot.modelId)),
      );
      if (!canQueue || !offline || (offline.online && navigator.onLine) || slashHelpRequest(value))
        return controller.send(value, files, mentions, replyToMessageId);
      if (!explicitSend) return false;
      const {
        groupId,
        threadId,
        conversationId: topicId,
        draftId,
        draftSelection,
        draftOptions,
      } = controller.target;
      return offline.enqueue(
        t("group.title"),
        {
          groupId,
          threadId,
          topicId,
          text: value,
          replyToMessageId,
          ...(files.length ? { attachments: files } : {}),
          ...(mentions.length && !threadId ? { mentions } : {}),
        },
        draftId
          ? {
              draftId,
              groupDraft: { groupId, requestId: draftId, selection: draftSelection, draftOptions },
            }
          : undefined,
      );
    };
    if (
      await ((offline?.online ?? true) &&
      navigator.onLine &&
      target.run &&
      !waiting &&
      !reply?.draft &&
      (attachments.drafts.length || !slashHelpRequest(value))
        ? controller.append(
            value,
            attachments.drafts.map((d) => d.input),
            target.run,
            mode,
            thread ? target.run.botId : target.explicit[0],
            sendQueued,
          )
        : sendQueued())
    ) {
      picks.current = [];
      history.reset();
      attachments.clear();
      if (reply?.draft) reply.clear(reply.draft.message.id);
      setText((current) => (current === value ? "" : current));
      clearDraftOptions();
      accepted();
    }
  };
  useEffect(() => {
    if (!retryRef) return;
    const retry = () => {
      void send();
    };
    retryRef.current = retry;
    return () => {
      if (retryRef.current === retry) retryRef.current = undefined;
    };
  });
  let busy = false;
  try {
    busy = !!recipient().run;
  } catch {
    /* The send handler shows an ambiguous-name error. */
  }
  const anyRunning =
    busy ||
    runs.some(
      (run) =>
        run.groupId === controller.target.groupId &&
        run.conversationId === controller.target.conversationId &&
        (run.status === "running" || run.status === "queued"),
    );
  const composerPlaceholder = t(
    anyRunning
      ? thread
        ? "group.threadPlaceholderRunning"
        : "group.placeholderRunning"
      : thread
        ? "group.threadPlaceholder"
        : "group.placeholder",
  );
  return (
    <section
      ref={drop.root}
      {...drop.handlers}
      className={`${chatStyles.composerArea} ${styles.composerArea}`}
      aria-label={t("group.send")}
    >
      <AttachmentDropOverlay active={drop.dragging} name={dropTargetName} count={drop.count} />
      <RunStatusNotice peer={controller.peer} messages={messages} />
      {additionTargetError && (
        <p role="alert" className={chatStyles.notice}>
          {t(
            additionTargetError === "ambiguous"
              ? "chat.groupAdditionTarget"
              : "chat.appendUnavailable",
          )}
        </p>
      )}
      {groupMode.error && (
        <p role="alert" className={chatStyles.notice}>
          {t("execution.loadError")}{" "}
          <Button variant="pill" onClick={groupMode.retry}>
            {t("common.retry")}
          </Button>
        </p>
      )}
      <ReplyDraft textarea={textarea} disabled={disabled} />
      <AttachmentIssues
        issues={attachments.issues}
        dismiss={attachments.dismissIssue}
        openModels={models}
      />
      {attachments.reading && <p role="status">{t("attachments.reading")}</p>}
      <AttachmentProgress value={attachments.progress} />
      <AttachmentDrafts
        drafts={attachments.drafts}
        remove={attachments.remove}
        disabled={disabled || attachments.reading}
      />
      {!draft && <ExecutionPanel />}
      <div className={styles.mentionAnchor}>
        {skillCommands.popup}
        {options.length > 0 && (
          <div id={id} role="listbox" aria-label={t("group.mention")} className={styles.mentions}>
            <div className={styles.mentionHeading} aria-hidden="true">
              {t("group.mentionHeading")}
            </div>
            {options.map((bot, index) => {
              if (!bot)
                return (
                  <button
                    type="button"
                    role="option"
                    key="everyone"
                    id={`${id}-${index}`}
                    className={styles.mention}
                    aria-selected={activeOption === index}
                    aria-disabled={exceedsMentionLimit || undefined}
                    title={exceedsMentionLimit ? t("group.mentionEveryoneLimit") : undefined}
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => pick(null)}
                  >
                    <span className={styles.mentionName}>
                      <Icon name="users" size={22} />
                      {everyone}
                    </span>
                  </button>
                );
              const member = matchingMembers.includes(bot);
              return (
                <button
                  type="button"
                  role="option"
                  id={`${id}-${index}`}
                  aria-selected={activeOption === index}
                  tabIndex={-1}
                  key={bot.id}
                  className={styles.mention}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(bot)}
                  title={member ? undefined : t("group.mentionOpenMembers")}
                >
                  <span className={styles.mentionName}>
                    <span aria-hidden="true">
                      <BotAvatar bot={bot} size={22} label={bot.name} />
                    </span>
                    <span className={styles.mentionIdentity}>
                      <span>{bot.name}</span>
                      <small>
                        {bot.description?.trim() ||
                          t(bot.id === coordinatorBotId ? "group.coordinator" : "group.member")}
                      </small>
                    </span>
                  </span>
                  <small>{t(member ? "group.mentionMember" : "group.mentionNotMember")}</small>
                </button>
              );
            })}
          </div>
        )}
        {waiting && (!!text.trim() || attachments.drafts.length > 0) && (
          <p className={styles.note} role="status">
            {t("chat.additionWaiting")}
          </p>
        )}
        {statusBar}
        <SendPending pending={controller.getSnapshot().sending} />
        {stopError && (
          <p className={styles.note} role="alert">
            {stopError}
          </p>
        )}
        <LayoutHint kind="composer" />
        <FastRouteNote />
        <AdditionQueueStrip
          messages={messages}
          target={{
            kind: "group",
            groupId: controller.target.groupId,
            conversationId: controller.target.conversationId,
          }}
          canSwitchMode={(message) => {
            const runBotId = runs.find((run) => run.id === message.runId)?.botId;
            const targetBot = runBotId
              ? members.find((member) => member.id === runBotId)
              : undefined;
            return targetBot ? targetBot.kind !== "agent" && targetBot.category !== "image" : true;
          }}
          disabled={disabled || attachments.reading}
          onEdit={(message) => {
            setText((current) =>
              current.trim() ? `${message.content}\n${current}` : message.content,
            );
            textarea.current?.focus({ preventScroll: true });
          }}
        />
        <form
          className={chatStyles.composer}
          onSubmit={(e) => {
            e.preventDefault();
            void send(undefined, true);
          }}
        >
          <NextReplyField suggestion={nextReply}>
            <textarea
              data-chat-composer-input
              ref={textarea}
              className={chatStyles.input}
              rows={1}
              // A send locks editing until its receipt arrives but must keep keyboard focus.
              readOnly={disabled || attachments.reading}
              value={text}
              placeholder={nextReply.text ? "" : composerPlaceholder}
              aria-describedby={[inputHintId, nextReply.id].filter(Boolean).join(" ")}
              aria-label={composerPlaceholder}
              aria-autocomplete="list"
              aria-controls={
                skillCommands.open ? skillCommands.id : options.length ? id : undefined
              }
              aria-activedescendant={
                skillCommands.open
                  ? skillCommands.activeId
                  : options.length
                    ? `${id}-${activeOption}`
                    : undefined
              }
              onChange={(e) => {
                nextReply.dismiss();
                history.edit(e.currentTarget.value);
                setCaret(e.currentTarget.selectionStart);
                setDismissed(false);
                setSelected(0);
              }}
              onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
              onBlur={() => setDismissed(true)}
              onPaste={(e) => {
                if (disabled || attachments.reading) return;
                const files = [...e.clipboardData.files];
                if (files.length) {
                  e.preventDefault();
                  void attachments.add(files);
                }
              }}
              onCompositionStart={() => {
                composing.current = true;
                nextReply.composition(true);
                setDismissed(true);
              }}
              onCompositionEnd={() => {
                composing.current = false;
                nextReply.composition(false);
                setDismissed(false);
              }}
              onKeyDown={(e) => {
                if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key !== "Escape" && (disabled || attachments.reading)) return;
                if (skillCommands.onKeyDown(e, composing.current)) return;
                if (nextReply.onKeyDown(e, composing.current)) return;
                if (
                  options.length &&
                  ["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(e.key) &&
                  !e.shiftKey &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  !e.altKey
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.key === "Escape") setDismissed(true);
                  else if (e.key === "Enter") {
                    const bot = options[activeOption];
                    if (bot !== undefined) pick(bot);
                  } else
                    setSelected(
                      (s) =>
                        (s + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length,
                    );
                  return;
                }
                if (e.key === "Escape" && stopAll && !stopping) {
                  e.preventDefault();
                  e.stopPropagation();
                  stopAll();
                  return;
                }
                if (disabled || attachments.reading) return;
                if (history.onKeyDown(e, composing.current)) return;
                if (shouldSend(e.nativeEvent, composing.current)) {
                  e.preventDefault();
                  void send(undefined, true);
                }
              }}
            />
          </NextReplyField>
          <ComposerControls>
            <AttachmentButton disabled={disabled || attachments.reading} add={attachments.add} />
            <ModeSwitch
              modeControl={{
                mode: groupMode.mode,
                ready: groupMode.ready,
                change: (mode) => void groupMode.change(mode),
              }}
            />
            {topicTools}
            <YoloBadgeHost className={chatStyles.composerYolo} />
            <div className={chatStyles.composerActions} data-composer-actions>
              <VoiceButton
                disabled={disabled || attachments.reading}
                input={textarea}
                text={text}
                edit={(value) => {
                  nextReply.dismiss();
                  history.edit(value);
                }}
              />
              {pendingAddition ? (
                <IconButton
                  type="button"
                  variant="primary"
                  className={chatStyles.composerButton}
                  label={t("chat.appendConfirm")}
                  disabled={controller.getSnapshot().sending}
                  onClick={() => {
                    textarea.current?.focus({ preventScroll: true });
                    void controller.confirmAppend().then((confirmedText) => {
                      if (typeof confirmedText === "string") {
                        history.reset();
                        attachments.clear();
                        setText((current) => (current === confirmedText ? "" : current));
                      }
                    });
                  }}
                >
                  <Icon name="check" />
                </IconButton>
              ) : (
                <IconButton
                  type="submit"
                  variant="primary"
                  className={chatStyles.composerButton}
                  label={t("group.send")}
                  title={t("chat.inputHint")}
                  aria-describedby={inputHintId}
                  disabled={
                    disabled || attachments.reading || (!text.trim() && !attachments.drafts.length)
                  }
                >
                  <Icon name="arrow" />
                </IconButton>
              )}
              <SendOptions
                disabled={disabled || attachments.reading}
                busy={busy}
                modeControl={{
                  mode: groupMode.mode,
                  ready: groupMode.ready,
                  change: (mode) => void groupMode.change(mode),
                }}
                send={
                  (!text.trim() && !attachments.drafts.length) || disabled
                    ? undefined
                    : (mode) => void send(mode, true)
                }
              />
              {stopAll && (
                <IconButton
                  variant="secondary"
                  className={chatStyles.composerButton}
                  label={t("group.stopAll")}
                  title={t("group.stopAllHint")}
                  disabled={stopping}
                  onClick={stopAll}
                >
                  <Icon name="stop" />
                </IconButton>
              )}
            </div>
          </ComposerControls>
        </form>
      </div>
      <span className={chatStyles.inputHint} id={inputHintId}>
        {t("chat.inputHint")}
      </span>
    </section>
  );
}
