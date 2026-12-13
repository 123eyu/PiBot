import type { ChatPeer } from "@pibot/client-core";
import { type Group, MAX_GROUP_AUTO_ROUNDS, type MethodParams } from "@pibot/protocol";
import {
  AppSelect,
  botPanelStyles as panelStyles,
  useAction,
  useNavigation,
  useT,
  useWorkspace,
  waitRpc,
} from "@pibot/renderer-kit";
import { BuiltinUpdate } from "@pibot/teams/ui";
import { Icon, IconTile, Switch } from "@pibot/ui";
import { type ReactNode, useState } from "react";
import { InlineBotField } from "../workspace/new-chat/InlineBotField.tsx";
import { DeleteConversationDialog } from "../workspace/topics/DeleteConversationDialog.tsx";
import type { GroupSnapshot } from "./data.ts";
import { GROUP_LIMITS_SECTION_ID, GroupLimits } from "./GroupLimits.tsx";
import styles from "./group.module.css";

type Patch = Omit<MethodParams["groups.update"], "groupId">;
const roundLimits = Array.from({ length: MAX_GROUP_AUTO_ROUNDS }, (_, index) => index + 1);

/**
 * Group panel「群设置」: every field saves on its own (selects on change, text when the
 * field is left), so there is no save button. Pausing lives only at the top of the chat and the
 * folders only in the「文件」tab / chat header.
 */
export function GroupSettings({
  peer,
  data,
  refresh,
  children,
}: {
  peer: ChatPeer;
  data: GroupSnapshot & { group: Group };
  refresh(): Promise<void>;
  children?: ReactNode;
}) {
  const t = useT();
  const { navigate } = useNavigation();
  const workspace = useWorkspace();
  const [removing, setRemoving] = useState(false);
  const group = data.group;
  const action = useAction();
  const members = new Map(data.bots.map((bot) => [bot.id, bot]));
  const coordinators = group.members.filter(({ botId }) => {
    const bot = members.get(botId);
    return !!bot && bot.category !== "image" && bot.kind !== "agent";
  });
  const hasExternalAgent = group.members.some(({ botId }) => members.get(botId)?.kind === "agent");
  const locked = !data.identityReady || !data.membersReady || data.error;
  const save = async (patch: Patch) => {
    if (locked || action.busy) return false;
    const result = await action.run(
      (signal) =>
        waitRpc(
          () => peer.call("groups.update", { groupId: group.id, ...patch }),
          AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        ),
      () => "group.saveFailed",
    );
    if (result?.id !== group.id) return false;
    await refresh();
    return true;
  };
  return (
    <div className={styles.stack}>
      {/* Shown only for a group made from a template that has a newer version. */}
      <BuiltinUpdate target={{ groupId: group.id }} disabled={!!locked} />
      <section className={panelStyles.section}>
        <h2>{t("panel.groupRules")}</h2>
        <div className={panelStyles.card}>
          <div className={panelStyles.cardRow}>
            <IconTile icon="star" tone="amber" size="lg" />
            <span className={panelStyles.rowText}>
              <strong>{t("group.coordinator")}</strong>
              <small>{t("panel.coordinatorNote")}</small>
            </span>
            <AppSelect
              variant="pill"
              hideLabel
              label={t("group.coordinator")}
              value={group.coordinatorBotId}
              disabled={locked || action.busy}
              change={(coordinatorBotId) => {
                if (
                  coordinatorBotId !== group.coordinatorBotId &&
                  coordinators.some(({ botId }) => botId === coordinatorBotId)
                )
                  void save({ coordinatorBotId });
              }}
              options={coordinators.map(({ botId }) => ({
                value: botId,
                label: members.get(botId)?.name ?? botId,
              }))}
            />
          </div>
          {hasExternalAgent && (
            <div className={panelStyles.cardRow}>
              <IconTile icon="message" tone="violet" size="lg" />
              <span className={panelStyles.rowText}>
                <strong>{t("group.agentStepContext")}</strong>
                <small>{t("group.agentStepContextNote")}</small>
              </span>
              <Switch
                label={t("group.agentStepContext")}
                checked={group.externalAgentStepContext !== false}
                disabled={locked || action.busy}
                onCheckedChange={(checked) => void save({ externalAgentStepContext: checked })}
              />
            </div>
          )}
          <div className={panelStyles.cardRow}>
            <IconTile icon="refresh" tone="blue" size="lg" />
            <span className={panelStyles.rowText}>
              <strong>{t("group.roundLimit")}</strong>
              <small>{t("panel.roundLimitNote")}</small>
            </span>
            <AppSelect
              variant="pill"
              hideLabel
              label={t("group.roundLimit")}
              value={String(group.autoRoundLimit)}
              disabled={locked || action.busy}
              change={(value) => {
                const autoRoundLimit = Number(value);
                if (autoRoundLimit !== group.autoRoundLimit) void save({ autoRoundLimit });
              }}
              options={roundLimits.map((count) => ({
                value: String(count),
                label: t("panel.rounds", { count }),
              }))}
            />
          </div>
        </div>
      </section>
      <details className={panelStyles.profileFold}>
        <summary>
          <strong>{t("group.announcement")}</strong>
          <small className={panelStyles.personaPreview}>
            {group.announcement || t("panel.groupAnnouncementEmpty")}
          </small>
        </summary>
        <InlineBotField
          multiline
          showSaved
          label={t("group.announcement")}
          maxLength={8000}
          value={group.announcement}
          disabled={locked || action.busy}
          save={(announcement) => save({ announcement })}
        />
      </details>
      <section className={panelStyles.profileStack} id={GROUP_LIMITS_SECTION_ID}>
        <h2 className={panelStyles.profileSectionTitle}>{t("panel.groupFilesAndLimits")}</h2>
        {children}
        <GroupLimits peer={peer} group={group} />
      </section>
      <div className={panelStyles.card}>
        {/* Gentle here; the confirmation dialog carries the red. */}
        <button
          type="button"
          className={`${panelStyles.cardRow} ${panelStyles.rowButton}`}
          disabled={locked || action.busy}
          onClick={() => setRemoving(true)}
        >
          <IconTile icon="archive" tone="orange" size="lg" />
          <span className={panelStyles.rowText}>
            <strong>{t("group.archive")}</strong>
            <small>{t("group.archiveRowNote")}</small>
          </span>
          <Icon name="chevronRight" size={16} />
        </button>
      </div>
      {removing && (
        <DeleteConversationDialog
          target={{ groupId: group.id }}
          close={() => setRemoving(false)}
          deleted={() => {
            navigate({ name: "chat" });
            void workspace.refresh();
          }}
        />
      )}
      {action.error && (
        <p role="alert" className={styles.error}>
          {t(action.error)}
        </p>
      )}
    </div>
  );
}
