import { approvalText } from "@pibot/client-core";
import { useRouter } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, RefreshControl, Text, View } from "react-native";
import { useOffline } from "../../offline/OfflineProvider.tsx";
import {
  useLanguage,
  useMobileSelector,
  useResidentHost,
  useRuntime,
  useText,
} from "../../runtime/context.tsx";
import { radius, space, type } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import {
  Banner,
  Button,
  EmptyState,
  ErrorLine,
  ListCard,
  SearchField,
  Separator,
} from "../../ui/controls.tsx";
import { ComputerStatus, HeaderPill, TabHeader } from "../../ui/headers.tsx";
import { Icon } from "../../ui/icons.tsx";
import { OptionRow, Sheet, SheetTitle } from "../../ui/sheet.tsx";
import { useTabBarInset } from "../../ui/tab-bar.tsx";
import { useTimeText } from "../../ui/time.ts";
import { useApprovals } from "../approvals/approvals-context.tsx";
import { useRemoteValue } from "../chat/controls/use-remote-value.ts";
import { OfflineDetailsSheet } from "../offline/OfflineDetailsSheet.tsx";
import { ConversationRow } from "./ConversationRow.tsx";
import { useConversations } from "./conversations-context.tsx";
import { type Conversation, conversationKey } from "./model.ts";

/** Placeholder rows while the first connection runs and nothing is cached yet. */
function Skeleton() {
  const colors = useColors();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: space.rowPad }}
    >
      <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: colors.tert }} />
      <View style={{ flex: 1, gap: 8 }}>
        <View style={{ width: "40%", height: 14, borderRadius: 8, backgroundColor: colors.tert }} />
        <View style={{ width: "75%", height: 12, borderRadius: 8, backgroundColor: colors.tert }} />
      </View>
    </View>
  );
}

/** A list row that re-renders only when its conversation or marks change, not with the page. */
const Row = memo(function Row({
  row,
  pinned,
  unread,
  running,
  waiting,
  unavailable,
  onOpen,
}: {
  row: Conversation;
  pinned: boolean;
  unread: boolean;
  running: boolean;
  waiting?: string;
  unavailable: boolean;
  onOpen: (row: Conversation) => void;
}) {
  return (
    <ConversationRow
      row={row}
      pinned={pinned}
      unread={unread}
      running={running}
      waiting={waiting}
      unavailable={unavailable}
      onPress={() => onOpen(row)}
    />
  );
});

const rowKey = (row: Conversation) => row.key;
const RowGap = () => <View style={{ height: 2 }} />;
const SKELETON = ["a", "b", "c", "d", "e"].map((key) => <Skeleton key={key} />);

/** Single calm notice card on the Chats tab linking straight to Inbox when anything needs action. */
function WaitingNoticeCard({
  count,
  summary,
  onPress,
}: {
  count: number;
  summary: string;
  onPress: () => void;
}) {
  const colors = useColors(),
    t = useText();
  const title = t(count === 1 ? "chatWaitingTitleOne" : "chatWaitingTitle", { count });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${summary}`}
      onPress={onPress}
      style={({ pressed }) => ({
        marginHorizontal: space.page,
        marginBottom: 10,
        paddingVertical: 12,
        paddingHorizontal: 14,
        borderRadius: radius.card,
        borderWidth: 1,
        borderColor: colors.b2,
        backgroundColor: pressed ? colors.hover : colors.accentBg,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
      })}
    >
      <View
        style={{
          width: 34,
          height: 34,
          borderRadius: 10,
          backgroundColor: colors.warnBg,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon name="hand" color={colors.warn} size={18} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={[type.rowTitle, { color: colors.text }]}>
          {title}
        </Text>
        <Text numberOfLines={2} style={[type.caption, { color: colors.text2 }]}>
          {summary}
        </Text>
      </View>
      <Icon name="chevronRight" color={colors.text2} size={16} />
    </Pressable>
  );
}

/** Computer-offline card: elapsed time, which Bots reply on the phone, and tap for details. */
function ComputerOfflineCard({
  lastSeen,
  readyNames,
  onPress,
}: {
  lastSeen?: number;
  readyNames: string[];
  onPress: () => void;
}) {
  const colors = useColors(),
    t = useText(),
    language = useLanguage(),
    time = useTimeText();
  const elapsedMs = lastSeen ? Math.max(0, Date.now() - lastSeen) : undefined;
  const title =
    elapsedMs !== undefined && elapsedMs >= 60_000
      ? t("chatOfflineCardTitle", { duration: time.duration(elapsedMs) })
      : t("chatOfflineCardTitlePlain");
  const separator = language === "zh" ? "、" : ", ";
  const body = readyNames.length
    ? t("chatOfflineWithPhone", { names: readyNames.slice(0, 3).join(separator) })
    : t("chatOfflineWaitOnly");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${body}`}
      onPress={onPress}
      style={({ pressed }) => ({
        marginHorizontal: space.page,
        marginBottom: 10,
        paddingVertical: 12,
        paddingHorizontal: 14,
        borderRadius: radius.card,
        borderWidth: 1,
        borderColor: colors.b2,
        backgroundColor: pressed ? colors.hover : colors.warnBg,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
      })}
    >
      <View
        style={{
          width: 34,
          height: 34,
          borderRadius: 10,
          backgroundColor: colors.card,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon name="phone" color={colors.warn} size={18} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={[type.rowTitle, { color: colors.text }]}>
          {title}
        </Text>
        <Text numberOfLines={3} style={[type.caption, { color: colors.text2 }]}>
          {body}
        </Text>
      </View>
      <Icon name="chevronRight" color={colors.text2} size={16} />
    </Pressable>
  );
}

