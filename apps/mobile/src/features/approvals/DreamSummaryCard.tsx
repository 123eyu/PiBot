import { memoryDreamInboxLine, memoryDreamTitleKey } from "@pibot/i18n";
import { type InboxItem, type MethodResults, RpcError, RpcErrorCodes } from "@pibot/protocol";
import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { useLinkState, useRuntime, useSharedText, useText } from "../../runtime/context.tsx";
import { useAction } from "../../runtime/use-action.ts";
import { type } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import { Button, ErrorLine, ListCard } from "../../ui/controls.tsx";
import { useToast } from "../../ui/toast.tsx";
import { useRemoteValue } from "../chat/controls/use-remote-value.ts";

type DreamInboxItem = Extract<InboxItem, { kind: "memory_dream" }>;
type DreamChanges = MethodResults["memory.dream.changes"];

export function useDreamSummary() {
  const runtime = useRuntime();
  const mobile = useLinkState();
  const online = mobile.status === "online";
  const remote = useRemoteValue<InboxItem[]>(
    online ? "approvals-dream-summary" : undefined,
    (signal) =>
      runtime
        .call("inbox.list", { kind: "memory_dream", limit: 1 }, signal)
        .catch((error: unknown) => {
          // Older desktops do not know the memory_dream inbox kind yet; treat as no card.
          if (
            error instanceof RpcError &&
            (error.code === RpcErrorCodes.invalidParams ||
              error.code === RpcErrorCodes.methodNotFound)
          )
            return [] as InboxItem[];
          throw error;
        }),
    ["inbox.changed", "memory.changed"],
  );
  const item: DreamInboxItem | undefined = remote.value?.find(
    (entry): entry is DreamInboxItem => entry.kind === "memory_dream",
  );
  return { item, online, reload: () => void remote.load() };
}

/**
 * Dream summary card in the phone's approvals/inbox list. Reuses the desktop summary and undo
 * rules, expanding changes inline so no new navigation screen is introduced.
 */
export function DreamSummaryCard({ view }: { view: ReturnType<typeof useDreamSummary> }) {
  const colors = useColors();
  const shared = useSharedText();
  const t = useText();
  const runtime = useRuntime();
  const mobile = useLinkState();
  const toast = useToast();
  const action = useAction(mobile.selectedId, mobile.peer);
  const [details, setDetails] = useState<{ id: string; rows: DreamChanges }>();
  const [actionError, setActionError] = useState<string>();
  const [hiddenId, setHiddenId] = useState<string>();
  const item = view.item && view.item.summary.id !== hiddenId ? view.item : undefined;
  const expanded = !!item && details?.id === item.summary.id;
  const changes = expanded ? details.rows : undefined;

  const toggleView = useCallback(() => {
    if (!item) return;
    if (expanded) {
      setDetails(undefined);
      return;
    }
    setActionError(undefined);
    void action.run(async (signal) => {
      const rows = await runtime.call("memory.dream.changes", { id: item.summary.id }, signal);
      setDetails({ id: item.summary.id, rows });
    });
  }, [action, expanded, item, runtime]);

  const undo = useCallback(() => {
    if (!item) return;
    setActionError(undefined);
    void action.run(async (signal) => {
      try {
        await runtime.call("memory.dream.undo", { id: item.summary.id }, signal);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : undefined;
        if (message === "memory_dream_busy" || message === "memory_dream_disk_full") {
          setActionError(
            shared(
              message === "memory_dream_busy"
                ? "memorySettings.dream.busy"
                : "memorySettings.dream.diskFull",
            ),
          );
          return;
        }
        throw error;
      }
      setHiddenId(item.summary.id);
      toast(shared("memorySettings.dream.inboxUndone"));
      view.reload();
    });
  }, [action, item, runtime, shared, toast, view]);

  const dismiss = useCallback(() => {
    if (!item) return;
    setActionError(undefined);
    void action.run(async (signal) => {
      await runtime.call("inbox.dismissMemoryDream", { id: item.summary.id }, signal);
      setHiddenId(item.summary.id);
      view.reload();
    });
  }, [action, item, runtime, view]);

  if (!item) return null;
  const { summary } = item;
  const title = shared(memoryDreamTitleKey(summary.startedAt));
  const line = memoryDreamInboxLine(summary);
  const disabled = !view.online || action.busy;

  return (
    <ListCard>
      <View style={{ padding: 14, gap: 8 }}>
        <Text style={[type.small, { color: colors.accent }]}>{shared("workspace.memory")}</Text>
        <Text style={[type.rowTitle, { color: colors.text }]}>{title}</Text>
        <Text style={[type.preview, { color: colors.text2 }]}>{shared(line.key, line.vars)}</Text>
        {expanded && (
          <View
            style={{
              backgroundColor: colors.tert,
              borderRadius: 12,
              padding: 10,
              gap: 6,
            }}
          >
            {changes && changes.length > 0 ? (
              changes.map((entry) => (
                <Text key={entry.proposalId} style={[type.caption, { color: colors.text }]}>
                  {entry.botName} · {entry.text}
                </Text>
              ))
            ) : (
              <Text style={[type.caption, { color: colors.text2 }]}>
                {shared("memorySettings.dream.inboxEmptyChanges")}
              </Text>
            )}
            {summary.proposed > 0 && (
              <Text style={[type.caption, { color: colors.text2 }]}>
                {shared("memorySettings.dream.waiting")}
              </Text>
            )}
          </View>
        )}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
          <Button
            variant="prim"
            title={shared("memorySettings.dream.inboxView")}
            disabled={disabled}
            onPress={toggleView}
          />
          {summary.undoable && (
            <Button
              variant="default"
              title={shared("memorySettings.dream.undo")}
              disabled={disabled}
              onPress={undo}
            />
          )}
          <Button
            variant="ghost"
            title={shared("memorySettings.dream.inboxDismiss")}
            disabled={disabled}
            onPress={dismiss}
          />
        </View>
        <ErrorLine text={actionError ?? (action.error && t(action.error))} />
      </View>
    </ListCard>
  );
}
