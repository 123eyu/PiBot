import type { ChatPeer } from "@pibot/client-core";
import { UnisolatedBadge } from "@pibot/external-agents/ui";
import type { Workplaces } from "@pibot/protocol";
import {
  BotAvatar,
  useAction,
  useNavigation,
  useT,
  useWorkspace,
  waitRpc,
} from "@pibot/renderer-kit";
import { Button, Icon, IconTile } from "@pibot/ui";
import { useCallback, useEffect, useId, useState } from "react";
import { newChatDialog } from "../../workspace/new-chat/new-chat-dialog.ts";
import type { GroupSnapshot } from "../data.ts";
import styles from "../group.module.css";
import { MemberOverview } from "./MemberOverview.tsx";

export function GroupMembers({
  peer,
  data,
  refresh,
  places,
}: {
  peer: ChatPeer;
  data: GroupSnapshot;
  refresh(): Promise<void>;
  places?: Map<string, Workplaces>;
}) {
  const t = useT();
  const catalog = useWorkspace();
  const action = useAction();
  const { showDialog } = useNavigation();
  const [adding, setAdding] = useState(false);
  const candidatesId = useId();
  const [removing, setRemoving] = useState<string>();
  const [viewing, setViewing] = useState<string>();
  const [notice, setNotice] = useState(false);
  const unavailable = useCallback(() => {
    setViewing(undefined);
    setNotice(true);
  }, []);
  const group = data.group;
  const member = data.bots.find((bot) => bot.id === viewing);
  useEffect(() => {
    if (
      viewing &&
      (!group?.members.some((m) => m.botId === viewing) ||
        member?.archivedAt ||
        (!member && data.membersReady && !data.error))
    )
      unavailable();
  }, [viewing, group, member, data.membersReady, data.error, unavailable]);
  if (!group) return null;
  const candidates = catalog.bots.filter(
    (bot) => !bot.archivedAt && !group.members.some((m) => m.botId === bot.id),
  );
  const mutate = async (botId: string, remove: boolean) => {
    if (!data.identityReady || !data.membersReady || data.error) return;
    const result = await action.run(
      (signal) =>
        waitRpc(
          () =>
            peer.call(remove ? "groups.removeMember" : "groups.addMember", {
              groupId: group.id,
              botId,
            }),
          AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        ),
      () => "group.saveFailed",
    );
    if (result?.id === group.id) {
      setRemoving(undefined);
      setAdding(false);
      await refresh();
    }
  };
  if (viewing && member && group.members.some((m) => m.botId === viewing) && !member.archivedAt)
    return (
      <MemberOverview
        key={viewing}
        peer={peer}
        group={group}
        bot={member}
        places={places}
        back={() => setViewing(undefined)}
        unavailable={unavailable}
      />
    );
  return (
    <div className={styles.stack}>
      <p className={styles.note}>{t("group.membersNote")}</p>
      {!!group.folders?.length && <p className={styles.note}>{t("group.workspaceHelp")}</p>}
      {notice && (
        <p role="status" className={styles.note}>
          {t("group.memberUnavailable")}
        </p>
      )}
      <div className={styles.memberList}>
        {group.members.map(({ botId }) => {
          const bot = data.bots.find((b) => b.id === botId);
          const name = bot?.name ?? t("group.member");
          const workspace = group.memberWorkspaces?.find((w) => w.botId === botId);
          const removeReason =
            botId === group.coordinatorBotId
              ? "group.removeCoordinator"
              : group.workplace.kind === "folder" && group.workplace.botId === botId
                ? "group.removeFolderOwner"
                : group.members.length <= 2
                  ? "group.removeMinimum"
                  : data.runs.some(
                        (run) =>
                          run.botId === botId &&
                          (run.status === "running" || run.status === "queued"),
                      )
                    ? "group.removeRunning"
                    : undefined;
          return (
            <div
              key={botId}
              className={styles.member}
              data-coordinator={botId === group.coordinatorBotId || undefined}
            >
              <button
                type="button"
                className={styles.memberOpen}
                aria-label={t("group.openMember", { name })}
                disabled={!bot || !!bot.archivedAt}
                onClick={() => {
                  setViewing(botId);
                  setNotice(false);
                  setRemoving(undefined);
                }}
              >
                <BotAvatar bot={bot} unknown label={name} size={44} />
                <span className={styles.memberName}>
                  <strong>{name}</strong>
                  <small>
                    {workspace
                      ? t(`group.workspace.${workspace.state}`)
                      : t(
                          botId === group.coordinatorBotId
                            ? "group.coordinator"
                            : "group.memberRole",
                        )}
                  </small>
                </span>
                <UnisolatedBadge botId={botId} />
                <Icon name="chevronRight" size={14} />
              </button>
              <span
                className={styles.memberRemoveSlot}
                title={removeReason ? t(removeReason) : undefined}
              >
                <Button
                  variant="ghost"
                  className={styles.memberRemove}
                  aria-label={t("group.removeMember", { name })}
                  disabled={!!removeReason || action.busy || data.error || !data.membersReady}
                  onClick={() => setRemoving(botId)}
                >
                  <Icon name="close" size={14} />
                </Button>
              </span>
            </div>
          );
        })}
        <div className={styles.member}>
          <button
            type="button"
            className={`${styles.memberOpen} ${styles.memberAddTile}`}
            aria-expanded={candidates.length ? adding : undefined}
            aria-controls={adding && candidates.length ? candidatesId : undefined}
            disabled={action.busy || data.error || !data.membersReady}
            onClick={() => {
              setRemoving(undefined);
              if (candidates.length) setAdding(!adding);
              else if (catalog.hasMoreBots) void catalog.moreBots();
              // With every Bot already here, the only way to grow the group is a new Bot.
              else showDialog(() => newChatDialog("bot"));
            }}
          >
            <span className={styles.memberAddMark} aria-hidden="true">
              <Icon name="plus" size={20} />
            </span>
            <span className={styles.memberName}>
              <strong>{t("group.addMemberTile")}</strong>
              {!candidates.length && !catalog.hasMoreBots && (
                <small>{t("group.createBotFirst")}</small>
              )}
            </span>
          </button>
        </div>
      </div>
      {adding && !!candidates.length && (
        <fieldset
          id={candidatesId}
          className={styles.memberCandidates}
          aria-label={t("group.chooseMember")}
        >
          {candidates.map((bot) => (
            <button
              key={bot.id}
              type="button"
              className={styles.memberOpen}
              disabled={action.busy || data.error}
              onClick={() => void mutate(bot.id, false)}
            >
              <BotAvatar bot={bot} label={bot.name} size={28} />
              <span className={styles.memberName}>
                <strong>{bot.name}</strong>
              </span>
            </button>
          ))}
        </fieldset>
      )}
      {removing && (
        <fieldset className={styles.confirm} aria-label={t("group.confirm")}>
          <IconTile icon="trash" tone="red" />
          <p>
            {t("group.removeConfirm", {
              name: data.bots.find((b) => b.id === removing)?.name ?? removing,
            })}
          </p>
          <Button
            variant="primary"
            loading={action.busy}
            onClick={() => void mutate(removing, true)}
          >
            {t("group.confirm")}
          </Button>
          <Button variant="ghost" disabled={action.busy} onClick={() => setRemoving(undefined)}>
            {t("common.cancel")}
          </Button>
        </fieldset>
      )}
      {catalog.hasMoreBots && (
        <Button variant="ghost" disabled={action.busy} onClick={() => void catalog.moreBots()}>
          {t("group.moreMembers")}
        </Button>
      )}
      {action.error && (
        <p role="alert" className={styles.error}>
          {t(action.error)}
        </p>
      )}
    </div>
  );
}
