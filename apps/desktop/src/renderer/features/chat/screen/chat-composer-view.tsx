import { ERROR_ACTION_LABELS, errorActionSpec } from "@pibot/client-core";
import { attachmentContinuationOf } from "@pibot/protocol";
import { FastRouteNote, goneModelText, LayoutHint } from "@pibot/renderer-kit";
import { Button, Card, IconButton } from "@pibot/ui";
import type { ReactNode } from "react";
import { ExecutionPanel } from "../../execution/ExecutionPanel.tsx";
import { ConversationBar } from "../../voice/ConversationBar.tsx";
import { ConversationButton } from "../../voice/ConversationButton.tsx";
import { VoiceButton } from "../../voice/VoiceButton.tsx";
import {
  MemoryNoticesStatus,
  MemoryPendingElsewhere,
} from "../../workspace/memory/MemoryNotices.tsx";
import styles from "../chat.module.css";
import { AdditionQueueStrip } from "../composer/AdditionQueueStrip.tsx";
import {
  AttachmentButton,
  AttachmentDrafts,
  AttachmentIssues,
  AttachmentProgress,
  RetryAttachmentDrafts,
} from "../composer/Attachments.tsx";
import { ComposerControls } from "../composer/ComposerControls.tsx";
import { shouldSend } from "../composer/input.ts";
import { ModeSwitch } from "../composer/ModeSwitch.tsx";
import { NextReplyField } from "../composer/NextReplySuggestion.tsx";
import { SendOptions } from "../composer/SendOptions.tsx";
import { SendPending } from "../composer/SendPending.tsx";
import { ReplyDraft } from "../messages/MessageReply.tsx";
import { CompactionActions } from "../status/CompactionActions.tsx";
import { ContextHintNotice } from "../status/ContextHintNotice.tsx";
import { RunStatusNotice } from "../status/RunStatusNotice.tsx";
import { SubscriptionAuthNotice } from "../status/SubscriptionAuthNotice.tsx";
import { YoloBadgeHost } from "../status/YoloBadgeHost.tsx";
import type { ChatScreenModel } from "./chat-screen-model.ts";

// The compaction row appears by itself only after an automatic compaction or context overflow
// failed; offering it on every healthy conversation was noise. Otherwise it opens from the
// composer's + menu (「整理上下文」) for someone who wants to shorten a long topic.
const compactionFailures = new Set(["compaction_failed", "compaction_timeout", "context_overflow"]);

function compactionFailure(messages: ChatScreenModel["state"]["messages"]): string | undefined {
  const last = messages.findLast(
    (message) => message.role === "assistant" && !attachmentContinuationOf(message),
  );
  return last?.errorCode && compactionFailures.has(last.errorCode) ? last.id : undefined;
}

