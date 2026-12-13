import { BrowserPane, useBrowserActivity } from "@pibot/browser/ui";
import type { Peer } from "@pibot/renderer-kit";
import { useCallback, useEffect, useState } from "react";
import { useBrowserAgent } from "./browser-agent.tsx";
import { useBrowserPaneRequests } from "./browser-requests.ts";
import type { SidePaneControl } from "./use-side-pane.ts";

const IDLE_RUN: Parameters<typeof useBrowserAgent>[0] = {
  bot: undefined,
  runId: undefined,
  activity: { approvals: [], tools: [], error: false },
  waiting: undefined,
  conversationId: undefined,
  decide: undefined,
  refresh: async () => {},
  stopping: false,
  onStop: () => {},
};

/**
 * Activity only updates the indicator. Only explicit user requests switch the open pane.
 */
export function useBrowserSlot(
  botId: string | undefined,
  options: { peer: Peer | null; running: boolean; pane: SidePaneControl; otherPanelOpen: boolean },
) {
  const activity = useBrowserActivity(botId, { running: options.running, peer: options.peer });
  // The user opened a page in this Bot's browser (chat line or Records): show it.
  const { show } = options.pane;
  useBrowserPaneRequests(botId ? [botId] : [], () => show("browser"));
  return {
    available: activity.active || activity.sleeping,
    live:
      !activity.sleeping &&
      !!activity.state?.open &&
      (options.running || activity.state.takeover || activity.state.recording),
  };
}

export function BrowserSlot({
  botId,
  botName,
  groupId,
  peer,
  pane,
  running,
  conversationId,
  onFeedback,
  run,
}: {
  botId: string;
  botName: string;
  groupId?: string;
  peer: Peer | null;
  pane: SidePaneControl;
  running: boolean;
  conversationId?: string;
  onFeedback?(conversationId: string, text: string): void;
  /** This chat's run, for the glow, cursor and pill over the page while it works here. */
  run?: Parameters<typeof useBrowserAgent>[0];
}) {
  const agent = useBrowserAgent(run ?? IDLE_RUN);
  // One header row. The side pane draws none for this tab; the browser's own header
  // carries fullscreen, wide and close.
  return (
    <BrowserPane
      botId={botId}
      botName={botName}
      groupId={groupId}
      peer={peer}
      running={running}
      conversationId={conversationId}
      onFeedback={onFeedback}
      agent={run ? agent : undefined}
      wide={pane.wide}
      onToggleWide={pane.toggleWide}
      onClose={pane.close}
      fullscreen={pane.full}
      onToggleFullscreen={pane.toggleFull}
    />
  );
}

/** Reports one member's browser activity; renders nothing (hooks cannot loop over members). */
function BrowserWatch({
  botId,
  peer,
  running,
  report,
  groupId,
}: {
  botId: string;
  peer: Peer | null;
  running: boolean;
  report(botId: string, active: boolean, live: boolean): void;
  groupId?: string;
}) {
  const { active, sleeping, state } = useBrowserActivity(botId, { running, peer, groupId });
  // A sleeping browser still offers its tabs in the pane.
  const shown = active || sleeping;
  const live = !sleeping && !!state?.open && (running || state.takeover || state.recording);
  useEffect(() => {
    report(botId, shown, live);
    return () => report(botId, false, false);
  }, [botId, shown, live, report]);
  return null;
}

/**
 * Group chats: whichever member is using its browser gets the tab (the first one in member
 * order when several are). Returns the watchers to render and the Bot to show.
 */
export function useGroupBrowserSlot(
  botIds: string[],
  options: {
    groupId: string | undefined;
    peer: Peer | null;
    running: boolean;
    pane: SidePaneControl;
    otherPanelOpen: boolean;
  },
) {
  const [activity, setActivity] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const report = useCallback((botId: string, active: boolean, live: boolean) => {
    setActivity((previous) => {
      if (active ? previous.get(botId) === live : !previous.has(botId)) return previous;
      const next = new Map(previous);
      if (active) next.set(botId, live);
      else next.delete(botId);
      return next;
    });
  }, []);
  // The member whose browser the user just opened a page in is shown first.
  const [preferred, setPreferred] = useState<string>();
  const { show } = options.pane;
  const scopedBotIds = options.groupId ? botIds : [];
  useBrowserPaneRequests(
    scopedBotIds,
    (id) => {
      setPreferred(id);
      show("browser");
    },
    options.groupId,
  );
  const botId =
    preferred && activity.has(preferred) ? preferred : scopedBotIds.find((id) => activity.has(id));
  const watchers = scopedBotIds.map((id) => (
    <BrowserWatch
      key={`${options.groupId}:${id}`}
      botId={id}
      groupId={options.groupId}
      peer={options.peer}
      running={options.running}
      report={report}
    />
  ));
  return { botId, watchers, live: !!botId && activity.get(botId) === true };
}
