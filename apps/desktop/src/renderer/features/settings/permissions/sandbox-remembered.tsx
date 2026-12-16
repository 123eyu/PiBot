import { systemServiceLabel } from "@pibot/client-core";
import {
  SettingsLinkRow,
  SettingsRow,
  SettingsSection,
  useNavigation,
  useSettings,
} from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { useBotGrantCounts } from "./use-bot-grant-counts.ts";

/** The global page: what every Bot shares, and where each Bot's own remembered answers are. */
export function RememberedPermissions({
  disabled,
  sandbox,
  open,
}: {
  disabled: boolean;
  /** False where commands have no sandbox, so there is nothing of its own to remember. */
  sandbox: boolean;
  open?: () => void;
}) {
  const { t } = useSettings();
  const { openBotPermissions } = useNavigation();
  const grants = useBotGrantCounts();
  const total = grants?.bots.reduce((sum, bot) => sum + bot.count, 0) ?? 0;
  const where = !grants?.bots.length
    ? undefined
    : grants.bots.length === 1
      ? t("permissions.rememberedInBot", { count: total, name: grants.bots[0]?.name ?? "" })
      : t("permissions.rememberedInBots", { count: total, bots: grants.bots.length });
  if (open)
    return sandbox ? (
      <SandboxRemembered disabled={disabled} open={open} alsoInBots={where} />
    ) : where ? (
      <SettingsLinkRow
        icon="shield"
        tone="orange"
        label={t("settings.permissions.sandboxRemembered")}
        note={where}
        onClick={open}
      />
    ) : null;
  return (
    <>
      {sandbox && <SandboxRemembered disabled={disabled} hideEmpty={!!where} />}
      {!!grants?.bots.length && (
        <SettingsSection title={t("permissions.rememberedByBot")}>
          {grants.bots.map((bot) => (
            <SettingsLinkRow
              key={bot.botId}
              icon="bot"
              tone="blue"
              label={bot.name}
              note={t("permissions.rememberedCount", { count: bot.count })}
              onClick={() => openBotPermissions(bot.botId)}
            />
          ))}
        </SettingsSection>
      )}
    </>
  );
}

export function SandboxRemembered({
  disabled,
  folders,
  open,
  alsoInBots,
  hideEmpty = false,
}: {
  disabled: boolean;
  folders?: string[];
  open?: () => void;
  /** Where Bots keep their own remembered answers; said beside (or instead of) the shared count. */
  alsoInBots?: string;
  hideEmpty?: boolean;
}) {
  const { t, language, settings, update } = useSettings();
  if (!settings) return null;
  const groups = [
    {
      key: "sandboxAutoWritePaths" as const,
      title: "permissions.sandboxWrites" as const,
      entries: (settings.sandboxAutoWritePaths ?? []).map((e) => ({
        ...e,
        value: e.path,
        display: e.path,
      })),
    },
    {
      key: "sandboxAutoLocalServices" as const,
      title: "permissions.sandboxLocal" as const,
      entries: (settings.sandboxAutoLocalServices ?? []).map((e) => ({
        ...e,
        value: e.target,
        display: e.target,
      })),
    },
    {
      key: "sandboxAutoSystemServices" as const,
      title: "permissions.sandboxSystem" as const,
      entries: (settings.sandboxAutoSystemServices ?? []).map((e) => ({
        ...e,
        value: e.service,
        display: systemServiceLabel(e.service, t),
      })),
    },
  ].map((g) => ({
    ...g,
    entries: g.entries.filter((e) => !folders || folders.includes(e.folder)),
  }));
  const count = groups.reduce((sum, g) => sum + g.entries.length, 0);
  const note = count
    ? t("permissions.sandboxRememberedSummary", {
        count,
        writes: groups[0]?.entries.length ?? 0,
        local: groups[1]?.entries.length ?? 0,
        system: groups[2]?.entries.length ?? 0,
      })
    : t("permissions.sandboxOutsideNone");
  if (open)
    return (
      <SettingsLinkRow
        icon="shield"
        tone="orange"
        label={t("settings.permissions.sandboxRemembered")}
        note={alsoInBots ? (count ? `${note} · ${alsoInBots}` : alsoInBots) : note}
        onClick={open}
      />
    );
  // Embedded in Bot › Permissions: omit when empty so no orphaned "None yet" appears.
  if (folders && !count) return null;
  const locale = language === "zh" ? "zh-CN" : "en";
  return (
    <>
      {!count && !hideEmpty && <p>{note}</p>}
      {groups
        .filter((g) => g.entries.length)
        .map((g) => (
          <SettingsSection key={g.key} title={t(g.title)}>
            {g.entries.map((e) => (
              <SettingsRow
                key={`${e.folder}\0${e.program}\0${e.value}`}
                icon="shield"
                label={`${e.display} · ${e.program}`}
                note={`${e.folder.split(/[/\\]/).filter(Boolean).at(-1) ?? e.folder} · ${new Date(e.createdAt).toLocaleString(locale)}`}
                info={g.key === "sandboxAutoSystemServices" ? <code>{e.value}</code> : undefined}
              >
                <Button
                  variant="ghost"
                  disabled={disabled}
                  onClick={() =>
                    void update({
                      [g.key]: settings[g.key]?.filter(
                        (entry) =>
                          !(
                            entry.folder === e.folder &&
                            entry.program === e.program &&
                            entry.createdAt === e.createdAt &&
                            ("path" in entry
                              ? entry.path
                              : "target" in entry
                                ? entry.target
                                : entry.service) === e.value
                          ),
                      ),
                    })
                  }
                >
                  {t("permissions.sandboxAutoDelete")}
                </Button>
              </SettingsRow>
            ))}
          </SettingsSection>
        ))}
    </>
  );
}
