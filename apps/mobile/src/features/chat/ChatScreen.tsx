import { ImportSourceSchema, type Message } from "@pibot/protocol";
import { useLocalSearchParams, useRouter } from "expo-router";
import { type RefObject, useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Pressable, Text, View } from "react-native";
import { z } from "zod";
import { useOffline, useOfflineEngine } from "../../offline/OfflineProvider.tsx";
import { useSharedText, useText } from "../../runtime/context.tsx";
import { PageTint } from "../../theme/page-tint.tsx";
import { slopFor, type } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import { Banner, EmptyState, ErrorLine } from "../../ui/controls.tsx";
import { HeaderPill, NavBar } from "../../ui/headers.tsx";
import { Icon } from "../../ui/icons.tsx";
import { LeaveGuard } from "../../ui/leave-guard.tsx";
import { useToast } from "../../ui/toast.tsx";
import { AttachmentTray } from "../compose/AttachmentTray.tsx";
import { ConversationAvatar } from "../conversations/ConversationRow.tsx";
import { OfflineChatView } from "../offline/OfflineChatView.tsx";
import { OfflineDetailsSheet } from "../offline/OfflineDetailsSheet.tsx";
import { usePlanBots } from "../offline/plan-bots.ts";
import { ChatThread, type ThreadHandle } from "./ChatThread.tsx";
import { Composer } from "./Composer.tsx";
import type { ChatScope } from "./controls/scope.ts";
import { ChatSheets, type SheetState } from "./sheets/ChatSheets.tsx";
import { type ChatPage, useChatPage } from "./use-chat-page.ts";

// `topic` and `focus`: a record opens its own topic at the related message.
const ParamsSchema = z.object({
  kind: z.enum(["bot", "group"]),
  id: z.uuid(),
  topic: z.uuid().optional(),
  focus: z.uuid().optional(),
  approvalFocus: z.uuid().optional(),
  /** 新开计划 from the inbox: the old plan's goal, put in the input to edit and send. */
  draft: z.string().max(8_000).optional(),
});
export function ChatScreen() {
  const params = ParamsSchema.safeParse(useLocalSearchParams());
  const router = useRouter(),
    t = useText();
  // With the computer unreachable, a Bot that is ready on the phone answers here instead.
  useOffline(); // re-render when the phone's offline state changes
  const offline = useOfflineEngine();
  // The typed text survives the switch between the computer's chat and the phone's offline chat
  // (v0.0.2: a message waiting in the composer was lost when the link came back).
  const draft = useRef(params.success ? (params.data.draft ?? "") : "");
  if (params.success && params.data.kind === "bot" && offline.canReply(params.data.id))
    return <OfflineChatView botId={params.data.id} topic={params.data.topic} draft={draft} />;
  // A group whose coordinator is ready here: the phone runs the round.
  const round =
    params.success && params.data.kind === "group"
      ? offline.groupFallback(params.data.id)
      : undefined;
  if (params.success && round?.state === "ready")
    return (
      <OfflineChatView botId={round.group.coordinatorId} groupId={params.data.id} draft={draft} />
    );
  if (!params.success)
    return (
      <View style={{ flex: 1 }}>
        <NavBar title="" onBack={() => router.back()} />
        <EmptyState icon="message" title={t("stale")} />
      </View>
    );
  return (
    <ChatView
      key={`${params.data.kind}:${params.data.id}:${params.data.topic ?? ""}:${params.data.focus ?? ""}:${params.data.approvalFocus ?? ""}`}
      kind={params.data.kind}
      id={params.data.id}
      topic={params.data.topic}
      focus={params.data.focus}
      approvalFocus={params.data.approvalFocus}
      draft={draft}
    />
  );
}
/**
 * In v0.0.2 the chip said "Bot's own folder" before the folders were read and for a folder the
 * list hides, while the run used a folder on an offline runner. It names only what it knows.
 */
