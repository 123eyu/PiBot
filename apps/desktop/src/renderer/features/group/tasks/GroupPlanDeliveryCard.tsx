import type { ChatPeer } from "@pibot/client-core";
import type { GroupPlanCard, GroupPlanProgress } from "@pibot/protocol";
import { BotAvatar, useT } from "@pibot/renderer-kit";
import { Button, Chip, Icon, IconTile } from "@pibot/ui";
import { useChangesLink } from "@pibot/workspaces/ui";
import { useMemo } from "react";
import type { GroupSnapshot } from "../data.ts";
import styles from "./group-plan.module.css";
import { useOpenFile } from "./use-open-file.ts";

const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;
const PENDING_STEP_STATES = new Set(["running", "ready", "waiting", "blocked"]);

interface DeliveredFileItem {
  id: string;
  path: string;
  name: string;
  ownerName?: string;
}

export function isGroupPlanCompleted(progress: GroupPlanProgress): boolean {
  return (
    progress.status === "passed" &&
    progress.steps.length > 0 &&
    !progress.steps.some((step) => PENDING_STEP_STATES.has(step.status))
  );
}

/**
 * Unified delivery summary card shown when a group plan finishes cleanly.
 * Aggregates completed steps, contributing Bots, unique deliverable files, and review actions.
 */
export function GroupPlanDeliveryCard({
  peer,
  card,
  progress,
  bots,
  openTasks,
  taskPanel = false,
}: {
  peer: ChatPeer;
  card: GroupPlanCard;
  progress: GroupPlanProgress;
  bots?: ReadonlyMap<string, GroupSnapshot["bots"][number]>;
  openTasks?: () => void;
  taskPanel?: boolean;
}) {
  const t = useT();
  const changes = useChangesLink();
  const opener = useOpenFile(peer, card.groupId);

  const completed = isGroupPlanCompleted(progress);

  const { completedSteps, contributors, files, hasWorkspaceChanges } = useMemo(() => {
    const ownersByStep = new Map(card.owners.map((owner) => [owner.stepId, owner.botId]));
    const deliverablesByStep = new Map(card.plan.steps.map((step) => [step.id, step.deliverables]));
    const seenBots = new Set<string>();
    const contributorList: GroupSnapshot["bots"][number][] = [];
    const seenPaths = new Set<string>();
    const deliveredFiles: DeliveredFileItem[] = [];
    let passedCount = 0;
    let workspaceEdits = false;

    for (const step of progress.steps) {
      if (step.status !== "passed") continue;
      passedCount += 1;
      const botId = ownersByStep.get(step.stepId);
      const bot = botId ? bots?.get(botId) : undefined;
      if (bot && !seenBots.has(bot.id)) {
        seenBots.add(bot.id);
        contributorList.push(bot);
      }
      if (step.executionRunId && step.workspace && step.workspace !== "shared") {
        workspaceEdits = true;
      }
      const landed = !step.workspace || step.workspace === "merged" || step.workspace === "shared";
      if (!landed) continue;
      for (const file of deliverablesByStep.get(step.stepId) ?? []) {
        const normalized = file.path.replace(/\\/g, "/").replace(/^\.\//, "");
        if (seenPaths.has(normalized)) continue;
        seenPaths.add(normalized);
        deliveredFiles.push({
          id: file.id,
          path: file.path,
          name: file.path.split("/").at(-1) ?? file.path,
          ownerName: bot?.name,
        });
      }
    }

    return {
      completedSteps: passedCount,
      contributors: contributorList,
      files: deliveredFiles,
      hasWorkspaceChanges: workspaceEdits || deliveredFiles.length > 0,
    };
  }, [bots, card.owners, card.plan.steps, progress.steps]);

  if (!completed) return null;

  const canOpenChanges = !!changes && hasWorkspaceChanges;
  const canOpenTasks = !taskPanel && !!openTasks;
  const primaryAction = canOpenChanges
    ? () => changes.open({ scope: "uncommitted" })
    : canOpenTasks
      ? openTasks
      : changes
        ? () => changes.open({ scope: "uncommitted" })
        : undefined;

  return (
    <section
      className={styles.deliveryCard}
      aria-label={t("group.delivery.title")}
      data-group-plan-delivery
    >
      <div className={styles.deliveryHead}>
        <div className={styles.deliveryTitleRow}>
          <IconTile icon="check" tone="green" size="md" />
          <div className={styles.deliveryTitleMeta}>
            <strong>{t("group.delivery.title")}</strong>
            <span>{t("group.delivery.steps", { count: completedSteps })}</span>
          </div>
        </div>
        <Chip tone="ok">{t("group.delivery.completedBadge")}</Chip>
      </div>

      {contributors.length > 0 && (
        <div className={styles.deliveryContributors}>
          <div className={styles.deliveryAvatarStack} aria-hidden="true">
            {contributors.slice(0, 6).map((bot) => (
              <span key={bot.id} className={styles.deliveryAvatarItem}>
                <BotAvatar bot={bot} label={bot.name} size={22} />
              </span>
            ))}
          </div>
          <span className={styles.deliveryContributorText}>
            {t("group.delivery.contributors", { count: contributors.length })}
            {" · "}
            {contributors.map((bot) => bot.name).join(" · ")}
          </span>
        </div>
      )}

      {files.length > 0 ? (
        <div className={styles.deliveryFiles}>
          <p className={styles.deliveryFilesHeading}>
            {t("group.delivery.filesHeading", { count: files.length })}
          </p>
          <div className={styles.outputCards}>
            {files.map((file) => {
              const isImage = IMAGE.test(file.path);
              const tile = (
                <IconTile
                  icon={isImage ? "image" : "file"}
                  tone={isImage ? "teal" : "blue"}
                  size="sm"
                />
              );
              const meta = (
                <span className={styles.outputCardMeta}>
                  <strong>{file.name}</strong>
                  <small>{file.ownerName ? `${file.ownerName} · ${file.path}` : file.path}</small>
                </span>
              );
              const outputFolder = progress.outputFolder;
              if (!outputFolder?.exists) {
                return (
                  <div key={file.id} className={styles.outputCard} title={file.path}>
                    {tile}
                    {meta}
                  </div>
                );
              }
              const fullPath = [outputFolder.path, file.path].filter(Boolean).join("/");
              return (
                <button
                  key={file.id}
                  type="button"
                  className={styles.outputCard}
                  title={file.path}
                  aria-label={t("group.brief.open", { path: file.path })}
                  aria-busy={opener.busy === fullPath}
                  disabled={!!opener.busy}
                  onClick={() =>
                    void opener.open({
                      folderId: outputFolder.folderId,
                      path: fullPath,
                    })
                  }
                >
                  {tile}
                  {meta}
                  <Icon name="chevronRight" size={14} />
                </button>
              );
            })}
            {opener.failed && (
              <span className={styles.outputFolderError} role="alert">
                {t("group.openFailed")}
              </span>
            )}
          </div>
        </div>
      ) : (
        <p className={styles.deliveryEmpty}>{t("group.delivery.noFiles")}</p>
      )}

      {(primaryAction || (canOpenChanges && canOpenTasks)) && (
        <div className={styles.deliveryActions}>
          {primaryAction && (
            <Button variant="primary" onClick={primaryAction}>
              {t("group.delivery.reviewChanges")}
            </Button>
          )}
          {canOpenChanges && canOpenTasks && (
            <Button variant="secondary" onClick={openTasks}>
              {t("group.delivery.viewEvidence")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
