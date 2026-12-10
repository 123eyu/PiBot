import { useResidentHost, useRuntime } from "../../../runtime/context.tsx";
import { readBrowserTabs } from "../../browser/calls.ts";
import { useRemoteValue } from "./use-remote-value.ts";

/**
 * Whether this Bot's browser on the computer has pages (open or asleep), so the chat
 * page can offer the live view. DM only; a group Bot's browser is reached from the computer.
 * Disabled on resident hosts, which have no Electron Bot browser.
 */
export function useBrowser(kind: "bot" | "group", id: string) {
  const runtime = useRuntime();
  const { isResident } = useResidentHost();
  const enabled = kind === "bot" && !isResident;
  const state = useRemoteValue(
    enabled ? `browser:${id}` : undefined,
    (signal) => readBrowserTabs(runtime, { botId: id }, signal),
    ["browser.state"],
  );
  return {
    enabled,
    open: enabled && (!!state.value?.open || !!state.value?.sleeping),
    takeover: enabled && !!state.value?.takeover,
  };
}
