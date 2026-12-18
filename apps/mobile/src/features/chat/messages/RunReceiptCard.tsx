import {
  groupExecutionText,
  type ReceiptTone,
  receiptAttention,
  receiptMustShow,
  receiptSections,
  receiptSummaryChips,
  runOriginLine,
} from "@pibot/client-core";
import { GroupExecutionReceiptSchema, type Message, type RunReceipt } from "@pibot/protocol";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useMobileSelector, useSharedText, useText } from "../../../runtime/context.tsx";
import { monoFont, useColors } from "../../../theme/use-theme.ts";
import { Button, ListCard } from "../../../ui/controls.tsx";
import { Icon } from "../../../ui/icons.tsx";
import { useRecords } from "../../records/records-context.tsx";

import { RelaxationDetails } from "./RelaxationDetails.tsx";
import { useRunReceipt } from "./run-receipt-data.ts";

const SHOWN_UNVERIFIED = 3;

/** Replies that touched no files, web, commands, approvals or memory stay quiet in the thread. */
function isQuietReceipt(receipt: RunReceipt) {
  const { inputs, outputs, approvals, actions, memories } = receipt;
  return (
    receipt.outcome === "done" &&
    !receipt.delivery &&
    !receipt.groupExecution &&
    !receipt.trigger &&
    !receipt.runnerDevice &&
    !receipt.projectNotesChanged &&
    !receipt.codeAnalysis &&
    !receiptAttention(receipt) &&
    !(
      inputs.files.total ||
      inputs.web.total ||
      inputs.searches.total ||
      inputs.connectors.total ||
      inputs.phone.total ||
      inputs.messages ||
      inputs.browser ||
      outputs.filesTotal ||
      outputs.attachments ||
      outputs.images ||
      approvals.asked ||
      approvals.automatic ||
      actions.commands ||
      actions.sentDrafts ||
      actions.delegated ||
      actions.blocked ||
      actions.outsideSandbox ||
      actions.outsideSandboxCommands ||
      actions.sandboxScanBlocked ||
      receipt.childTasks.total ||
      memories?.total
    )
  );
}

/** Plan completion messages have no model run and therefore no runs.receipt lookup. */
export function GroupExecutionMessageFact({ message }: { message: Message }) {
  const t = useSharedText();
  const colors = useColors();
  const parsed = GroupExecutionReceiptSchema.safeParse(
    !message.runId &&
      message.role === "assistant" &&
      message.status === "done" &&
      message.usage &&
      typeof message.usage === "object" &&
      !Array.isArray(message.usage)
      ? message.usage.groupExecution
      : undefined,
  );
  return parsed.success ? (
    <View>
      <Text style={{ fontSize: 12.5, color: colors.text2 }}>
        {groupExecutionText(parsed.data, t)}
      </Text>
      {parsed.data.kind === "plan" && !!parsed.data.relaxations?.length && (
        <RelaxationDetails items={parsed.data.relaxations} />
      )}
    </View>
  ) : null;
}
/** A reply whose run has ended: the only replies that carry a receipt. */
export function settledRun(message: Message): message is Message & { runId: string } {
  return message.role === "assistant" && message.status !== "streaming" && !!message.runId;
}
function useToneColor() {
  const colors = useColors();
  return (tone: ReceiptTone | undefined) =>
    tone === "danger"
      ? colors.danger
      : tone === "warn"
        ? colors.warn
        : tone === "ok"
          ? colors.ok
          : colors.text2;
}

export function RunRecordsLink({ runId }: { runId: string | null }) {
  const router = useRouter();
  const t = useText();
  const { rows } = useRecords();
  const record = rows.find((row) => row.type === "chat" && row.run.id === runId);
  return (
    <Button
      variant="ghost"
      title={t(record ? "viewRunRecord" : "viewRecords")}
      onPress={() =>
        router.push(record ? { pathname: "/record", params: { id: record.id } } : "/records")
      }
    />
  );
}

/**
 * Work receipt under a reply or in task detail: a calm single line when collapsed (tinted only when
 * something needs attention or involved approvals), expanding into full sections on tap.
 */
