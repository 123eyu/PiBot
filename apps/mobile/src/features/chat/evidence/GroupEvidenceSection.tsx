import type { GroupPlanProgress } from "@pibot/protocol";
import { useEffect, useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { useLinkState, useRuntime, useSharedText, useText } from "../../../runtime/context.tsx";
import { type } from "../../../theme/scale.ts";
import { useColors } from "../../../theme/use-theme.ts";
import { Button, ListCard, Separator } from "../../../ui/controls.tsx";
import { Icon } from "../../../ui/icons.tsx";
import { SheetLabel, SheetText } from "../../../ui/sheet.tsx";
import { useTimeText } from "../../../ui/time.ts";
import { readGroupEvidence, readGroupEvidenceThumbnail } from "../controls/group-evidence.ts";
import { useRemoteValue } from "../controls/use-remote-value.ts";
import type { OpenGroupScreenshot, ScreenshotScope } from "./GroupScreenshotViewer.tsx";

function StatusTag({ status }: { status: "pass" | "fail" | "unverified" }) {
  const colors = useColors();
  const shared = useSharedText();
  const [fg, bg] =
    status === "pass"
      ? [colors.ok, colors.okBg]
      : status === "fail"
        ? [colors.danger, colors.dangerBg]
        : [colors.warn, colors.warnBg];
  return (
    <View
      style={{ borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: bg }}
    >
      <Text style={[type.small, { color: fg, fontWeight: "500" }]}>
        {shared(`group.collaboration.${status}`)}
      </Text>
    </View>
  );
}

type Acceptance = NonNullable<GroupPlanProgress["collaboration"]>["acceptance"][number];
type Attempt = Acceptance["attempts"][number];
type Criterion = Attempt["criteria"][number];
type SectionScope = Omit<ScreenshotScope, "id">;

/** The desktop and phone use the same recorded acceptance facts, even if screenshots cannot load. */
export function GroupEvidenceSection({
  attempts,
  collaborationAvailable,
  waitingCriteria,
  retryPlan,
  planBusy,
  ...props
}: SectionScope & {
  attempts: readonly Attempt[];
  collaborationAvailable: boolean;
  waitingCriteria: readonly Pick<Criterion, "id" | "label">[];
  retryPlan: () => void;
  planBusy: boolean;
  stepTitle: string;
  member: (botId?: string) => string;
  onOpen: (shot: OpenGroupScreenshot) => void;
}) {
  const t = useText();
  const shared = useSharedText();
  const runtime = useRuntime();
  const supported = runtime.supportsGroupEvidence();
  if (!collaborationAvailable) {
    // Older desktops may not understand collaboration facts. A current desktop that advertised
    // evidence must not turn a failed progress read into an apparently evidence-free step.
    if (!supported) return null;
    return (
      <>
        <SheetLabel text={t("gpEvidenceTitle")} />
        <SheetText text={t(planBusy ? "gpEvidenceLoading" : "gpEvidenceFailed")} />
        {!planBusy && <Button variant="ghost" title={t("gpRetry")} onPress={retryPlan} />}
      </>
    );
  }
  if (!attempts.length && !waitingCriteria.length) return null;
  return (
    <>
      <SheetLabel text={t("gpEvidenceTitle")} />
      {attempts.map((attempt, index) => (
        <View key={attempt.runId} style={{ gap: 8 }}>
          {attempts.length > 1 && (
            <SheetText
              text={shared(index ? "group.collaboration.latest" : "group.collaboration.previous")}
            />
          )}
          <AttemptEvidence
            {...props}
            member={props.member(attempt.scope?.botId)}
            attemptRunId={attempt.runId}
            previous={index < attempts.length - 1}
            facts={attempt.criteria}
          />
        </View>
      ))}
      {!attempts.length && (
        <AttemptEvidence
          {...props}
          member={props.member()}
          facts={waitingCriteria.map((criterion) => ({
            ...criterion,
            status: "unverified",
            evidenceIds: [],
          }))}
        />
      )}
    </>
  );
}

/** Read picture metadata for this attempt only; the standard/result itself is already loaded. */
function AttemptEvidence({
  groupId,
  workflowRunId,
  stepId,
  attemptRunId,
  previous,
  facts,
  stepTitle,
  member,
  onOpen,
}: SectionScope & {
  attemptRunId?: string;
  previous?: boolean;
  facts: readonly Criterion[];
  stepTitle: string;
  member: string;
  onOpen: (shot: OpenGroupScreenshot) => void;
}) {
  const runtime = useRuntime();
  const link = useLinkState();
  const colors = useColors();
  const t = useText();
  const shared = useSharedText();
  const timeText = useTimeText();
  const supported = runtime.supportsGroupEvidence();
  const linked = facts.some((criterion) => criterion.evidenceIds.length > 0);
  const read = supported && !!attemptRunId && linked;
  const evidence = useRemoteValue(
    read
      ? `groupEvidence:${groupId}:${workflowRunId}:${stepId}:${attemptRunId}:${previous ? "previous" : "latest"}`
      : undefined,
    (signal) =>
      readGroupEvidence(
        runtime,
        { groupId, workflowRunId, stepId, ...(previous ? { attemptRunId } : {}) },
        signal,
      ),
    ["group.task", "groups.plan.changed"],
  );
  const criteria = facts.map((criterion) => ({
    ...criterion,
    // Older gateways read the latest attempt by default. Never show a picture from another
    // attempt even if the plan advanced between progress and metadata reads.
    screenshots: read
      ? (evidence.value
          ?.find((item) => item.id === criterion.id)
          ?.screenshots.filter(({ id }) => criterion.evidenceIds.includes(id)) ?? [])
      : [],
  }));
  const thumbnailIds = JSON.stringify([
    ...new Set(
      criteria.flatMap((item) =>
        item.screenshots.filter((shot) => shot.available).map(({ id }) => id),
      ),
    ),
  ]);
  const [thumbnails, setThumbnails] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    setThumbnails(new Map());
    if (!supported || link.status !== "online" || !link.selectedId) return;
    const computerId = link.selectedId;
    const pending = new AbortController();
    const ids: string[] = JSON.parse(thumbnailIds);
    const load = async () => {
      // The rows stay usable while thumbnails load, one bounded transfer at a time.
      for (const id of ids) {
        if (pending.signal.aborted || runtime.getSnapshot().selectedId !== computerId) return;
        try {
          const file = await readGroupEvidenceThumbnail(
            runtime,
            { groupId, workflowRunId, stepId, id },
            pending.signal,
          );
          if (file && !pending.signal.aborted && runtime.getSnapshot().selectedId === computerId)
            setThumbnails((images) =>
              new Map(images).set(id, `data:${file.mimeType};base64,${file.data}`),
            );
        } catch {
          // An unavailable thumbnail leaves the screenshot icon; opening the row can retry.
        }
      }
    };
    void load();
    return () => pending.abort();
  }, [
    groupId,
    link.selectedId,
    link.status,
    runtime,
    stepId,
    supported,
    thumbnailIds,
    workflowRunId,
  ]);

  return (
    <>
      {read && (evidence.action.busy || evidence.action.error) && (
        <>
          <SheetText text={t(evidence.action.error ? "gpEvidenceFailed" : "gpEvidenceLoading")} />
          {evidence.action.error && (
            <Button variant="ghost" title={t("gpRetry")} onPress={() => void evidence.load()} />
          )}
        </>
      )}
      {((!supported && linked) || evidence.value === null) && (
        <SheetText text={t("gpEvidenceDesktopPictures")} />
      )}
      <ListCard flush>
        {criteria.map((item, index) => (
          <View key={item.id}>
            {index > 0 && <Separator />}
            <View style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                <StatusTag status={item.status} />
                <Text style={{ flex: 1, fontSize: 14.5, lineHeight: 21, color: colors.text }}>
                  {item.label ??
                    shared(
                      item.programCheck
                        ? "group.collaboration.programCheck"
                        : "group.collaboration.reviewVerdict",
                    )}
                  {item.programCheck?.relativeFile ? ` · ${item.programCheck.relativeFile}` : ""}
                </Text>
              </View>
              {item.screenshots.map(({ id, createdAt }) => {
                const time = Number.isFinite(Date.parse(createdAt))
                  ? timeText.clock(createdAt)
                  : "";
                const thumb = thumbnails.get(id);
                return (
                  <Pressable
                    key={id}
                    accessibilityRole="button"
                    onPress={() =>
                      onOpen({
                        scope: { groupId, workflowRunId, stepId, id },
                        title: [stepTitle, member, time].filter(Boolean).join(" · "),
                      })
                    }
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      padding: 8,
                      borderRadius: 12,
                      backgroundColor: pressed ? colors.hover : colors.tert,
                    })}
                  >
                    {thumb && (
                      <Image
                        source={{ uri: thumb }}
                        resizeMode="cover"
                        style={{
                          width: 40,
                          height: 56,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: colors.b2,
                        }}
                      />
                    )}
                    <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Icon name="image" color={colors.text2} size={16} />
                      <Text style={[type.rowValue, { flex: 1, color: colors.text }]}>
                        {time ? t("gpEvidenceScreenshotTime", { time }) : t("gpEvidenceScreenshot")}
                      </Text>
                    </View>
                    <Icon name="chevronRight" color={colors.text2} size={16} />
                  </Pressable>
                );
              })}
            </View>
          </View>
        ))}
      </ListCard>
    </>
  );
}
