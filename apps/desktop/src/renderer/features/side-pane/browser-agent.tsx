import type { BrowserPaneAgent } from "@pibot/browser/ui";
import { activeToolLabel, toolTarget } from "@pibot/client-core";
import type { Approval } from "@pibot/protocol";
import { BotAvatar, type BotAvatarSource, useT } from "@pibot/renderer-kit";
import { useMemo } from "react";
import { ApprovalCard, type ApprovalDecision } from "../chat/tools/ApprovalCard.tsx";
import type { ActivityState } from "../chat/tools/local-activity.ts";

const isBrowserTool = (tool: string) => tool.startsWith("browser_");

/**
 * The run as the Bot browser's "Bot at work" layer needs it: whether its latest step is in the
 * browser, what that step is in plain words, and the approval it waits for. Only the run of this
 * chat counts, so another chat's run never lights this browser up.
 */
export function useBrowserAgent(options: {
  bot: BotAvatarSource | undefined;
  runId: string | undefined;
  activity: ActivityState;
  waiting: Approval | undefined;
  conversationId: string | undefined;
  decide: ApprovalDecision | undefined;
  refresh(): Promise<void>;
  stopping: boolean;
  onStop(): void;
}): BrowserPaneAgent | undefined {
  const t = useT();
  const { bot, runId, activity, waiting, conversationId, decide, refresh, stopping, onStop } =
    options;
  // Steps of this run in order; the activity list is short (one chat's live run).
  const steps = useMemo(
    () => (runId ? activity.tools.filter((tool) => tool.runId === runId) : []),
    [activity.tools, runId],
  );
  return useMemo(() => {
    const last = steps.at(-1);
    if (!runId || !last) return undefined;
    const waitingTool =
      waiting && waiting.runId === runId
        ? steps.find((step) => step.toolCallId === waiting.toolCallId)
        : undefined;
    const card =
      waiting && waitingTool && isBrowserTool(waitingTool.tool) && decide ? (
        <ApprovalCard
          key={waiting.id}
          approval={waiting}
          mirror
          conversationId={conversationId}
          refresh={refresh}
          decide={decide}
        />
      ) : undefined;
    if (!card && !isBrowserTool(last.tool)) return undefined;
    return {
      acting: true,
      waiting: !!card,
      avatar: <BotAvatar bot={bot} size={26} />,
      doing: activeToolLabel(last.tool, toolTarget(last.tool, last.summary) || undefined, t),
      step: steps.length,
      card,
      stopping,
      onStop,
    };
  }, [steps, runId, waiting, decide, conversationId, refresh, bot, stopping, onStop, t]);
}