/** The desktop sidebar as a page: pinned chats first, then every chat by last activity. */
export function ChatListScreen() {
  const colors = useColors(),
    t = useText(),
    language = useLanguage(),
    router = useRouter(),
    runtime = useRuntime(),
    mobile = useMobileSelector((s) => ({
      status: s.status,
      reconnecting: s.reconnecting,
      devices: s.devices,
      selectedId: s.selectedId,
      lastSeen: s.lastSeen,
    })),
    list = useConversations(),
    approvals = useApprovals(),
    offline = useOffline(),
    resident = useResidentHost();
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [offlineDetails, setOfflineDetails] = useState(false);
  const [backOnlineBanner, setBackOnlineBanner] = useState(false);
  const prevStatus = useRef(mobile.status);
  const opening = useRef(0);
  const tabInset = useTabBarInset();
  const online = mobile.status === "online";
  const connecting = mobile.status === "connecting";
  const canReplyOffline = offline.unreachable && offline.ready.length > 0;
  const computer = mobile.devices.find((d) => d.id === mobile.selectedId)?.name ?? "";

  // Brief calm confirmation when transitioning from offline back to online, then collapse.
  useEffect(() => {
    const wasOffline = prevStatus.current === "offline";
    prevStatus.current = mobile.status;
    if (!wasOffline || mobile.status !== "online") return;
    setBackOnlineBanner(true);
    const timer = setTimeout(() => setBackOnlineBanner(false), 1_500);
    return () => clearTimeout(timer);
  }, [mobile.status]);

  const inbox = useRemoteValue(
    approvals.total > 0 ? "chat-list-approval-origins" : undefined,
    (signal) => runtime.call("inbox.list", { kind: "approval", limit: 50 }, signal),
    ["inbox.changed", "approval.requested", "approval.resolved"],
  );
  const rows = useMemo(() => {
    if (query) {
      const match = query.trim().toLowerCase();
      return list.rows.filter((row) => row.name.toLowerCase().includes(match));
    }
    // Old cached pins keep their activity order until the next sync supplies their positions.
    const pinned = list.rows
      .filter((row) => row.pinned)
      .sort(
        (a, b) => (a.pinOrder ?? Number.MAX_SAFE_INTEGER) - (b.pinOrder ?? Number.MAX_SAFE_INTEGER),
      );
    return [...pinned, ...list.rows.filter((row) => !row.pinned)];
  }, [list.rows, query]);

  // One pass over the approvals instead of a search per row: the waiting line of each chat.
  const waitingByKey = useMemo(() => {
    const groupTopics = new Set(
      list.rows.flatMap((row) => (row.kind === "group" && row.topicId ? [row.topicId] : [])),
    );
    const groupByTopic = new Map(
      list.rows.flatMap((row) =>
        row.kind === "group" && row.topicId ? [[row.topicId, row.key] as const] : [],
      ),
    );
    const byKey = new Map<string, string>();
    const grouped = new Set<string>();
    for (const item of inbox.value ?? []) {
      if (item.kind !== "approval") continue;
      const { approval, origin } = item;
      if (!origin?.groupId) continue;
      grouped.add(approval.id);
      const key = conversationKey("group", origin.groupId);
      if (!byKey.has(key))
        byKey.set(
          key,
          `${origin.botName ?? t("gpMember")} · ${approvalText(approval, language).title}`,
        );
    }
    for (const card of approvals.items) {
      const groupKey = groupByTopic.get(card.conversationId ?? "");
      const botKey =
        grouped.has(card.id) || groupTopics.has(card.conversationId ?? "")
          ? undefined
          : conversationKey("bot", card.botId);
      const title = approvalText(card, language).title;
      const bot = list.bots.get(card.botId)?.name;
      // The first pending card of a chat names it, as the per-row search did.
      if (groupKey && !byKey.has(groupKey)) byKey.set(groupKey, bot ? `${bot}：${title}` : title);
      if (botKey && !byKey.has(botKey)) byKey.set(botKey, title);
    }
    return byKey;
  }, [list.rows, list.bots, approvals.items, inbox.value, language, t]);

  const waitingSummary = useMemo(() => {
    const parts: string[] = [];
    for (const card of approvals.items.slice(0, 2)) {
      const bot = list.bots.get(card.botId)?.name;
      const title = approvalText(card, language).title;
      parts.push(bot ? `${bot}${language === "zh" ? "" : ": "}${title}` : title);
    }
    if (parts.length < 2) {
      for (const plan of approvals.held.plans.slice(0, 2 - parts.length)) {
        parts.push(plan.card.plan.name);
      }
    }
    if (parts.length < 2) {
      for (const item of approvals.proposals.items.slice(0, 2 - parts.length)) {
        if (item.proposal.payload.draft.name) parts.push(item.proposal.payload.draft.name);
      }
    }
    return parts.length ? parts.join(" · ") : t("chatWaitingFallback");
  }, [approvals.items, approvals.held.plans, approvals.proposals.items, list.bots, language, t]);

  const readyBotNames = useMemo(
    () =>
      offline.ready
        .map((id) => list.bots.get(id)?.name ?? list.find("bot", id)?.name)
        .filter((name): name is string => !!name),
    [offline.ready, list],
  );

  const open = useCallback(
    async (row: Conversation) => {
      const request = ++opening.current;
      const pathname = "/conversation/[kind]/[id]";
      const params = { kind: row.kind, id: row.id };
      // Older or disconnected computers can still open the chat normally.
      const approval =
        row.kind === "group" && online && waitingByKey.has(row.key)
          ? await runtime
              .call("approvals.groupFocus", { groupId: row.id }, undefined, 4_000)
              .catch(() => null)
          : null;
      if (request !== opening.current) return;
      router.push({
        pathname,
        params: approval
          ? { ...params, topic: approval.topicId, approvalFocus: approval.approvalId }
          : params,
      });
    },
    [online, router, runtime, waitingByKey],
  );

  const header = (
    <View style={{ paddingBottom: 2 }}>
      {searching && (
        <SearchField value={query} onChangeText={setQuery} placeholder={t("search")} />
      )}
      {backOnlineBanner && online && (
        <View
          accessibilityRole="text"
          style={{
            marginHorizontal: space.page,
            marginBottom: 10,
            paddingVertical: 8,
            paddingHorizontal: 12,
            borderRadius: radius.row,
            backgroundColor: colors.okBg,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
          }}
        >
          <Icon name="check" color={colors.ok} size={15} />
          <Text style={[type.caption, { color: colors.ok, fontWeight: "600" }]}>
            {t("computerBackOnline")}
          </Text>
        </View>
      )}
      {online && approvals.waiting > 0 && (
        <WaitingNoticeCard
          count={approvals.waiting}
          summary={waitingSummary}
          onPress={() => router.navigate("/(tabs)/approvals")}
        />
      )}
      {online && resident.setupNeeded && (
        <View style={{ marginHorizontal: space.page, marginBottom: 10 }}>
          <Banner
            tone="warn"
            icon="key"
            text={t("hostSetupBanner")}
            action={{
              title: t("hostSetupBannerAction"),
              onPress: () => router.push("/host-setup"),
            }}
          />
        </View>
      )}
      {!online && !connecting && (
        <ComputerOfflineCard
          lastSeen={mobile.lastSeen}
          readyNames={readyBotNames}
          onPress={() =>
            canReplyOffline ? router.push("/offline") : setOfflineDetails(true)
          }
        />
      )}
      {!online && connecting && !list.rows.length && (
        <View style={{ marginHorizontal: space.page, marginBottom: 10 }}>
          <Banner
            tone="accent"
            icon="spinner"
            text={
              mobile.reconnecting ? t("reconnecting") : t("listConnecting", { name: computer })
            }
          />
        </View>
      )}
      <ErrorLine text={list.action.error && t(list.action.error)} />
    </View>
  );

  const empty =
    connecting && !list.rows.length ? (
      <View style={{ gap: 2 }}>{SKELETON}</View>
    ) : !rows.length && !list.action.busy ? (
      <EmptyState
        icon="message"
        title={query ? t("noMatch") : t("noChats")}
        hint={query ? undefined : t("noChatsHint")}
      />
    ) : undefined;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TabHeader
        title={t("chat")}
        tab="chat"
        subtitle={<ComputerStatus />}
        actions={
          <>
            <HeaderPill
              icon={searching ? "close" : "search"}
              label={t("chatSearchPlaceholder")}
              onPress={() => {
                if (searching) setQuery("");
                setSearching((openSearch) => !openSearch);
              }}
            />
            <HeaderPill
              icon="plus"
              label={t("chatAddTitle")}
              onPress={() => setAddOpen(true)}
            />
          </>
        }
      />
      <Sheet visible={addOpen} onClose={() => setAddOpen(false)}>
        <SheetTitle text={t("chatAddTitle")} />
        <ListCard flush>
          <OptionRow
            title={t("contacts")}
            lead={<Icon name="users" color={colors.text} size={18} />}
            right={<Icon name="chevronRight" color={colors.text2} size={16} />}
            onPress={() => {
              setAddOpen(false);
              router.push("/contacts");
            }}
          />
          <Separator />
          <OptionRow
            title={t("newGroup")}
            lead={<Icon name="plus" color={colors.text} size={18} />}
            disabled={!online}
            right={<Icon name="chevronRight" color={colors.text2} size={16} />}
            onPress={() => {
              setAddOpen(false);
              router.push("/settings/new-group");
            }}
          />
        </ListCard>
        <Button size="lg" variant="ghost" title={t("close")} onPress={() => setAddOpen(false)} />
      </Sheet>
      <OfflineDetailsSheet
        visible={offlineDetails}
        can={canReplyOffline ? t("offlineDetailsList") : undefined}
        wait={!canReplyOffline ? t("offlineDetailsListWait") : undefined}
        onClose={() => setOfflineDetails(false)}
      />
      {/* Virtualized: a computer with hundreds of Bots and groups mounts only the rows on screen. */}
      <FlatList
        data={rows}
        keyExtractor={rowKey}
        renderItem={({ item: row }) => (
          <Row
            row={row}
            pinned={!query && !!row.pinned}
            unread={list.unread.has(row.key)}
            running={
              online &&
              !!list.running[row.key] &&
              (row.kind !== "group" || !waitingByKey.has(row.key))
            }
            waiting={waitingByKey.get(row.key)}
            unavailable={!online && !!row.agent}
            onOpen={open}
          />
        )}
        ItemSeparatorComponent={RowGap}
        ListHeaderComponent={header}
        ListFooterComponent={rows.length ? <View style={{ height: 8 }} /> : undefined}
        ListEmptyComponent={empty}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: tabInset }}
        initialNumToRender={14}
        maxToRenderPerBatch={10}
        windowSize={11}
        refreshControl={
          <RefreshControl
            refreshing={false}
            onRefresh={() => void list.load()}
            tintColor={colors.text2}
          />
        }
      />
    </View>
  );
}
