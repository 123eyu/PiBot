import { UnisolatedBadge } from "@pibot/external-agents/ui";
import { FolderPicker } from "@pibot/renderer-kit";
import { ChangesLinkContext, ChangesPane } from "@pibot/workspaces/ui";
import { AutoCheckFolderMenu } from "../../autocheck/AutoCheckFolderMenu.tsx";
import { TasksPane } from "../../execution/TasksPane.tsx";
import { ExecutionContext } from "../../execution/workspace.tsx";
import { GlobalStatus } from "../../global-state/GlobalStatus.tsx";
import { OfficePreviewContext } from "../../office/preview-context.tsx";
import { ForceRelease } from "../../runtime/ForceRelease.tsx";
import { BrowserSlot } from "../../side-pane/BrowserSlot.tsx";
import { SidePane, SidePaneLayout } from "../../side-pane/SidePane.tsx";
import { SidePaneActions } from "../../side-pane/SidePaneActions.tsx";
import sidePaneStyles from "../../side-pane/side-pane.module.css";
import { ProjectMemoryFolderMenu } from "../../workspace/memory/project/ProjectMemory.tsx";
import { BotProfile } from "../../workspace/profile/BotProfile.tsx";
import { ChatHeader } from "../ChatHeader.tsx";
import styles from "../chat.module.css";
import { AttachmentDropOverlay } from "../composer/Attachments.tsx";
import { userBubbleStyle } from "../messages/user-bubble.ts";
import { AgentAccountStatusBand } from "../status/AgentAccountStatusBand.tsx";
import { YoloBadgeProvider } from "../status/YoloBadgeHost.tsx";
import { YoloControl } from "../status/YoloControl.tsx";
import { AgentModelControl } from "../topics/AgentModelControl.tsx";
import { ModelOverrideControl } from "../topics/ModelOverrideControl.tsx";
import { TopicMenu } from "../topics/TopicMenu.tsx";
import { importedTopicLabel } from "../topics/use-topic-title.ts";
import { renderChatComposer } from "./chat-composer-view.tsx";
import { renderChatHistory } from "./chat-history-view.tsx";
import type { ChatScreenModel } from "./chat-screen-model.ts";