export function RunReceiptCard({
  runId,
  messageId,
  embedded = false,
}: {
  runId: string;
  messageId?: string;
  embedded?: boolean;
}) {
  const colors = useColors(),
    tone = useToneColor(),
    t = useSharedText();
  const [open, setOpen] = useState(false);
  const data = useRunReceipt(runId);
  const hidden = useMobileSelector(
    (state) =>
      state.desktop?.computerId === state.selectedId && state.desktop?.showRunReceipts === false,
  );
  if (!data || data.outcome === "running" || (messageId && data.messageId !== messageId))
    return null;
  if (!embedded && messageId && isQuietReceipt(data)) return null;
  // A task's own page passes no message and keeps its receipt.
  if (messageId && hidden && !receiptMustShow(data)) return null;

  const chips = receiptSummaryChips(data, t).filter((chip) => !(embedded && chip.id === "files"));
  const readParts = [
    data.inputs.files.total ? t("receipt.lineFiles", { count: data.inputs.files.total }) : "",
    data.inputs.web.total ? t("receipt.linePages", { count: data.inputs.web.total }) : "",
  ].filter(Boolean);
  const readSegment = readParts.length
    ? t("receipt.lineRead", { items: readParts.join(t("tool.group.separator")) })
    : undefined;
  const lineParts = [...(readSegment ? [readSegment] : []), ...chips.map((chip) => chip.text)];
  const summaryText = lineParts.length ? lineParts.join(" · ") : t("receipt.title");
  const origin = runOriginLine(data, t);
  const hasDanger =
    data.outcome === "failed" ||
    data.delivery?.status === "failed" ||
    chips.some((chip) => chip.tone === "danger");
  const hasWarn =
    !hasDanger &&
    (data.approvals.asked > 0 ||
      receiptAttention(data) > 0 ||
      chips.some((chip) => chip.tone === "warn"));
  const lineColor = hasDanger ? colors.danger : hasWarn ? colors.warn : colors.text2;
  const leadIcon = hasDanger
    ? "warning"
    : data.approvals.asked > 0
      ? "hand"
      : hasWarn
        ? "warning"
        : "check";

  const summaryRow = (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={`${t("receipt.title")}: ${summaryText}`}
      onPress={() => setOpen((value) => !value)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: 28,
        paddingVertical: 2,
      }}
    >
      <Icon name={leadIcon} color={lineColor} size={14} />
      <Text
        numberOfLines={open ? undefined : 1}
        ellipsizeMode="tail"
        style={{ flex: 1, fontSize: 13, lineHeight: 18, color: lineColor }}
      >
        {summaryText}
      </Text>
      <Icon name={open ? "chevron" : "chevronRight"} color={lineColor} size={13} />
    </Pressable>
  );

  const details = (
    <View style={{ gap: 6, paddingTop: 6 }}>
      {origin && <Text style={{ fontSize: 12.5, color: colors.text2 }}>{origin}</Text>}
      {data.groupExecution?.kind === "plan" && !!data.groupExecution.relaxations?.length && (
        <RelaxationDetails items={data.groupExecution.relaxations} />
      )}
      {receiptSections(data, t, { files: !embedded }).map((section) => (
        <View key={section.id} style={{ gap: 3, paddingTop: 4 }}>
          <Text style={{ fontSize: 12, fontWeight: "600", color: colors.text2 }}>
            {section.title}
          </Text>
          {section.rows.length ? (
            section.rows.map((row) => (
              <View key={row.key} style={{ flexDirection: "row", gap: 10 }}>
                {!!row.label && (
                  <Text style={{ width: 112, fontSize: 13, color: tone(row.tone) }}>
                    {row.label}
                  </Text>
                )}
                <Text
                  selectable
                  style={{
                    flex: 1,
                    fontSize: 13,
                    color:
                      row.tone === "warn" || row.tone === "danger" ? tone(row.tone) : colors.text,
                    ...(row.code ? { fontFamily: monoFont, fontSize: 12 } : {}),
                  }}
                >
                  {row.value}
                </Text>
              </View>
            ))
          ) : (
            <Text style={{ fontSize: 13, color: colors.text2 }}>{section.empty}</Text>
          )}
        </View>
      ))}
      {data.outcome === "failed" && <RunRecordsLink runId={runId} />}
      <Text style={{ fontSize: 12, color: colors.text2, paddingTop: 4 }}>
        {t("receipt.footnote")}
      </Text>
    </View>
  );

  const unverifiedPreview = !open && data.unverified.items.length > 0 && (
    <View style={{ gap: 4, paddingLeft: 20 }}>
      {data.unverified.items.slice(0, SHOWN_UNVERIFIED).map((item) => (
        <View key={item.label} style={{ flexDirection: "row", gap: 6, alignItems: "flex-start" }}>
          <Icon name="warning" color={colors.warn} size={13} />
          <Text style={{ flex: 1, fontSize: 12.5, color: colors.text }}>{item.label}</Text>
        </View>
      ))}
      {data.unverified.total > SHOWN_UNVERIFIED && (
        <Text style={{ fontSize: 12, color: colors.text2 }}>
          {t("receipt.unverified.more", { count: data.unverified.total - SHOWN_UNVERIFIED })}
        </Text>
      )}
    </View>
  );

  if (embedded) {
    return (
      <View
        style={{
          borderTopWidth: 1,
          borderTopColor: colors.b1,
          paddingTop: 8,
          paddingHorizontal: 14,
          paddingBottom: 10,
          gap: 4,
        }}
      >
        {summaryRow}
        {unverifiedPreview}
        {open && details}
      </View>
    );
  }

  if (!open) {
    return (
      <View style={{ paddingLeft: 38, gap: 4 }}>
        {summaryRow}
        {unverifiedPreview}
      </View>
    );
  }

  return (
    <ListCard flush raised>
      <View style={{ paddingTop: 8, paddingHorizontal: 14, paddingBottom: 10, gap: 4 }}>
        {summaryRow}
        {details}
      </View>
    </ListCard>
  );
}
