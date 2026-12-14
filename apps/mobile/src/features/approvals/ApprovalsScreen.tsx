import { approvalPausesAtDeadline, nowRunDetail } from "@pibot/client-core";
import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import {
  useLinkState,
  useMobileSelector,
  useResidentHost,
  useSharedText,
  useText,
} from "../../runtime/context.tsx";
import { cardShadow, radius, space, type } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import { Banner, Button, ErrorLine, FootNote, ListCard } from "../../ui/controls.tsx";
import { OfflineBanner, TabHeader } from "../../ui/headers.tsx";
import { Icon } from "../../ui/icons.tsx";
import { useTabBarInset } from "../../ui/tab-bar.tsx";
import { TodosScreen } from "../todos/TodosScreen.tsx";
import { useTodos } from "../todos/todos-context.tsx";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { useApprovals } from "./approvals-context.tsx";
import { ComputerRequests, useComputerRequests } from "./ComputerRequests.tsx";
import { DreamSummaryCard, useDreamSummary } from "./DreamSummaryCard.tsx";
import { HeldPlans } from "./HeldPlans.tsx";
import { NowNote, NowRunningList, NowUpcomingList } from "./NowSections.tsx";
import { NowWaitingItem } from "./NowWaitingItem.tsx";
import { PhoneWaiting } from "./PhoneWaiting.tsx";
import { RoutineProposals } from "./RoutineProposals.tsx";
import { useNowView } from "./use-now-view.ts";

type InboxSegment = "needs_action" | "now" | "mine";