export function renderConnectedChat(screen: ChatScreenModel) {
  const {
    peer,
    controller,
    visible,
    disconnected,
    t,
    openBotPanel,
    closeBotPanel,
    navigate,
    catalog,
    topicId,
    draftId,
    state,
    setText,
    setDraftModeSelection,
    textarea,
    draftOptions,
    setDraftOptions,
    panelOpen,
    workplaces,
    topicPlace,
    actualTopicId,
    topic,
    feedbackTopic,
    isDraft,
    drainFailed,
    waiting,
    name,
    notices,
    busy,
    agentAccountStatus,
    checkAgentStatus,
    folderHolder,
    folderRequest,
    folderModel,
    workplaceName,
    attachmentDrop,
    messageFocus,
    sidePane,
    officePreview,
    selectedExecutionTask,
    setSelectedExecutionTask,
    execution,
    changes,
    browser,
    sendFromPane,
    activity,
    runId,
  } = screen;

  const agentModelControl = state.bot?.kind === "agent" &&
    ((isDraft && draftId) || (actualTopicId && !isDraft && !topic.locked && !topic.readOnly)) && (
      <AgentModelControl
        key={actualTopicId ?? draftId}
        botId={state.bot.id}
        conversationId={isDraft ? undefined : (actualTopicId ?? undefined)}
        disabled={disconnected || state.pending}
      />
    );
  const modelControl =
    agentModelControl ||
    (state.bot &&
      state.bot.kind !== "agent" &&
      ((isDraft && draftId) || (actualTopicId && !isDraft && !topic.locked && !topic.readOnly)) && (
        <ModelOverrideControl
          key={actualTopicId ?? draftId}
          peer={peer}
          kind="topic"
          composer
          openThinkingDefaults={screen.credentialsSettings}
          bot={state.bot}
          catalog={state.bot.category === "image" ? undefined : state.models}
          override={isDraft ? draftOptions?.modelOverride : topic.modelOverride}
          disabled={disconnected || (isDraft && state.pending)}
          save={async (override) => {
            if (isDraft) {
              setDraftOptions((current) => ({
                ...current,
                modelOverride: override ?? undefined,
              }));
              return;
            }
            if (!actualTopicId) return;
            await peer.call("chat.topicModel.set", { conversationId: actualTopicId, override });
            topic.retry();
            void controller.checkContextHint();
          }}
        />
      ));
  const folderControl = topic.locked ? (
    <span className={styles.subtitleText}>
      {t(topic.error ? "chat.topicUnavailable" : "common.loading")}
    </span>
  ) : folderModel ? (
    <FolderPicker
      model={folderModel}
      placement="above"
      variant={isDraft ? "draft" : undefined}
      fullDraft={isDraft}
      inherit={isDraft ? screen.folders.inherit : undefined}
      disabled={!state.bot || !workplaces.confirmed || (!isDraft && !topicPlace.confirmed)}
      openRequest={folderRequest}
      footer={
        state.bot && !isDraft ? (
          <>
            <ProjectMemoryFolderMenu model={folderModel} />
            <AutoCheckFolderMenu
              botIds={[state.bot.id]}
              conversationId={actualTopicId}
              nameOf={() => name}
            />
          </>
        ) : undefined
      }
    />
  ) : (
    <span className={styles.subtitleText}>{workplaceName}</span>
  );
  // Reply cards read the sidebar link from context; `body` keeps the chat markup unindented.
  const body = (
    <main
      ref={attachmentDrop.root}
      className={styles.main}
      style={userBubbleStyle(state.bot?.avatarColor)}
      {...attachmentDrop.handlers}
    >
      <ChatHeader
        active={visible}
        name={name}
        bot={state.bot}
        onProfile={() => {
          if (state.bot) {
            if (panelOpen) closeBotPanel();
            else openBotPanel(state.bot.id, "details", true);
          }
        }}
        state={waiting || notices.waitingRuns.size ? "waiting" : busy ? "working" : "idle"}
        status={topic.locked ? folderControl : undefined}
        topics={
          state.bot && (
            <TopicMenu
              key={`${state.bot.id}:${actualTopicId ?? draftId ?? "current"}`}
              botId={state.bot.id}
              conversationId={actualTopicId}
              draft={isDraft}
              topic={topic}
            />
          )
        }
        agentBadge={
          topic.importSource || state.bot?.kind === "agent" ? (
            <>
              {topic.importSource && (
                <span className={styles.subtitleText}>
                  {importedTopicLabel(t, topic.importSource)}
                </span>
              )}
              {state.bot?.kind === "agent" && (
                <>
                  <span className={styles.subtitleText}>{t("chat.externalAgent")}</span>
                  <UnisolatedBadge botId={state.bot.id} />
                </>
              )}
            </>
          ) : undefined
        }
        panelOpen={panelOpen}
        newTopicDisabled={
          disconnected || state.pending || state.stopping || !!state.appendUncertain
        }
        changes={
          !topic.locked && (
            <div className={sidePaneStyles.pills}>
              <SidePaneActions
                pane={sidePane}
                changes={changes.state}
                previewCount={officePreview.count}
                hasDirectory={!!folderModel}
                browserActive={browser.available}
                browserLive={browser.live}
                hasChanges={changes.hasChanges}
                disabled={!state.bot}
                openTasks={execution.open}
                openChanges={changes.togglePill}
              />
            </div>
          )
        }
        yolo={
          !topic.locked && (
            <YoloControl
              openProfile={
                state.bot
                  ? () => state.bot && openBotPanel(state.bot.id, "details", true)
                  : undefined
              }
              key={`${state.bot?.id}:${state.conversationId ?? draftId ?? "draft"}`}
              peer={peer}
              conversationId={state.conversationId}
              topicBotId={state.bot?.id}
              draft={
                isDraft && draftId && state.bot
                  ? {
                      draftId,
                      botId: state.bot.id,
                      workplace: state.draftWorkplace,
                      enabled: draftOptions?.yolo === true,
                      disabled: disconnected || state.pending,
                      onChange: ({ enabled, windowsAcknowledged }) =>
                        setDraftOptions((current) => ({
                          ...current,
                          yolo: enabled ? true : undefined,
                          windowsYoloAcknowledged: enabled ? windowsAcknowledged : undefined,
                        })),
                    }
                  : undefined
              }
            />
          )
        }
        onNewTopic={() => {
          if (state.bot)
            navigate({ name: "chat", botId: state.bot.id, draftId: crypto.randomUUID() });
        }}
      />
      <GlobalStatus
        conversationId={state.conversationId}
        keychainError={state.requestError === "secrets_unavailable"}
        onRetry={() => {
          if (state.retryText !== undefined) void screen.send(state.retryText);
        }}
      />
      {messageFocus.notice && (
        <p className={styles.focusNotice} role="status">
          {t(`chat.focus.${messageFocus.notice}`)}
        </p>
      )}
      <div className={styles.body}>
        <SidePaneLayout
          control={sidePane}
          pane={
            state.bot && (
              <SidePane
                pane={sidePane}
                slots={[
                  officePreview.slot,
                  {
                    id: "tasks",
                    content: (
                      <TasksPane
                        key={state.conversationId ?? draftId ?? "draft"}
                        selected={selectedExecutionTask}
                        back={() => setSelectedExecutionTask(undefined)}
                        close={sidePane.close}
                        runId={runId ?? undefined}
                        activity={activity.state.runActivity}
                        supplement={() => {
                          sidePane.close();
                          requestAnimationFrame(() => textarea.current?.focus());
                        }}
                        stop={
                          runId && !state.stopping && !disconnected
                            ? () => void controller.abort()
                            : undefined
                        }
                        start={
                          state.bot.category !== "image" &&
                          state.bot.kind !== "agent" &&
                          !disconnected &&
                          !topic.readOnly &&
                          (isDraft ||
                            execution.topics.some(
                              (entry) => !!entry.settings && !entry.error && !entry.mutating,
                            ))
                            ? (mode) => {
                                if (isDraft) setDraftModeSelection({ id: draftId, mode });
                                else if (state.bot) void execution.changeMode(state.bot.id, mode);
                                sidePane.close();
                                requestAnimationFrame(() => textarea.current?.focus());
                              }
                            : undefined
                        }
                      />
                    ),
                  },
                  {
                    id: "changes",
                    status: busy
                      ? t("changes.repo.running", { name: folderHolder ?? name })
                      : undefined,
                    content: changes.target ? (
                      <ChangesPane
                        key={JSON.stringify(changes.target)}
                        peer={peer}
                        conversationKey={changes.target.conversationKey}
                        topicId={changes.target.topicId}
                        ownerBotId={state.bot.id}
                        botName={name}
                        running={busy}
                        {...(folderHolder ? { runningName: folderHolder } : {})}
                        wide={sidePane.wide}
                        active={visible && sidePane.tab === "changes"}
                        request={changes.request}
                        send={sendFromPane}
                      />
                    ) : null,
                  },
                  {
                    id: "browser",
                    content: browser.available ? (
                      <BrowserSlot
                        botId={state.bot.id}
                        botName={name}
                        peer={disconnected ? null : peer}
                        pane={sidePane}
                        running={busy}
                        conversationId={state.conversationId}
                        run={{
                          bot: state.bot,
                          runId: runId ?? undefined,
                          activity: activity.state,
                          waiting,
                          conversationId: state.conversationId,
                          decide: activity.decide,
                          refresh: activity.refresh,
                          stopping: !!state.stopping,
                          onStop: () => void controller.abort(),
                        }}
                        onFeedback={(conversationId, feedback) => {
                          if (feedbackTopic.current === conversationId)
                            setText((current) =>
                              current ? `${current}\n\n${feedback}` : feedback,
                            );
                        }}
                      />
                    ) : null,
                  },
                ]}
              />
            )
          }
        >
          <div className={styles.chatColumn}>
            {drainFailed && (
              <div role="alert" className={styles.health}>
                <span>{t("runtime.drainFailedBot")}</span>
                <ForceRelease botId={state.bot?.id} />
              </div>
            )}
            {state.bot?.kind === "agent" && !isDraft && (
              <AgentAccountStatusBand
                name={name}
                status={agentAccountStatus}
                command={agentAccountStatus.command ?? ""}
                onCheck={() => void checkAgentStatus()}
                onProfile={() => state.bot && openBotPanel(state.bot.id, "agent", true)}
              />
            )}
            {renderChatHistory(screen)}
            {!topic.locked && renderChatComposer(screen, folderControl, modelControl)}
          </div>
        </SidePaneLayout>
        {panelOpen && state.bot && (
          <BotProfile
            key={state.bot.id}
            send={sendFromPane}
            botId={state.bot.id}
            conversationId={state.conversationId ?? topicId}
            draft={!!draftId && !state.conversationId}
            catalog={catalog}
          />
        )}
      </div>
      <AttachmentDropOverlay
        active={attachmentDrop.dragging}
        name={name}
        count={attachmentDrop.count}
      />
    </main>
  );
  return (
    <OfficePreviewContext.Provider value={officePreview.open}>
      <ExecutionContext.Provider value={execution}>
        <ChangesLinkContext.Provider value={changes.link}>
          <YoloBadgeProvider>{body}</YoloBadgeProvider>
        </ChangesLinkContext.Provider>
      </ExecutionContext.Provider>
    </OfficePreviewContext.Provider>
  );
}
