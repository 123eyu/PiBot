import type { ChatPeer } from "@pibot/client-core";
import type { GroupTopic, Workplaces } from "@pibot/protocol";
import {
  BotAvatar,
  groupColor,
  botPanelStyles as panelStyles,
  useAction,
  useNavigation,
  useT,
  useWorkspace,
  waitRpc,
} from "@pibot/renderer-kit";
import { GroupAvatar, Icon, OneLineText } from "@pibot/ui";
import { useState } from "react";
import { UsedFolders } from "../folders/UsedFolders.tsx";
import { MemorySummary } from "../workspace/memory/MemorySummary.tsx";
import { InlineBotField } from "../workspace/new-chat/InlineBotField.tsx";
import { PanelFrame } from "../workspace/profile/BotPanelFrame.tsx";
import { PanelMenu } from "../workspace/profile/PanelMenu.tsx";
import { DeleteConversationDialog } from "../workspace/topics/DeleteConversationDialog.tsx";
import type { GroupSnapshot } from "./data.ts";
import styles from "./group.module.css";
import { GroupPermissions } from "./members/GroupPermissions.tsx";
import { GroupMembers } from "./members/Members.tsx";
import { GroupResources } from "./resources/GroupResources.tsx";
import { GroupSettings } from "./Settings.tsx";
import { GroupTopics } from "./topics/GroupTopics.tsx";
export const groupTabs = ["details", "topics", "capabilities", "memory", "permissions"] as const;
export type GroupTab = (typeof groupTabs)[number];
export function GroupPanel({
  peer,
  data,
  tab,
  changeTab,
  close,
  places,
  refresh,
  selectTopic,
  conversationId,
  selectedTopic,
  draft = false,
}: {
  peer: ChatPeer;
  data: GroupSnapshot;
  tab: GroupTab;
  changeTab(tab: GroupTab): void;
  close(): void;
  places?: Map<string, Workplaces>;
  refresh(): Promise<void>;
  selectTopic(topic?: GroupTopic): void;
  conversationId?: string;
  selectedTopic?: GroupTopic;
  draft?: boolean;
}) {
  const t = useT(),
    { navigate, openWorkspace } = useNavigation(),
    workspace = useWorkspace(),
    group = data.group;
  const action = useAction();
  const [archiving, setArchiving] = useState(false);
  if (!group) return null;
  const locked = !data.identityReady || !data.membersReady || data.error;
  const rename = async (name: string) => {
    if (locked || action.busy) return false;
    const next = await action.run(
      (signal) =>
        waitRpc(
          () => peer.call("groups.update", { groupId: group.id, name }),
          AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        ),
      () => "group.saveFailed",
    );
    if (next?.id !== group.id) return false;
    await refresh();
    return true;
  };
  return (
    <PanelFrame
      tone={groupColor(data.bots.find((bot) => bot.id === group.coordinatorBotId))}
      id="group-panel"
      label={t("group.panel")}
      menu={
        <PanelMenu
          label={t("panel.more")}
          items={[
            {
              id: "export",
              label: t("panel.exportGroup"),
              run: () => openWorkspace({ name: "share", target: { groupId: group.id } }),
            },
            {
              id: "archive",
              label: t("group.archiveGroup"),
              disabled: locked || action.busy,
              run: () => setArchiving(true),
            },
          ]}
        />
      }
      tab={tab}
      changeTab={(value) => {
        const chosen = groupTabs.find((tab) => tab === value);
        if (chosen) changeTab(chosen);
      }}
      close={close}
      compactHeader={
        <>
          <Icon name="users" size={26} />
          <OneLineText>{group.name}</OneLineText>
        </>
      }
      items={groupTabs.map((value) => ({ value, label: t(`group.${value}`) }))}
      header={
        <div className={panelStyles.profileIdentity}>
          {/* The member collage sits on a soft round card. */}
          <span className={styles.panelAvatar}>
            <GroupAvatar size={52}>
              {data.bots.map((bot) => (
                <BotAvatar key={bot.id} bot={bot} label={bot.name} size={30} />
              ))}
            </GroupAvatar>
          </span>
          <div className={panelStyles.identityText}>
            <InlineBotField
              label={t("group.name")}
              hint={t("panel.editName")}
              value={group.name}
              maxLength={200}
              required
              showSaved
              disabled={locked || action.busy}
              className={panelStyles.name}
              save={rename}
            />
            <span className={styles.panelLine}>
              {t("group.memberCount", {
                count: group.members.length,
                name:
                  data.bots.find((bot) => bot.id === group.coordinatorBotId)?.name ??
                  t("group.member"),
              })}
            </span>
          </div>
        </div>
      }
    >
      {tab === "details" && (
        <>
          <section className={panelStyles.section} aria-label={t("group.members")}>
            <h2>{t("group.members")}</h2>
            <GroupMembers peer={peer} data={data} places={places} refresh={refresh} />
          </section>
          <GroupSettings key={group.id} peer={peer} data={{ ...data, group }} refresh={refresh}>
            <UsedFolders groupId={group.id} />
          </GroupSettings>
        </>
      )}
      {tab === "topics" && (
        <GroupTopics
          peer={peer}
          group={group}
          selected={selectedTopic}
          conversationId={conversationId}
          inline
          draft={draft}
          select={selectTopic}
          refresh={refresh}
          running={data.runs.some((run) => run.status === "queued" || run.status === "running")}
        />
      )}
      {tab === "capabilities" && <GroupResources key={group.id} data={data} />}
      {tab === "memory" && (
        <section className={panelStyles.section} aria-label={t("group.sharedMemory")}>
          <h2>{t("group.sharedMemory")}</h2>
          <MemorySummary key={group.id} owner={{ scope: "group", ownerId: group.id }} />
        </section>
      )}
      {tab === "permissions" && <GroupPermissions groupId={group.id} groupName={group.name} />}
      {archiving && (
        <DeleteConversationDialog
          target={{ groupId: group.id }}
          close={() => setArchiving(false)}
          deleted={() => {
            setArchiving(false);
            close();
            navigate({ name: "chat" });
            void workspace.refresh();
          }}
        />
      )}
    </PanelFrame>
  );
}
