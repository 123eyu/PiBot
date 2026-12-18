import { ExternalAgentsCategory } from "@pibot/external-agents/ui";
import type { KnownAgentId } from "@pibot/external-agents-contract";
import { hostPlatform, Overlay, useNavigation, useRpc, useT } from "@pibot/renderer-kit";
import { RoleCreate, RolePicker, TemplateList } from "@pibot/teams/ui";
import { Button } from "@pibot/ui";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { CustomBotCreate } from "./CustomBotCreate.tsx";
import { MemberPicker } from "./MemberPicker.tsx";
import { NewChatGroupForm } from "./NewChatGroupForm.tsx";
import styles from "./new-chat.module.css";
import {
  NEW_CHAT_DIALOG,
  type NewChatDialogKind,
  type RoleImportTarget,
} from "./new-chat-dialog.ts";
import { type NewBotState, useNewBot } from "./use-new-bot.ts";
import { type NewGroupState, useNewGroup } from "./use-new-group.ts";

/**
 * Maintainers 2026-11-13: the ＋ menu's 新建 Bot / 新建群聊 open here, over the current screen. Creating
 * navigates to the new chat, which closes the dialog with every other shell dialog.
 */
export function NewChatDialogs() {
  const t = useT();
  const { dialog, closeDialog, teamOverlay } = useNavigation();
  const open = dialog?.owner === NEW_CHAT_DIALOG ? dialog : undefined;
  // The import, template and profession dialogs replace this one instead of stacking on it.
  const overlayAtOpen = useRef(teamOverlay);
  const openKey = open?.key;
  useEffect(() => {
    const previous = overlayAtOpen.current;
    overlayAtOpen.current = teamOverlay;
    if (openKey && teamOverlay && teamOverlay !== previous) closeDialog(openKey);
  }, [openKey, teamOverlay, closeDialog]);
  if (!open) return null;
  const close = () => closeDialog(open.key);
  const state = open.state as
    | NewChatDialogKind
    | { kind: NewChatDialogKind; target: RoleImportTarget }
    | { kind: "agent"; agentId: KnownAgentId };
  if (typeof state !== "string" && state.kind === "agent")
    return (
      <Overlay
        key={open.key}
        icon="bot"
        tone="violet"
        title={t("externalAgents.category")}
        close={close}
      >
        <ExternalAgentsCategory focusAgent={state.agentId} />
      </Overlay>
    );
  const kind = typeof state === "string" ? state : state.kind;
  const target = typeof state === "string" ? undefined : state.target;
  return kind === "group" ? (
    <NewGroupDialog key={open.key} close={close} target={target} />
  ) : (
    <NewBotDialog key={open.key} close={close} target={target} />
  );
}

function NewBotDialog({ close, target }: { close(): void; target?: RoleImportTarget }) {
  const t = useT();
  const { peer } = useRpc();
  const state = useNewBot();
  const id = useId();
  const description = useRef<HTMLTextAreaElement>(null);
  const { navigate, openSettings } = useNavigation();
  useEffect(() => {
    if (state.role === "custom" && !state.description.trim()) {
      description.current?.focus({ preventScroll: true });
    }
  }, [state.role, state.description]);
  return (
    <Overlay
      icon="bot"
      tone="violet"
      title={t("workspace.newBot")}
      close={close}
      busy={state.task.busy}
    >
      {state.role === undefined && (
        <RolePicker
          hideTitle
          target={target?.kind === "role" ? { ...target, kind: "role" } : undefined}
          onCustom={(desc, suggested) => state.enterCustom(desc, suggested)}
          onPick={state.setRole}
          onConfigureImage={() => {
            close();
            openSettings("models");
          }}
        />
      )}
      {state.role && state.role !== "custom" && (
        <RoleCreate
          key={state.role.id}
          role={state.role}
          onBack={() => state.setRole(undefined)}
          onEditPermissions={() => {
            close();
            openSettings("permissions");
          }}
          onCreated={(bot, starterPrompt) => {
            navigate({ name: "chat", botId: bot.id });
            void state.data.refresh();
            if (starterPrompt && peer) {
              void peer.call("chat.send", { botId: bot.id, text: starterPrompt }).catch(() => {
                // Bot is already created and opened; starter failure does not block chatting.
              });
            }
          }}
        />
      )}
      {state.role === "custom" && (
        <CustomBotCreate state={state} id={id} description={description} onClose={close} />
      )}
      <BotFeedback state={state} close={close} />
    </Overlay>
  );
}

function BotFeedback({ state, close }: { state: NewBotState; close(): void }) {
  const t = useT();
  return (
    <Feedback state={state} close={close}>
      {state.role === "custom" && state.catalog.loading && (
        <p role="status">{t("common.loading")}</p>
      )}
      {state.role === "custom" && state.catalog.error && (
        <p role="alert" className={styles.error}>
          {t("workspace.failed")}{" "}
          <Button variant="ghost" onClick={state.catalog.reload}>
            {t("common.retry")}
          </Button>
        </p>
      )}
      {state.longWait && state.task.busy && (
        <p role="status" className={styles.hint}>
          {t(hostPlatform() === "darwin" ? "workspace.keychainWait" : "workspace.credentialPrompt")}
        </p>
      )}
    </Feedback>
  );
}