function folderChip(workplace: ChatPage["workplace"], t: ReturnType<typeof useText>) {
  if (!workplace.enabled || workplace.isHome === undefined) return t("folderTitle");
  const name = workplace.isHome ? t("folderHome") : (workplace.currentName ?? t("folderOther"));
  return workplace.runnerOffline ? t("folderRunnerOffline", { name }) : name;
}
/** Compact second line under the chat name: topic picker and working folder picker, like desktop. */
function ChatHeaderMeta({
  page,
  onTopic,
  onFolder,
}: {
  page: ChatPage;
  onTopic: () => void;
  onFolder: () => void;
}) {
  const colors = useColors(),
    t = useText(),
    shared = useSharedText();
  const source = ImportSourceSchema.safeParse(page.topics.importSource);
  const imported = source.success
    ? shared("conversationImport.topicSource", {
        source: shared(`conversationImport.source.${source.data}`),
      })
    : page.topics.importSource
      ? shared("conversationImport.importedTopic")
      : undefined;
  const topicName = imported
    ? `${imported} · ${page.topics.title || t("untitledTopic")}`
    : page.topics.title || t("untitledTopic");
  const folder = page.workplace.enabled ? folderChip(page.workplace, t) : undefined;
  const offlineNote = !page.online
    ? t(
        page.reconnecting
          ? "reconnecting"
          : page.connecting
            ? "connecting"
            : page.entry?.agent
              ? "agentNeedsComputer"
              : "offline",
      )
    : undefined;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("switchTopic")}
        hitSlop={slopFor(20)}
        onPress={onTopic}
        style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 1, minWidth: 0 }}
      >
        <Text numberOfLines={1} style={[type.headSub, { color: colors.text2, flexShrink: 1 }]}>
          {topicName}
        </Text>
        <Icon name="chevron" color={colors.text2} size={11} />
      </Pressable>
      {offlineNote ? (
        <Text numberOfLines={1} style={[type.headSub, { color: colors.warn, flexShrink: 0 }]}>
          · {offlineNote}
        </Text>
      ) : (
        folder && (
          <>
            <Text style={[type.headSub, { color: colors.text2 }]}>·</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("folderTitle")}
              hitSlop={slopFor(20)}
              onPress={onFolder}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 3,
                flexShrink: 1,
                minWidth: 0,
              }}
            >
              <Icon name="folder" color={colors.text2} size={12} />
              <Text
                numberOfLines={1}
                style={[type.headSub, { color: colors.text2, flexShrink: 1 }]}
              >
                {folder}
              </Text>
            </Pressable>
          </>
        )
      )}
    </View>
  );
}
/** Where the composer sits while an agent Bot's computer is offline. */
function AgentOfflineBar() {
  const colors = useColors(),
    t = useText();
  return (
    <View
      accessibilityRole="text"
      style={{
        marginHorizontal: 12,
        marginBottom: 12,
        paddingHorizontal: 16,
        paddingVertical: 14,
        borderRadius: 22,
        borderWidth: 1,
        borderColor: colors.b1,
        backgroundColor: colors.tert,
      }}
    >
      <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text2, textAlign: "center" }}>
        {t("offlineHintAgent")}
      </Text>
    </View>
  );
}
/**
 * Computer offline and this chat cannot be answered on the phone (else ChatScreen shows the
 * offline chat): say why at once, so nobody waits for a reply that only the computer can give.
 */