export function renderChatComposer(
  screen: ChatScreenModel,
  folderControl: ReactNode,
  modelControl: ReactNode,
) {
  const {
    peer,
    disconnected,
    brainStarting,
    t,
    draftId,
    controller,
    state,
    text,
    setText,
    retryDraft,
    mediaError,
    setDraftModeSelection,
    draftMode,
    isDraft,
    activity,
    memoryNotices,
    waiting,
    composing,
    textarea,
    editText,
    browseInputHistory,
    resetInputHistory,
    name,
    runId,
    busy,
    sendingBlocked,
    startingUp,
    startupSend,
    draftLocked,
    model,
    goneModel,
    goneModelProvider,
    attachments,
    skillCommands,
    modelsSettings,
    credentialsSettings,
    workplaceSettings,
    openSettings,
    send,
    resend,
    nextReply,
    requestKey,
    compactRequested,
    requestCompact,
    compactDismissed,
    dismissCompaction,
  } = screen;
  const failedCompaction = compactionFailure(state.messages);
  const noModelText = goneModel
    ? goneModelText(t, { provider: goneModelProvider, model: goneModel, bot: name })
    : t("chat.noModel");
  const needsCompaction = !!failedCompaction && failedCompaction !== compactDismissed;
  const canOrganize =
    state.bot?.category !== "image" &&
    !!state.bot &&
    !!state.conversationId &&
    state.messages.some((message) => message.role === "assistant");
  const conversationChat =
    state.bot && state.bot.category !== "image"
      ? {
          target: screen.target,
          botId: state.bot.id,
          conversationId: state.conversationId,
          composerKey: screen.draftKey,
          ...(isDraft ? { draft: { mode: draftMode, options: screen.draftOptions } } : {}),
        }
      : undefined;
  return (
    <div className={styles.composerArea}>
      {brainStarting ? (
        <p className={styles.band} data-tone="info" role="status">
          {t("workspace.brainStarting")}
        </p>
      ) : disconnected ? (
        <p className={styles.band} data-tone="warn" role="status">
          {t("workspace.brainUnavailable")}
        </p>
      ) : startupSend.queued !== undefined ? (
        <div className={styles.band} data-tone="info" role="status">
          <span>{t("chat.queuedSendWaiting")}</span>
          <Button variant="ghost" onClick={startupSend.cancel}>
            {t("common.cancel")}
          </Button>
        </div>
      ) : (
        startingUp &&
        (state.metadataLoading || state.loading) && (
          <p className={styles.band} data-tone="info" role="status">
            {t("chat.startingWait")}
          </p>
        )
      )}
      <SubscriptionAuthNotice
        bot={state.bot}
        providers={screen.catalog.providers}
        openSettings={screen.credentialsSettings}
      />
      <RunStatusNotice peer={peer} messages={state.messages} />
      {state.contextHint &&
        canOrganize &&
        state.bot &&
        state.conversationId &&
        !needsCompaction &&
        compactRequested !== state.conversationId && (
          <ContextHintNotice
            key={`${state.bot.id}:${state.conversationId}`}
            disabled={busy || sendingBlocked}
            organize={() => {
              requestCompact(state.conversationId ?? undefined);
              void controller.dismissContextHint(screen.topic.modelOverride);
            }}
            dismiss={() => void controller.dismissContextHint(screen.topic.modelOverride)}
          />
        )}
      {canOrganize &&
        state.bot &&
        state.conversationId &&
        (needsCompaction || compactRequested === state.conversationId) && (
          <CompactionActions
            key={`${state.bot.id}:${state.conversationId}`}
            peer={peer}
            botId={state.bot.id}
            conversationId={state.conversationId}
            disabled={busy || sendingBlocked}
            dismiss={() => {
              requestCompact((requested) =>
                requested === state.conversationId ? undefined : requested,
              );
              dismissCompaction(failedCompaction);
            }}
          />
        )}
      <SendPending pending={state.pending} />
      {state.requestError === "no_model" && !model && (
        <Card className={styles.error} role="alert">
          <p>{noModelText}</p>
          <Button
            variant="ghost"
            onClick={state.models.length > 0 && state.bot ? modelsSettings : credentialsSettings}
          >
            {t(goneModel ? "chat.chooseModel" : "chat.configureModel")}
          </Button>
        </Card>
      )}
      {requestKey &&
        state.requestError !== "secrets_unavailable" &&
        state.requestError !== "no_model" && (
          <Card
            className={styles.error}
            role="alert"
            data-message-delivery={state.requestError === "uncertain" ? "uncertain" : "failed"}
          >
            {state.retryText !== undefined &&
              state.requestError !== "uncertain" &&
              !state.requestError?.startsWith("append_") && (
                <strong>{t("messages.sendRejected")}</strong>
              )}
            <p>
              {state.requestError === "image_unsupported" && state.bot?.kind === "agent"
                ? t("errors.agentImageUnsupported", { agent: state.bot.name })
                : t(requestKey, { name })}
            </p>
            <div className={styles.actions}>
              {state.retryText !== undefined &&
                !state.appendUncertain &&
                !state.requestError?.startsWith("append_") && (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      if (state.requestError === "uncertain") {
                        void controller.retryHistory();
                        return;
                      }
                      textarea.current?.focus();
                    }}
                  >
                    {t(
                      state.requestError === "uncertain"
                        ? "messages.checkDelivery"
                        : "messages.editDraft",
                    )}
                  </Button>
                )}
              {state.retryText !== undefined &&
                !state.appendUncertain &&
                !state.requestError?.startsWith("append_") && (
                  <Button
                    variant="secondary"
                    disabled={
                      busy ||
                      state.retryText === undefined ||
                      (state.requestError === "uncertain" && state.historyError)
                    }
                    onClick={() => void resend()}
                  >
                    {t(
                      state.requestError === "quota_exhausted"
                        ? "chat.retryAfterQuota"
                        : state.requestError === "uncertain"
                          ? "messages.sendAgain"
                          : "messages.resend",
                    )}
                  </Button>
                )}
              {(() => {
                const spec = errorActionSpec(state.requestError);
                const actions = new Set([spec.primaryAction, spec.secondaryAction].filter(Boolean));
                const showModelButton =
                  state.requestError === "quota_exhausted" ||
                  (state.requestError === "image_unsupported" && state.bot?.kind !== "agent") ||
                  state.requestError === "scanned_pdf_unsupported" ||
                  state.requestError === "attachment_context_full" ||
                  (actions.has("open_models") && state.bot?.kind !== "agent");
                return (
                  <>
                    {showModelButton && (
                      <Button variant="ghost" onClick={modelsSettings}>
                        {t(
                          state.requestError === "quota_exhausted"
                            ? "chat.changeModel"
                            : "chat.goToSettings",
                        )}
                      </Button>
                    )}
                    {actions.has("open_credentials") && (
                      <Button variant="ghost" onClick={credentialsSettings}>
                        {t(ERROR_ACTION_LABELS.open_credentials)}
                      </Button>
                    )}
                    {actions.has("open_network") && (
                      <Button
                        variant="ghost"
                        onClick={() => openSettings("dataNetwork", "network-proxy")}
                      >
                        {t(ERROR_ACTION_LABELS.open_network)}
                      </Button>
                    )}
                    {actions.has("open_remote") && (
                      <Button variant="ghost" onClick={() => openSettings("remote")}>
                        {t(ERROR_ACTION_LABELS.open_remote)}
                      </Button>
                    )}
                    {actions.has("open_workplace") && (
                      <Button variant="ghost" onClick={workplaceSettings}>
                        {t(ERROR_ACTION_LABELS.open_workplace)}
                      </Button>
                    )}
                    {!state.appendUncertain && (
                      <Button variant="ghost" onClick={() => controller.clearRequestError()}>
                        {t(ERROR_ACTION_LABELS.dismiss)}
                      </Button>
                    )}
                  </>
                );
              })()}
            </div>
          </Card>
        )}
      {state.stopError && (
        <p role="alert" className={styles.band} data-tone="danger">
          {t("chat.stopError")}
        </p>
      )}
      {activity.state.error && (
        <p role="alert" className={styles.band} data-tone="danger">
          {t("approval.loadError")}{" "}
          <Button variant="ghost" onClick={() => void activity.refresh()}>
            {t("common.retry")}
          </Button>
        </p>
      )}
      <MemoryNoticesStatus notices={memoryNotices} />
      {state.bot && (
        <MemoryPendingElsewhere
          notices={memoryNotices}
          messages={state.messages}
          botName={state.bot.name}
          className={styles.band}
        />
      )}
      {state.bot?.category === "image" && (
        <p className={styles.band} data-tone="info">
          {t("media.autoMode")} · {t("media.defaults")}
          {runId && <> · {t("media.steerUnsupported")}</>}
        </p>
      )}
      {mediaError && (
        <p role="alert" className={styles.band} data-tone="danger">
          {t(mediaError)}
        </p>
      )}
      <ReplyDraft textarea={textarea} disabled={state.pending} />
      <AttachmentIssues
        issues={attachments.issues}
        dismiss={attachments.dismissIssue}
        openModels={modelsSettings}
      />
      {attachments.reading && (
        <p role="status" className={styles.band} data-tone="info">
          {t("attachments.reading")}
        </p>
      )}
      {retryDraft.failed && (
        <p role="alert" className={styles.band} data-tone="danger">
          {t("messages.retryDraftFailed")}{" "}
          <Button variant="ghost" onClick={retryDraft.reload}>
            {t("messages.retryDraftLoad")}
          </Button>
        </p>
      )}
      <RetryAttachmentDrafts
        attachments={retryDraft.attachments}
        remove={retryDraft.remove}
        disabled={draftLocked || attachments.reading}
      />
      <AttachmentProgress value={attachments.progress} />
      <AttachmentDrafts
        drafts={attachments.drafts}
        remove={attachments.remove}
        disabled={draftLocked || attachments.reading}
      />
      {isDraft && draftMode === "plan" && (
        <p className={styles.planModeHint}>
          {t("agentWork.planHint")}{" "}
          <Button
            variant="ghost"
            onClick={() => setDraftModeSelection({ id: draftId, mode: "execute" })}
          >
            {t("agentWork.executeInstead")}
          </Button>
        </p>
      )}
      {!isDraft && <ExecutionPanel />}
      {skillCommands.popup}
      {/* Only a message about to be sent waits for the approval; with nothing typed the band
          only repeated the card above (acceptance 2026-11-25). */}
      {waiting &&
        (!!text.trim() || attachments.drafts.length > 0 || retryDraft.attachments.length > 0) && (
          <p className={styles.band} data-tone="info" role="status">
            {t("chat.additionWaiting")}
          </p>
        )}
      {screen.visible && state.bot && <LayoutHint kind="composer" />}
      {screen.visible && state.bot && <FastRouteNote />}
      {state.bot && (
        <AdditionQueueStrip
          messages={state.messages}
          target={{
            kind: "dm",
            botId: state.bot.id,
            agent: state.bot.kind === "agent" || state.bot.category === "image",
          }}
          disabled={disconnected || state.loading || state.pending}
          onEdit={(message) => {
            setText((current) =>
              current.trim() ? `${message.content}\n${current}` : message.content,
            );
            if (message.attachments?.length) retryDraft.add(message.attachments);
            textarea.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {conversationChat && <ConversationBar chat={conversationChat} />}
      <form
        className={styles.composer}
        onSubmit={(event) => {
          event.preventDefault();
          if (!sendingBlocked) {
            if (document.activeElement !== textarea.current) {
              textarea.current?.focus({ preventScroll: true });
            }
            void send(text, undefined, undefined, true);
          } else if (startingUp && text.trim()) {
            startupSend.queue(text);
          }
        }}
      >
        <NextReplyField suggestion={nextReply}>
          <textarea
            data-chat-composer-input
            ref={textarea}
            className={styles.input}
            rows={1}
            aria-label={runId ? t("chat.placeholderRunning") : t("chat.placeholder", { name })}
            aria-describedby={["chat-input-hint", nextReply.id].filter(Boolean).join(" ")}
            placeholder={
              nextReply.text
                ? ""
                : runId
                  ? t("chat.placeholderRunning")
                  : t("chat.placeholder", { name })
            }
            value={text}
            disabled={disconnected || state.loading}
            // Never toggle native readOnly during a send receipt: on Windows Chromium TSF that
            // detaches and reattaches Microsoft Pinyin IME, popping a stray "中" indicator mid-chat.
            aria-readonly={state.pending || attachments.reading || undefined}
            aria-busy={attachments.reading}
            aria-autocomplete="list"
            aria-controls={skillCommands.open ? skillCommands.id : undefined}
            aria-activedescendant={skillCommands.open ? skillCommands.activeId : undefined}
            onChange={(event) => {
              if (state.pending || attachments.reading) return;
              if (startupSend.queued !== undefined) startupSend.cancel();
              nextReply.dismiss();
              editText(event.currentTarget.value);
            }}
            onPaste={(event) => {
              if (state.pending || attachments.reading) return;
              const files = Array.from(event.clipboardData.files);
              if (files.length) {
                event.preventDefault();
                void attachments.add(files);
              }
            }}
            onCompositionStart={() => {
              composing.current = true;
              nextReply.composition(true);
            }}
            onCompositionEnd={() => {
              composing.current = false;
              nextReply.composition(false);
            }}
            onKeyDown={(event) => {
              if (state.pending || attachments.reading) return;
              if (skillCommands.onKeyDown(event, composing.current)) return;
              if (nextReply.onKeyDown(event, composing.current)) return;
              if (browseInputHistory(event, composing.current)) return;
              if (event.key === "Escape" && startupSend.queued !== undefined) {
                event.preventDefault();
                startupSend.cancel();
                return;
              }
              if (shouldSend(event.nativeEvent, composing.current)) {
                event.preventDefault();
                if (!sendingBlocked) void send(text, undefined, undefined, true);
                else if (startingUp && text.trim()) startupSend.queue(text);
              }
            }}
          />
        </NextReplyField>
        <ComposerControls>
          <AttachmentButton
            disabled={draftLocked || attachments.reading}
            add={attachments.add}
            organize={
              canOrganize ? () => requestCompact(state.conversationId ?? undefined) : undefined
            }
          />
          {state.bot?.category !== "image" && (
            <ModeSwitch
              botId={state.bot?.id}
              draftMode={isDraft ? draftMode : undefined}
              onDraftMode={
                isDraft ? (mode) => setDraftModeSelection({ id: draftId, mode }) : undefined
              }
            />
          )}
          <div className={styles.composerFolder}>
            {folderControl}
            {isDraft && screen.folderModel && (
              <span className={styles.visuallyHidden}>{t("folders.draftNote")}</span>
            )}
          </div>
          <div className={styles.composerModel}>{modelControl}</div>
          <YoloBadgeHost className={styles.composerYolo} />
          <div className={styles.composerActions} data-composer-actions>
            <VoiceButton
              disabled={disconnected || state.loading || state.pending || attachments.reading}
              input={textarea}
              text={text}
              edit={(value) => {
                if (startupSend.queued !== undefined) startupSend.cancel();
                nextReply.dismiss();
                editText(value);
              }}
            />
            {conversationChat && (
              <ConversationButton
                chat={conversationChat}
                disabled={disconnected || state.loading}
              />
            )}
            {state.appendUncertain ? (
              <IconButton
                className={styles.composerButton}
                type="button"
                label={t("chat.appendConfirm")}
                disabled={disconnected || state.pending}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  // A fast receipt can turn this reused button into Send before its default action.
                  event.preventDefault();
                  if (document.activeElement !== textarea.current) {
                    textarea.current?.focus({ preventScroll: true });
                  }
                  void controller.confirmAppend().then((confirmedText) => {
                    if (confirmedText === undefined) return;
                    resetInputHistory();
                    attachments.clear();
                    setText((current) => (current === confirmedText ? "" : current));
                  });
                }}
              >
                <svg
                  aria-hidden="true"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="m5 12 4 4L19 6" />
                </svg>
              </IconButton>
            ) : (
              <IconButton
                className={styles.composerButton}
                type="submit"
                variant="primary"
                label={t("chat.send")}
                // Keep keyboard focus on the composer textarea so clicking Send never tears down Windows IME.
                onMouseDown={(event) => event.preventDefault()}
                title={
                  runId && !waiting
                    ? t(
                        state.bot?.category === "image"
                          ? "media.steerUnsupported"
                          : "chat.additionHint.steer",
                      )
                    : t("chat.inputHint")
                }
                aria-describedby="chat-input-hint"
                disabled={
                  attachments.reading ||
                  (!text.trim() && !attachments.drafts.length && !retryDraft.attachments.length) ||
                  state.metadataError ||
                  (state.requestError === "uncertain" && state.historyError) ||
                  (sendingBlocked && !(startingUp && !!text.trim())) ||
                  (!startingUp && (state.loading || !state.bot))
                }
              >
                <svg
                  aria-hidden="true"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 19V5m-6 6 6-6 6 6" />
                </svg>
              </IconButton>
            )}
            <SendOptions
              botId={state.bot?.id}
              image={state.bot?.category === "image"}
              agent={state.bot?.kind === "agent"}
              busy={!!runId}
              disabled={
                disconnected || state.loading || state.pending || !state.bot || state.metadataError
              }
              draftMode={isDraft ? draftMode : undefined}
              onDraftMode={
                isDraft ? (mode) => setDraftModeSelection({ id: draftId, mode }) : undefined
              }
              send={
                (!text.trim() && !attachments.drafts.length && !retryDraft.attachments.length) ||
                sendingBlocked
                  ? undefined
                  : (mode) => {
                      textarea.current?.focus({ preventScroll: true });
                      void send(text, undefined, mode, true);
                    }
              }
            />
            {runId && (
              <IconButton
                className={styles.composerButton}
                type="button"
                label={t("chat.stop")}
                disabled={disconnected || state.stopping}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void controller.abort()}
              >
                <svg
                  aria-hidden="true"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                >
                  <rect x="3" y="3" width="10" height="10" rx="2" />
                </svg>
              </IconButton>
            )}
          </div>
        </ComposerControls>
      </form>
      {/* An external agent has its own model; Pi Bot's model settings do not apply. */}
      {!state.loading &&
        !state.metadataLoading &&
        !model &&
        !state.metadataError &&
        state.requestError !== "no_model" &&
        state.bot?.kind !== "agent" && (
          <div className={styles.noModel} role="status">
            <span>{noModelText}</span>
            <Button
              variant="ghost"
              onClick={state.models.length > 0 && state.bot ? modelsSettings : credentialsSettings}
            >
              {t(goneModel ? "chat.chooseModel" : "chat.configureModel")}
            </Button>
          </div>
        )}
      <div className={styles.inputHint} id="chat-input-hint">
        {t("chat.inputHint")}
      </div>
    </div>
  );
}
