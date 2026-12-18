import { ProfileBrowser } from "@pibot/browser/ui";
import type { ChatPeer } from "@pibot/client-core";
import { ProfileComputer } from "@pibot/computer-use/ui";
import { type Bot, SandboxCommandModeSchema } from "@pibot/protocol";
import { PermissionRow, useRpc, useT } from "@pibot/renderer-kit";
import { useWorkplaces } from "../../chat/topics/useWorkplaces.ts";
import { SandboxRemembered } from "../../settings/permissions/sandbox-remembered.tsx";
import { usePermissions } from "../../settings/permissions/use-permissions.ts";
import { PermissionActivity, PermissionsContent } from "./PermissionsContent.tsx";
import { ProfileConnections } from "./ProfileConnections.tsx";
import { ProfileGrants } from "./ProfileGrants.tsx";

export function ProfilePermissions({ bot }: { bot: Bot }) {
  const t = useT();
  const state = usePermissions(bot.id);
  const { peer } = useRpc();
  const image = bot.category === "image";
  return (
    <PermissionsContent
      state={state}
      description={image ? t("panel.imageOnly", { name: bot.name }) : t("panel.permissionsNote")}
      imageOnly={image}
      piManager={bot.isMain}
      computer={<ProfileComputer key={bot.id} botId={bot.id} permissions={state} />}
      grants={
        <>
          {!image && <ProfileConnections botId={bot.id} />}
          <ProfileGrants botId={bot.id} />
        </>
      }
      local={
        !image && (
          <>
            <BotSandboxCommandMode state={state} />
            {peer && window.pibot.platform !== "win32" && (
              <BotSandboxPermissions
                peer={peer}
                botId={bot.id}
                disabled={state.busy || !state.connected}
              />
            )}
          </>
        )
      }
      browser={<ProfileBrowser key={bot.id} bot={bot} />}
      activity={<PermissionActivity botId={bot.id} />}
    />
  );
}

function BotSandboxPermissions({
  peer,
  botId,
  disabled,
}: {
  peer: ChatPeer;
  botId: string;
  disabled: boolean;
}) {
  const workplaces = useWorkplaces(peer, botId);
  const t = useT();
  if (!workplaces.data)
    return (
      <p role={workplaces.error ? "alert" : "status"}>
        {t(workplaces.error ? "permissions.error" : "common.loading")}
      </p>
    );
  return (
    <SandboxRemembered
      disabled={disabled}
      folders={
        workplaces.data ? [workplaces.data.home, ...workplaces.data.folders.map((f) => f.path)] : []
      }
    />
  );
}

function BotSandboxCommandMode({ state }: { state: ReturnType<typeof usePermissions> }) {
  const t = useT();
  const modes = SandboxCommandModeSchema.options;
  const global = state.global?.sandboxCommandMode ?? "allow";
  const override = state.data?.overrides?.sandboxCommandMode;
  const effective = state.data?.effective?.sandboxCommandMode ?? global;
  const inactive = override !== undefined && modes.indexOf(override) < modes.indexOf(global);
  return (
    <PermissionRow
      icon={{ name: "terminal", tone: "neutral" }}
      label={t("permissions.sandboxCommands")}
      note={t(
        inactive
          ? "permissions.sandboxCommands.overrideInactive"
          : "permissions.sandboxCommands.botNote",
      )}
      value={effective}
      overridden={override !== undefined}
      disabled={state.busy || state.refreshing || state.error || !state.data || !state.global}
      options={modes.slice(modes.indexOf(global)).map((value) => ({
        value,
        label: t(`permissions.sandboxCommands.${value}`),
      }))}
      change={(value) => void state.save({ sandboxCommandMode: value === global ? null : value })}
      restore={() => void state.save({ sandboxCommandMode: null })}
    />
  );
}
