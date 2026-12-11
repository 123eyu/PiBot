import { approvalPausesAtDeadline } from "@pibot/client-core";
import { useRouter } from "expo-router";
import { RefreshControl, ScrollView, View } from "react-native";
import { useLinkState, useResidentHost, useSharedText, useText } from "../../runtime/context.tsx";
import { space } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import { Banner, Button, ErrorLine, FootNote, SectionTitle } from "../../ui/controls.tsx";
import { OfflineBanner, TabHeader } from "../../ui/headers.tsx";
import { useTabBarInset } from "../../ui/tab-bar.tsx";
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

export function ApprovalsScreen() {
  const colors = useColors(),
    t = useText(),
    shared = useSharedText(),
    router = useRouter(),
    mobile = useLinkState(),
    approvals = useApprovals(),
    { isResident } = useResidentHost(),
    tabInset = useTabBarInset();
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
  const subtitle = connecting ? t(mobile.reconnecting ? "reconnecting" : "connecting") : undefined;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TabHeader title={shared("nowView.tab")} tab="approvals" subtitle={subtitle} />
      <ScrollView
        contentContainerStyle={{ paddingBottom: tabInset, gap: 10 }}
        refreshControl={
          <RefreshControl
            refreshing={false}
            onRefresh={() => {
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
        {/* Keep the approval list stationary across connecting → online; show banner only when offline. */}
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
                  ? shared(now.error === "olderHost" ? "nowView.olderHost" : "nowView.unavailable")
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
        <SectionTitle title={shared("nowView.waiting")} />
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
                onOpen={() => router.push(`/approval/${approval.id}`)}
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
            (now.value || now.error === "olderHost") && (
              <NowNote text={shared("nowView.empty.waiting")} />
            )
          }
        />
        <NowUpcomingList items={now.value?.upcoming} more={now.value?.more.upcoming} />
      </ScrollView>
    </View>
  );
}