function NewGroupDialog({ close, target }: { close(): void; target?: RoleImportTarget }) {
  const t = useT();
  const state = useNewGroup();
  const [creatingBot, setCreatingBot] = useState(false);
  const id = useId();
  const blocked = state.uncertain
    ? "workspace.createUncertain"
    : state.picked.length < 2 || state.selectedBots.length !== state.picked.length
      ? "workspace.groupMinimum"
      : !state.coordinatorId
        ? "workspace.groupCoordinatorRequired"
        : undefined;
  return (
    <Overlay
      footer={
        <div className={styles.groupFooter}>
          <span>{blocked && t(blocked)}</span>
          <Button variant="secondary" disabled={state.task.busy} onClick={close}>
            {t("common.cancel")}
          </Button>
          {state.created ? (
            <Button onClick={state.openCreated}>{t("workspace.openCreatedGroup")}</Button>
          ) : (
            <Button
              type="submit"
              form={id}
              loading={state.task.busy}
              disabled={Boolean(blocked) || creatingBot}
            >
              {t("workspace.createStart")}
            </Button>
          )}
        </div>
      }
      icon="users"
      tone="teal"
      title={t("workspace.newGroup")}
      close={close}
      busy={state.task.busy}
    >
      <TemplateList
        query=""
        disabled={state.task.busy}
        target={target?.kind === "group" ? { ...target, kind: "group" } : undefined}
      />
      <section
        className={`${styles.members} ${styles.formCard} ${styles.groupAccent}`}
        aria-label={t("workspace.members")}
      >
        <h2 className={styles.cardTitle}>
          {t("workspace.membersPicked", { count: state.picked.length })}
        </h2>
        <p className={styles.banner}>{t("workspace.groupHint")}</p>
        <MemberPicker state={state} />
        {!creatingBot && !state.created && (
          <Button variant="ghost" disabled={state.task.busy} onClick={() => setCreatingBot(true)}>
            {t("workspace.newBot")}
          </Button>
        )}
        {creatingBot && <NewGroupBot close={() => setCreatingBot(false)} add={state.toggle} />}
      </section>
      {state.created ? (
        <p role="status" className={styles.hint}>
          {t(
            state.created.unsent ? "workspace.groupFirstRejected" : "workspace.groupFirstUncertain",
          )}
        </p>
      ) : (
        <NewChatGroupForm state={state} id={id} />
      )}
      <Feedback state={state} close={close} />
    </Overlay>
  );
}

function NewGroupBot({
  close,
  add,
}: {
  close(): void;
  add(bot: Parameters<NewGroupState["toggle"]>[0]): void;
}) {
  const t = useT();
  const id = useId();
  const description = useRef<HTMLTextAreaElement>(null);
  const created = (bot: Parameters<NewGroupState["toggle"]>[0]) => {
    add(bot);
    close();
  };
  const state = useNewBot(created);
  return (
    <section aria-label={t("workspace.newBot")}>
      <Button variant="ghost" disabled={state.task.busy} onClick={close}>
        {t("common.cancel")}
      </Button>
      {state.role === undefined && (
        <RolePicker hideTitle onCustom={() => state.setRole("custom")} onPick={state.setRole} />
      )}
      {state.role && state.role !== "custom" && (
        <RoleCreate role={state.role} onBack={() => state.setRole(undefined)} onCreated={created} />
      )}
      {state.role === "custom" && (
        <>
          <CustomBotCreate state={state} id={id} description={description} onClose={close} />
          <Button type="submit" form={id} loading={state.task.busy}>
            {t("workspace.newBot")}
          </Button>
          <BotFeedback state={state} close={close} />
        </>
      )}
    </section>
  );
}

/** Load, failure and "may have been created" states shared by both dialogs. */
function Feedback({
  state,
  close,
  children,
}: {
  state: NewBotState | NewGroupState;
  close(): void;
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <div className={styles.dialogFeedback}>
      {state.data.loading && <p role="status">{t("common.loading")}</p>}
      {state.data.error && (
        <p role="alert" className={styles.error}>
          {t("workspace.failed")}{" "}
          <Button variant="ghost" onClick={() => void state.data.refresh()}>
            {t("common.retry")}
          </Button>
        </p>
      )}
      {children}
      {state.task.error && (
        <p
          role={state.uncertain ? "status" : "alert"}
          className={state.uncertain ? styles.hint : styles.error}
        >
          {t(state.task.error)}
        </p>
      )}
      {state.uncertain && (
        <Button
          variant="secondary"
          onClick={() => {
            close();
            void state.data.refresh();
          }}
        >
          {t("workspace.refresh")}
        </Button>
      )}
    </div>
  );
}
