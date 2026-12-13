import { withBotContactName } from "@pibot/client-core";
import type { AuditEntry, Bot } from "@pibot/protocol";
import type { ActivityEntry } from "./activity.ts";
import { commandKey } from "./pager.ts";
import { RoutineRunRow } from "./RoutineRunRow.tsx";
import { AuditRow } from "./Row.tsx";

export function ActivityRow({
  entry,
  bot,
  sources,
  botNameOf,
  expanded,
  selected,
  toggle,
  onOpenDrawer,
}: {
  entry: ActivityEntry;
  bot?: Bot;
  sources: Map<string, AuditEntry>;
  /** Names a Bot another Bot contacted; its rows recorded the id the model passed. */
  botNameOf(botId: string): string | undefined;
  expanded: boolean;
  selected?: boolean;
  toggle(): void;
  onOpenDrawer?(): void;
}) {
  return entry.type === "routine-run" ? (
    <RoutineRunRow
      run={entry.run}
      expanded={expanded}
      selected={selected}
      toggle={toggle}
      onOpenDrawer={onOpenDrawer}
    />
  ) : (
    <AuditRow
      entry={withBotContactName(entry.entry, botNameOf)}
      bot={bot}
      source={sources.get(commandKey(entry.entry))}
      expanded={expanded}
      selected={selected}
      toggle={toggle}
      onOpenDrawer={onOpenDrawer}
    />
  );
}
