import { type Bot, type Group, RpcError, RpcErrorCodes } from "@pibot/protocol";
import { useAction, useNavigation, useRpc, useT, useWorkspace } from "@pibot/renderer-kit";
import { useState } from "react";
import { groupDraftKey, useDraftFill } from "../../chat/composer/composer-drafts.tsx";
import { useCatalog } from "../profile/catalog.ts";

/** "New group chat": pick members, name the group, choose who coordinates. */
export function useNewGroup() {
  const { peer } = useRpc();
  const { navigate } = useNavigation();
  const data = useWorkspace();
  const t = useT();
  const fill = useDraftFill();
  const catalog = useCatalog();
  const task = useAction();
  const pi = data.bots.find((bot) => bot.isMain);
  const [query, setQuery] = useState("");
  const [pickedBots, setPickedBots] = useState<Bot[]>([]);
  const picked = pickedBots.map((bot) => bot.id);
  const [customName, setGroupName] = useState<string>();
  const [firstTask, setFirstTask] = useState("");
  const [created, setCreated] = useState<{ group: Group; unsent?: string }>();
  const [coordinator, setCoordinator] = useState("");
  const bots = data.bots.filter((bot) => !bot.archivedAt);
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  // A catalog refresh can drop a later page. Keep selected chips removable until the RPC rechecks membership.
  const selectedBots = pickedBots.map((bot) => byId.get(bot.id) ?? bot);
  const automaticName = selectedBots
    .map((bot) => bot.name)
    .join(t("workspace.groupNameSeparator"))
    .slice(0, 200);
  const groupName = customName ?? automaticName;
  // An external agent has no Pi Bot planning tools, so it cannot coordinate a group.
  const coordinators = selectedBots.filter(
    (bot) => bot.category !== "image" && bot.kind !== "agent",
  );
  const coordinatorId = coordinators.some((bot) => bot.id === coordinator)
    ? coordinator
    : (coordinators.find((bot) => bot.id === pi?.id)?.id ?? coordinators[0]?.id ?? "");
  const needle = query.trim().toLocaleLowerCase();
  const matches = bots.filter((bot) => bot.name.toLocaleLowerCase().includes(needle));
  const textBots = matches.filter((bot) => bot.category !== "image");
  const imageBots = matches.filter((bot) => bot.category === "image");
  const uncertain = task.error === "workspace.createUncertain";
  const toggle = (bot: Bot) => {
    if (task.busy) return;
    setPickedBots((previous) =>
      previous.some((member) => member.id === bot.id)
        ? previous.filter((member) => member.id !== bot.id)
        : [...previous, bot],
    );
  };
  const openGroup = ({ group, unsent }: { group: Group; unsent?: string }) => {
    if (peer && unsent) fill(peer, groupDraftKey(group.id, group.conversationId), unsent);
    navigate({ name: "chat", groupId: group.id });
    void data.refresh();
  };
  const createGroup = () => {
    if (!peer || picked.length < 2 || uncertain || created) return;
    if (selectedBots.length !== picked.length || !coordinatorId) return;
    const text = firstTask.trim();
    void task
      .run(async (signal) => {
        const group = await peer.call("groups.create", {
          name: groupName.trim() || automaticName,
          botIds: picked,
          coordinatorBotId: coordinatorId,
        });
        if (group && text) {
          try {
            await peer.call(
              "chat.send",
              { groupId: group.id, topicId: group.conversationId, text },
              { signal, timeoutMs: 35_000 },
            );
          } catch (error) {
            if (signal.aborted) return undefined;
            // Keep a rejected draft. A receipt timeout may already have delivered it.
            const rejected =
              error instanceof RpcError &&
              (error.code === RpcErrorCodes.busy ||
                error.code === RpcErrorCodes.noModel ||
                error.code === RpcErrorCodes.secretsUnavailable ||
                error.code === RpcErrorCodes.invalidParams);
            setCreated({ group, ...(rejected ? { unsent: text } : {}) });
            void data.refresh();
            return undefined;
          }
        }
        return group;
      })
      .then((group) => {
        if (group) openGroup({ group });
      });
  };
  return {
    data,
    catalog,
    task,
    query,
    setQuery,
    textBots,
    imageBots,
    filtered: [...textBots, ...imageBots],
    selectedBots,
    picked,
    toggle,
    removePicked: (id: string) =>
      setPickedBots((members) => members.filter((bot) => bot.id !== id)),
    coordinators,
    coordinatorId,
    setCoordinator,
    groupName,
    setGroupName,
    uncertain,
    firstTask,
    setFirstTask,
    created,
    openCreated: () => {
      if (created) openGroup(created);
    },
    createGroup,
  };
}

export type NewGroupState = ReturnType<typeof useNewGroup>;
