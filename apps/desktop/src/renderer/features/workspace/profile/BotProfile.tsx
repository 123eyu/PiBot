import { BotChannelsSection } from "@pibot/channels/ui";
import { AgentBotProfile, AgentPanel } from "@pibot/external-agents/ui";
import { PendingImportedSkills, TargetConnections } from "@pibot/plugins/ui";
import {
  BotAvatar,
  botAvatarLook,
  botPanelStyles as styles,
  useNavigation,
  useT,
} from "@pibot/renderer-kit";
import { BotRoutines } from "@pibot/routines/ui";
import { SkillsSection } from "@pibot/skills/ui";
import { Button, Icon, IconTile, OneLineText } from "@pibot/ui";
import { useId, useState } from "react";
import { UsedFolders } from "../../folders/UsedFolders.tsx";
import { MemoryPanel } from "../memory/MemoryPanel.tsx";
import { InlineBotField } from "../new-chat/InlineBotField.tsx";
import { Topics } from "../topics/Topics.tsx";
import { AvatarPicker } from "./AvatarPicker.tsx";
import { BotLimits } from "./BotLimits.tsx";
import { BotLogRetention } from "./BotLogRetention.tsx";
import { BotPanelFrame } from "./BotPanelFrame.tsx";
import { useBotPanelMenu } from "./BotPanelMenu.tsx";
import type { useCatalog } from "./catalog.ts";
import { ProfileDetails } from "./ProfileDetails.tsx";
import { ProfilePermissions } from "./ProfilePermissions.tsx";
import { type BotUpdate, useBotEditor } from "./use-bot-editor.ts";

// The pending list refreshes itself on `plugins.changed`; nothing here needs telling.
const settled = () => undefined;