function OfflineHint({
  kind,
  botId,
  onDetails,
}: {
  kind: "bot" | "group";
  botId: string;
  onDetails: () => void;
}) {
  const offline = useOffline(),
    engine = useOfflineEngine(),
    t = useText();
  const manifest = offline.manifest;
  const bot = manifest?.bots.find((row) => row.id === botId);
  const plan = usePlanBots(offline.computerId, kind === "bot" ? [botId] : []);
  const key =
    kind === "group"
      ? engine.groupFallback(botId)?.state === "agent"
        ? "fallbackGroupAgent"
        : "offlineHintGroup"
      : !manifest
        ? "offlineHintNotSynced"
        : bot?.offline && !bot.grantId && plan.has(botId)
          ? "offlineHintPlan"
          : !manifest.models.some((model) => model.delivered)
            ? "offlineHintNoModel"
            : !bot?.offline
              ? "offlineHintBotOff"
              : "offlineHintNotReady";
  return (
    <Banner text={t(key)} singleLine action={{ title: t("offlineHintOpen"), onPress: onDetails }} />
  );
}
function ChatView({
  kind,
  id,
  topic,
  focus,
  approvalFocus,
  draft,
}: {
  kind: "bot" | "group";
  id: string;
  topic?: string;
  focus?: string;
  approvalFocus?: string;
  draft: RefObject<string>;
}) {
  const page = useChatPage(kind, id, topic);
  const colors = useColors(),
    t = useText(),
    shared = useSharedText(),
    toast = useToast(),
    router = useRouter();
  const [sheet, setSheet] = useState<SheetState>();
  const [offlineDetails, setOfflineDetails] = useState(false);
  const thread = useRef<ThreadHandle>(null);
  const { composer, chat } = page;
  // After the composer's own reset on mount (its effect runs first).
  // biome-ignore lint/correctness/useExhaustiveDependencies: seeded once, on mount.
  useEffect(() => {
    if (draft.current) composer.setText(draft.current);
  }, []);
  useEffect(() => {
    draft.current = composer.text;
  }, [composer.text, draft]);
  // A Bot without any topic yet gets one on its first message, as on the desktop.
  const canCreate = kind === "bot" && page.online;
  const send = async () => {
    // Maintainers 2026-11-12: after sending, the thread showed the previous message. The bottom was
    // re-pinned only after the send returned, but the new message and reply arrived during it.
    thread.current?.toLatest();
    let topic: ChatScope | undefined;
    if (!page.scope) {
      const topicId = canCreate ? await page.topics.create() : undefined;
      if (!topicId) return;
      topic = { kind, id, topicId };
    }
    const outcome = await composer.send(topic);
    if (outcome === "followUp") toast(t("followUpQueued"));
    thread.current?.toLatest();
  };
  const stop = async () => {
    const { runId } = chat;
    if (!runId || (await chat.stop(runId)) === undefined) return;
    toast(t("stopped"));
    page.noteStopped(runId);
  };
  const retry = async (source: Message) => {
    if ((await page.retry.prepare(source.id)) !== undefined) setSheet({ kind: "retry" });
  };
  // The computer's Bot browser, live; the phone itself never opens the page.
  const openBrowser = () =>
    router.push(
      `/browser/${id}${page.scope?.topicId ? `?topic=${encodeURIComponent(page.scope.topicId)}` : ""}`,
    );
  const placeholder = !page.online
    ? t(page.reconnecting ? "reconnecting" : page.connecting ? "connecting" : "placeholderOffline")
    : kind === "group"
      ? t("placeholderGroup")
      : page.entry?.name
        ? t("chatPlaceholderNamed", { name: page.entry.name })
        : t("placeholder");
  const panelAlert =
    page.yolo.enabled ||
    page.phones.allowed ||
    page.commands.allowed ||
    !!page.groupPlan.view?.retryable.size ||
    page.browser.takeover;
  const panelActive =
    panelAlert || page.changes.files.length > 0 || page.browser.open || page.plan.items.length > 0;
  // An external agent runs only on the computer; offline its history stays readable and
  // the composer gives way to one line saying why (never the phone's own model, never a spinner).
  const agentOffline = kind === "bot" && !!page.entry?.agent && !page.online && !page.connecting;
  // The chat carries the Bot's colour (a group's is violet, as its bubbles).
  const tint = kind === "bot" ? (page.entry?.looks[0]?.color ?? "violet") : "violet";
  return (
    <PageTint name={tint}>
      <KeyboardAvoidingView
        style={{ flex: 1, backgroundColor: colors.bg }}
        // Android 15+ draws edge-to-edge, so the system no longer resizes the window for the
        // keyboard; the composer must be lifted on both platforms.
        behavior="padding"
      >
        <NavBar
          title={page.entry?.name ?? ""}
          subtitle={
            <ChatHeaderMeta
              page={page}
              onTopic={() => setSheet({ kind: "topics" })}
              onFolder={() => setSheet({ kind: "folder" })}
            />
          }
          lead={
            page.entry && (
              <ConversationAvatar
                row={page.entry}
                size={34}
                state={page.online && chat.runId ? "working" : "idle"}
              />
            )
          }
          titleHint={t("switchTopic")}
          onBack={() => router.back()}
          onTitlePress={() => setSheet({ kind: "topics" })}
          right={
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginRight: 4 }}>
              <View>
                <HeaderPill
                  icon="audit"
                  label={t("chatTaskPanel")}
                  onPress={() => setSheet({ kind: "panel" })}
                />
                {panelActive && (
                  <View
                    pointerEvents="none"
                    style={{
                      position: "absolute",
                      top: 2,
                      right: 2,
                      width: 8,
                      height: 8,
                      borderRadius: 4,
                      backgroundColor: panelAlert ? colors.warn : colors.accent,
                      borderWidth: 1.5,
                      borderColor: colors.bg,
                    }}
                  />
                )}
              </View>
              <HeaderPill
                icon="more"
                label={t("more")}
                onPress={() => setSheet({ kind: "more" })}
              />
            </View>
          }
        />
        {!page.online && !page.connecting && !agentOffline && (
          <View style={{ marginHorizontal: 16, marginTop: 4 }}>
            <OfflineHint kind={kind} botId={id} onDetails={() => setOfflineDetails(true)} />
          </View>
        )}
        <ErrorLine text={page.error && t(page.error)} />
        <ChatThread
          ref={thread}
          page={page}
          focus={focus}
          approvalFocus={approvalFocus}
          onMessage={(message) => setSheet({ kind: "message", message })}
          onRetry={(source) => void retry(source)}
        />
        {composer.legacyBusy && !agentOffline && (
          <Text style={[type.small, { color: colors.text2, marginHorizontal: 16 }]}>
            {t("pendingLegacyHint")}
          </Text>
        )}
        {agentOffline ? (
          <AgentOfflineBar />
        ) : (
          <Composer
            text={composer.text}
            onChangeText={composer.setText}
            onCaret={composer.setCaret}
            mentions={composer.mentionOptions}
            onMention={composer.pickMention}
            placeholder={placeholder}
            modeLabel={t(page.mode.mode === "plan" ? "modePlan" : "modeExecute")}
            running={!!chat.runId}
            sending={
              composer.action.busy ||
              composer.attachments.preparing ||
              page.topics.write.busy ||
              (!page.scope && !canCreate)
            }
            attached={composer.attachments.files.length > 0}
            tray={
              <AttachmentTray
                files={composer.attachments.files}
                preparing={composer.attachments.preparing}
                disabled={composer.action.busy}
                hint={composer.steering ? t("attachAfterReply") : undefined}
                onRemove={composer.attachments.remove}
              />
            }
            stopping={chat.stopAction.busy}
            onPlus={() => setSheet({ kind: "plus" })}
            onMode={() => setSheet({ kind: "mode" })}
            onSend={() => void send()}
            onStop={() => void stop()}
            suggestion={
              page.suggestion && {
                text: shared(page.suggestion.key),
                label: t("suggest", { text: shared(page.suggestion.key) }),
                onAccept: () => {
                  const key = page.suggestion?.key;
                  page.dismissSuggestion();
                  if (key) composer.setText(shared(key));
                },
              }
            }
          />
        )}
        <ChatSheets
          page={page}
          sheet={sheet}
          setSheet={setSheet}
          onBrowser={openBrowser}
          onApproval={(id) => thread.current?.focusApproval(id)}
        />
        <OfflineDetailsSheet
          visible={offlineDetails}
          wait={t("offlineUnavailable")}
          onClose={() => setOfflineDetails(false)}
        />
        <LeaveGuard
          // A send in flight owns its text and files already; only what is still typed is a draft.
          dirty={
            !composer.action.busy &&
            (!!composer.text.trim() ||
              composer.attachments.files.length > 0 ||
              composer.attachments.preparing)
          }
          title={t("leaveDraftTitle")}
          text={t("leaveDraftText")}
        />
      </KeyboardAvoidingView>
    </PageTint>
  );
}