function InboxSegments({
  value,
  onChange,
  needsAction,
  running,
  mine,
}: {
  value: InboxSegment;
  onChange: (next: InboxSegment) => void;
  needsAction: number;
  running: number;
  mine: number;
}) {
  const colors = useColors(),
    t = useText();
  const segments: { id: InboxSegment; label: string; count: number; hot?: boolean }[] = [
    { id: "needs_action", label: t("inboxNeedsAction"), count: needsAction, hot: true },
    { id: "now", label: t("inboxNow"), count: running },
    { id: "mine", label: t("inboxMine"), count: mine },
  ];
  return (
    <View
      accessibilityRole="tablist"
      style={{
        marginHorizontal: space.page,
        marginBottom: 10,
        padding: 3,
        borderRadius: radius.row,
        backgroundColor: colors.hover,
        flexDirection: "row",
        gap: 3,
      }}
    >
      {segments.map((seg) => {
        const active = seg.id === value;
        return (
          <Pressable
            key={seg.id}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={seg.count ? `${seg.label} ${seg.count}` : seg.label}
            onPress={() => onChange(seg.id)}
            style={[
              {
                flex: 1,
                minHeight: 36,
                paddingHorizontal: 6,
                borderRadius: radius.row - 2,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                backgroundColor: active ? colors.card : "transparent",
              },
              active && cardShadow(colors),
            ]}
          >
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{
                fontSize: 13,
                lineHeight: 18,
                color: active ? colors.text : colors.text2,
                fontWeight: active ? "600" : "400",
                flexShrink: 1,
              }}
            >
              {seg.label}
            </Text>
            {seg.count > 0 &&
              (seg.hot ? (
                <View
                  style={{
                    minWidth: 18,
                    height: 18,
                    paddingHorizontal: 5,
                    borderRadius: 9,
                    backgroundColor: colors.danger,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      lineHeight: 14,
                      fontWeight: "600",
                      color: colors["avatar-eye"],
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {seg.count > 99 ? "99+" : seg.count}
                  </Text>
                </View>
              ) : (
                <Text
                  style={{
                    fontSize: 12,
                    lineHeight: 16,
                    color: colors.text2,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {seg.count}
                </Text>
              ))}
          </Pressable>
        );
      })}
    </View>
  );
}

/** Unified Inbox tab: Needs action (all approvals & decisions) · Now (running) · Mine (personal to-dos). */
export function ApprovalsScreen() {
  const colors = useColors(),
    t = useText(),
    shared = useSharedText(),
    router = useRouter(),
    mobile = useLinkState(),
    approvals = useApprovals(),
    todos = useTodos(),
    { isResident } = useResidentHost(),
    selectedName = useMobileSelector(
      (state) => state.devices.find((device) => device.id === state.selectedId)?.name,
    ),
    tabInset = useTabBarInset();
  const [segment, setSegment] = useState<InboxSegment>("needs_action");
  const { items } = approvals;
  const now = useNowView();
  const computer = useComputerRequests();
  const dream = useDreamSummary();
  const connecting = mobile.status === "connecting";
  const shownApprovals = new Set(items.map((item) => item.id));
  const shownPlans = new Set(approvals.held.plans.map((plan) => plan.card.id));
  const shownProposals = new Set(approvals.proposals.items.map((item) => item.proposal.id));
  const shownHandoffs = new Set(computer.notices.map((notice) => notice.id));
  const moreWaiting = (now.value?.waiting ?? []).filter((item) => {
    switch (item.kind) {
      case "approval":
      case "routine_approval":
        return !shownApprovals.has(item.approval.id);
      case "group_plan":
        return !shownPlans.has(item.card.id);
      case "routine_proposal":
        return !shownProposals.has(item.proposal.id);
      case "computer_handoff":
        return !shownHandoffs.has(item.notice.id);
      default:
        return true;
    }
  });
  const openMineCount = useMemo(
    () => todos.rows.filter((row) => row.status === "open").length,
    [todos.rows],
  );
  const runningRuns = now.value?.running ?? [];
  const needsActionCount = Math.max(
    approvals.waiting,
    items.length +
      approvals.held.plans.length +
      approvals.proposals.items.length +
      computer.requests.length +
      computer.notices.length +
      moreWaiting.length +
      (dream.item ? 1 : 0),
  );
  const firstRun = runningRuns[0];
  const hostName =
    selectedName || shared(isResident ? "nowView.resident" : "nowView.pairedComputer");
  const subtitle = connecting ? t(mobile.reconnecting ? "reconnecting" : "connecting") : undefined;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TabHeader title={t("inboxTab")} tab="approvals" subtitle={subtitle}>
        <InboxSegments
          value={segment}
          onChange={setSegment}
          needsAction={needsActionCount}
          running={runningRuns.length}
          mine={openMineCount}
        />
      </TabHeader>
      <ScrollView
        contentContainerStyle={{ paddingBottom: tabInset, gap: 10 }}
        refreshControl={
          <RefreshControl
            refreshing={false}
            onRefresh={() => {
              if (segment === "mine") {
                todos.refresh();
                return;
              }
              void approvals.load();
              void approvals.held.load();
              void approvals.proposals.load();
              dream.reload();
              void now.refresh();
            }}
            tintColor={colors.text2}
          />
        }
      >
        {segment === "mine" ? (
          <TodosScreen embedded />
        ) : segment === "now" ? (
          <>
            {mobile.status !== "online" && !connecting && (
              <View style={{ marginHorizontal: space.page, marginTop: 2, marginBottom: 2 }}>
                <OfflineBanner text={t("approvalsOffline")} />
              </View>
            )}
            {mobile.status === "online" && (!now.value || now.error) && (
              <View style={{ marginHorizontal: space.page }}>
                <Banner
                  text={
                    now.error
                      ? shared(
                          now.error === "olderHost" ? "nowView.olderHost" : "nowView.unavailable",
                        )
                      : shared("common.loading")
                  }
                  icon={now.error ? "clock" : "spinner"}
                  action={
                    now.error === "failed"
                      ? { title: shared("common.retry"), onPress: () => void now.refresh() }
                      : undefined
                  }
                />
              </View>
            )}
            <NowRunningList view={now} />
            <NowUpcomingList items={now.value?.upcoming} more={now.value?.more.upcoming} />
          </>
        ) : (
          <>
            {/* Keep the approval list stationary across connecting → online; show banner only when offline. */}
            {mobile.status !== "online" && !connecting && (
              <View style={{ marginHorizontal: space.page, marginTop: 2, marginBottom: 2 }}>
                <OfflineBanner text={t("approvalsOffline")} />
              </View>
            )}
            {mobile.status === "online" && now.error && (
              <View style={{ marginHorizontal: space.page }}>
                <Banner
                  text={shared(
                    now.error === "olderHost" ? "nowView.olderHost" : "nowView.unavailable",
                  )}
                  icon="clock"
                  action={
                    now.error === "failed"
                      ? { title: shared("common.retry"), onPress: () => void now.refresh() }
                      : undefined
                  }
                />
              </View>
            )}
            <ErrorLine text={approvals.action.error && t(approvals.action.error)} />
            {/* The computer's inbox lists plans waiting for a choice; the phone shows them here too. */}
            <HeldPlans online={mobile.status === "online"} />
            {!isResident && <ComputerRequests view={computer} />}
            {/* A Bot's routine proposals: the same card as under its message in the chat. */}
            <RoutineProposals />
            <DreamSummaryCard view={dream} />
            {items.length > 0 && (
              <>
                {items.map((approval) => (
                  <ApprovalCard
                    key={approval.id}
                    approval={approval}
                    onOpen={(chooseItems) =>
                      router.push(
                        chooseItems
                          ? `/approval/${approval.id}?select=1`
                          : `/approval/${approval.id}`,
                      )
                    }
                  />
                ))}
                {approvals.hasMore && (
                  <Button
                    title={t("loadEarlier")}
                    style={{ alignSelf: "center", marginTop: 12 }}
                    onPress={() => void approvals.load(true)}
                  />
                )}
                {items.some(approvalPausesAtDeadline) && <FootNote text={t("approvalsFootChat")} />}
                {items.some((approval) => approval.routineRunId && !approval.draft) && (
                  <FootNote text={t("approvalsFootRoutine")} />
                )}
              </>
            )}
            {moreWaiting.map((item) => (
              <NowWaitingItem key={item.cursor} item={item} refresh={() => void now.refresh()} />
            ))}
            {now.value?.more.waiting && <NowNote text={shared("nowView.more")} />}
            <PhoneWaiting
              empty={
                !approvals.action.busy &&
                !items.length &&
                !moreWaiting.length &&
                !approvals.held.plans.length &&
                !approvals.proposals.items.length &&
                !computer.requests.length &&
                !computer.notices.length &&
                !dream.item &&
                (now.value || now.error === "olderHost" || mobile.status !== "online") && (
                  <NowNote text={shared("nowView.empty.waiting")} />
                )
              }
            />
            {firstRun && (
              <ListCard>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setSegment("now")}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    padding: 14,
                    gap: 10,
                    backgroundColor: pressed ? colors.hover : "transparent",
                  })}
                >
                  <View
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: 7,
                      backgroundColor: colors.accentBg,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <View
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 4,
                        backgroundColor: colors.accent,
                      }}
                    />
                  </View>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text numberOfLines={1} style={[type.rowTitle, { color: colors.text }]}>
                      {firstRun.title
                        ? t("inboxRunningPreview", {
                            bot: firstRun.botName || shared("workspace.botUnknown"),
                            title: firstRun.title,
                          })
                        : t("inboxRunningPreviewUnnamed", {
                            bot: firstRun.botName || shared("workspace.botUnknown"),
                          })}
                    </Text>
                    <Text numberOfLines={1} style={[type.caption, { color: colors.text2 }]}>
                      {t("inboxRunningPreviewMeta", {
                        detail:
                          nowRunDetail(firstRun, shared) || shared(`nowView.kind.${firstRun.kind}`),
                        device: firstRun.runner?.name || hostName,
                      })}
                    </Text>
                  </View>
                  <Icon name="chevronRight" color={colors.text2} size={16} />
                </Pressable>
              </ListCard>
            )}
          </>
        )}
      </ScrollView>
    </View>
  );
}