export function BotProfile({
  botId,
  conversationId,
  draft,
  catalog,
  send,
}: {
  /** Sends an ordinary message into this Bot's open chat (skill trial runs). */
  send?(text: string): Promise<boolean>;
  botId: string;
  conversationId?: string;
  draft: boolean;
  catalog: ReturnType<typeof useCatalog>;
}) {
  const t = useT();
  const navigation = useNavigation();
  const editor = useBotEditor(botId);
  const [avatar, setAvatar] = useState(false);
  const [agentPersonaOpen, setAgentPersonaOpen] = useState(false);
  const modelSection = useId();
  const personaSection = useId();
  const jumpTo = (id: string) => {
    navigation.openBotPanel(botId, "details", true);
    requestAnimationFrame(() => {
      const section = document.getElementById(id);
      section?.focus({ preventScroll: true });
      section?.scrollIntoView({ block: "start" });
    });
  };
  const bot = editor.bot;
  const actions = useBotPanelMenu(bot, editor.busy);
  // Internal tab ids stay stable for deep links; only the labels were renamed.
  const requestedTab = navigation.botPanel?.tab ?? "details";
  const tab = requestedTab === "agent" ? "details" : requestedTab;
  const importedBatch = navigation.botPanel?.importedBatch;
  return (
    <BotPanelFrame
      label={t("workspace.profile")}
      tone={bot ? botAvatarLook(bot).color : undefined}
      tab={tab}
      menu={actions.menu}
      changeTab={(next) => {
        setAvatar(false);
        navigation.openBotPanel(botId, next, true);
      }}
      close={navigation.closeBotPanel}
      compactHeader={
        bot ? (
          <>
            <BotAvatar bot={bot} size={28} />
            <OneLineText>{bot.name}</OneLineText>
          </>
        ) : undefined
      }
      header={
        bot ? (
          <div className={styles.profileIdentity}>
            <button
              type="button"
              className={styles.avatar}
              aria-label={t("workspace.avatar")}
              title={t("panel.editAvatar")}
              aria-expanded={avatar}
              onClick={() => setAvatar((value) => !value)}
            >
              <BotAvatar bot={bot} size={52} />
              <span className={styles.editAvatar} aria-hidden="true">
                <Icon name="camera" size={15} />
              </span>
            </button>
            <div className={styles.identityText}>
              <div className={styles.profileNameField}>
                <InlineBotField
                  label={t("workspace.name")}
                  hint={t("panel.editName")}
                  value={bot.name}
                  maxLength={200}
                  required
                  showSaved
                  requiredMessage={t("workspace.nameRequired")}
                  resetKey={bot.updatedAt}
                  disabled={editor.busy}
                  className={styles.name}
                  save={async (name) => {
                    const result = await editor.rename(name);
                    return result === "name_taken" ? t("workspace.nameTaken", { name }) : result;
                  }}
                />
                <Icon aria-hidden="true" name="edit" size={13} />
              </div>
              <InlineBotField
                label={t("workspace.description")}
                hint={t("panel.editDescription")}
                placeholder={t("panel.describeBot")}
                value={bot.description ?? ""}
                maxLength={4000}
                showSaved
                disabled={editor.busy}
                className={styles.job}
                save={(description) => editor.save({ description })}
              />
            </div>
            {bot.kind !== "agent" && (
              <div className={styles.identityChips}>
                <Button variant="pill" onClick={() => jumpTo(modelSection)}>
                  <OneLineText>{`${bot.modelId || t("workspace.model")} · ${t(`models.thinking.${bot.thinkingLevel ?? "off"}`)}`}</OneLineText>
                </Button>
                {bot.role && (
                  <Button variant="pill" onClick={() => jumpTo(personaSection)}>
                    <OneLineText>
                      {t("panel.roleVersion", { version: bot.role.version })}
                    </OneLineText>
                  </Button>
                )}
              </div>
            )}
            {avatar && <span className={styles.avatarHint}>{t("panel.avatarCollapse")}</span>}
            {avatar && (
              <AvatarPicker
                bot={bot}
                disabled={editor.busy}
                change={(next) => {
                  const patch: BotUpdate = {};
                  for (const key of [
                    "avatarShape",
                    "avatarColor",
                    "avatarEyes",
                    "avatarImage",
                  ] as const) {
                    if (next[key] !== bot[key]) Object.assign(patch, { [key]: next[key] });
                  }
                  return Object.keys(patch).length ? editor.save(patch) : Promise.resolve(true);
                }}
              />
            )}
          </div>
        ) : (
          <span>{t("workspace.profile")}</span>
        )
      }
    >
      {editor.loading && !bot && (
        <p role="status" className={styles.note}>
          {t("common.loading")}
        </p>
      )}
      {editor.error && (
        <p role="alert" className={styles.error}>
          {t("workspace.failed")}{" "}
          <Button variant="pill" onClick={() => void editor.refresh()}>
            {t("common.retry")}
          </Button>
        </p>
      )}
      {actions.notice}
      {bot && tab === "details" && bot.kind === "agent" && (
        <>
          <AgentBotProfile botId={bot.id} />
          <section className={styles.foldCard} data-open={agentPersonaOpen || undefined}>
            <button
              id={personaSection}
              type="button"
              className={styles.foldHead}
              aria-expanded={agentPersonaOpen}
              onClick={() => setAgentPersonaOpen((value) => !value)}
            >
              <IconTile icon="user" tone="pink" size="lg" />
              <span className={styles.rowText}>
                <strong>{t("panel.persona")}</strong>
                <small className={styles.personaPreview}>
                  {bot.systemPrompt.trim() || t("panel.personaSummary")}
                </small>
              </span>
              <Icon name="chevronRight" size={16} className={styles.foldChevron} />
            </button>
            {agentPersonaOpen && (
              <div className={styles.foldBody}>
                <span className={styles.note}>{t("workspace.persona")}</span>
                <InlineBotField
                  multiline
                  className={styles.persona}
                  label={t("workspace.persona")}
                  value={bot.systemPrompt}
                  maxLength={100000}
                  disabled={editor.busy}
                  save={(systemPrompt) => editor.save({ systemPrompt })}
                />
                {!bot.systemPrompt.trim() && (
                  <p className={styles.note}>{t("workspace.emptyPersona")}</p>
                )}
                <span className={styles.note}>{t("builtin.profile.norms")}</span>
                <InlineBotField
                  multiline
                  className={styles.persona}
                  label={t("builtin.profile.norms")}
                  value={bot.norms ?? ""}
                  maxLength={20000}
                  disabled={editor.busy}
                  save={(norms) => editor.save({ norms })}
                />
                <span className={styles.note}>{t("builtin.profile.normsHint")}</span>
              </div>
            )}
          </section>
          <details className={styles.profileFold} open>
            <summary>{t("workspace.panel.agent")}</summary>
            <AgentPanel botId={bot.id} {...(conversationId && !draft ? { conversationId } : {})} />
          </details>
          <BotChannelsSection bot={bot} />
          <UsedFolders botId={bot.id} />
        </>
      )}
      {bot && tab === "details" && bot.kind !== "agent" && (
        <>
          <ProfileDetails
            bot={bot}
            save={editor.save}
            busy={editor.busy}
            catalog={catalog}
            modelSection={modelSection}
            personaSection={personaSection}
          />
          <details className={styles.profileFold}>
            <summary>{t("panel.moreSettings")}</summary>
            <BotLogRetention botId={bot.id} />
            {conversationId && !draft && (
              <BotLimits botId={bot.id} conversationId={conversationId} />
            )}
          </details>
        </>
      )}
      {bot && tab === "topics" && (
        <>
          <Topics
            key={importedBatch?.key}
            botId={botId}
            conversationId={conversationId}
            draft={draft}
            importId={importedBatch?.id}
          />
          <BotRoutines key={botId} botId={botId} />
        </>
      )}
      {bot && tab === "skills" && (
        <>
          <SkillsSection
            key={bot.id}
            botId={bot.id}
            botName={bot.name}
            archived={!!bot.archivedAt}
            send={send}
            conversationId={conversationId}
            focusSkillId={navigation.botPanel?.skillId}
            allowWorkflowRun={bot.kind !== "agent"}
            connections={bot.category !== "image"}
            pendingImports={<PendingImportedSkills changed={settled} />}
            // The skills area's「教它做一次」opens the teach flow (image Bots have no browser).
            teach={
              bot.category === "image" || bot.kind === "agent"
                ? undefined
                : () => navigation.navigate({ name: "teach", botId: bot.id })
            }
          />
          {/* Image Bots call no tools, so connections would never apply to them. */}
          {bot.category !== "image" && (
            <TargetConnections key={`connections:${bot.id}`} target={{ kind: "bot", id: bot.id }} />
          )}
        </>
      )}
      {bot && tab === "memory" && <MemoryPanel bot={bot} save={editor.save} busy={editor.busy} />}
      {bot && tab === "permissions" && <ProfilePermissions bot={bot} />}
    </BotPanelFrame>
  );
}
