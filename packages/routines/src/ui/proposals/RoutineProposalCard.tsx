import { routineCheckProposalLine, routineCheckProposalTarget } from "@pibot/client-core";
import {
  type Routine,
  type RoutineDraft,
  RoutineDraftSchema,
  type RoutineProposal,
} from "@pibot/protocol";
import { type Peer, useRpc, useSettings } from "@pibot/renderer-kit";
import { ActionCard, Button, Icon, OneLineText } from "@pibot/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  RoutineEditor,
  type RoutineSubmitOptions,
  routineDraft,
} from "../editor/RoutineEditor.tsx";
import { useRoutineBot } from "../editor/use-routine-bot.ts";
import { operationText } from "../preauth/preauth.ts";
import { useRemote, useRoutineAction } from "../shell/remote.ts";
import styles from "../shell/routines.module.css";
import { appTriggerText } from "../triggers/app-trigger-text.ts";
import { cronText } from "../triggers/cron.ts";
import { onceText } from "../triggers/once.ts";
import { useProposalRefresh } from "./proposal-refresh.ts";

const fields = [
  "botId",
  "name",
  "instructions",
  "triggers",
  "check",
  "workplace",
  "preauth",
  "notify",
  "maxDurationMin",
  "carryLastResult",
  "output",
  "missedPolicy",
  "enabled",
] as const;
export function RoutineProposalCard({
  proposal,
  resolved,
}: {
  proposal: RoutineProposal;
  resolved?(value: RoutineProposal): void;
}) {
  const { peer } = useRpc();
  const { t, language } = useSettings();
  const action = useRoutineAction();
  const [current, setCurrent] = useState(proposal);
  const [base, setBase] = useState<Routine>();
  const [edited, setEdited] = useState<RoutineDraft>();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState(false);
  const [missing, setMissing] = useState(false);
  const load = useCallback(
    async (peer: Peer) => {
      const list = await peer.call("routines.proposals", { id: proposal.id });
      const p = list[0];
      if (
        !p ||
        p.id !== proposal.id ||
        p.botId !== proposal.botId ||
        p.messageId !== proposal.messageId
      )
        throw new Error("Proposal owner changed");
      const routine =
        p.status === "open" && p.payload.routineId
          ? await peer.call("routines.get", { id: p.payload.routineId })
          : undefined;
      if (
        routine &&
        (routine.id !== p.payload.routineId ||
          routine.botId !== p.botId ||
          routine.version !== p.payload.expectedVersion ||
          routine.deletedAt)
      )
        throw new Error("Proposal is stale");
      return { proposal: p, routine };
    },
    [proposal.id, proposal.botId, proposal.messageId],
  );
  const onResolved = useRef(resolved);
  onResolved.current = resolved;
  const remote = useRemote(load);
  useProposalRefresh(remote.refresh, {
    botId: proposal.botId,
    messageId: proposal.messageId,
    proposalId: proposal.id,
    routineId: proposal.payload.routineId,
    enabled: current.status === "open",
  });
  useEffect(() => {
    if (!remote.value) return;
    setCurrent(remote.value.proposal);
    if (remote.value.routine) setBase((old) => old ?? remote.value?.routine);
    if (remote.value.proposal.status !== "open") onResolved.current?.(remote.value.proposal);
  }, [remote.value]);
  const finish = async (accept: boolean, draft?: RoutineDraft, options?: RoutineSubmitOptions) => {
    if (!peer) return;
    if (
      accept &&
      current.payload.missingFields.some(
        (field) => !fields.includes(field as (typeof fields)[number]) && !answers[field]?.trim(),
      )
    ) {
      setMissing(true);
      return;
    }
    const result = await action.run(async () => {
      const resolved = await peer.call("routines.proposal.resolve", {
        proposalId: current.id,
        accept,
        // The card shows the check's access lines; accepting it answers them.
        ...(accept && current.payload.checkAccess?.status === "confirm"
          ? { confirmCheckAccess: true }
          : {}),
        ...(draft ? { edits: draft } : {}),
        answers,
      });
      // A new routine has no ID while its card is open, so the switch confirmed there is only
      // pending; the editor dialog applies it after creating, and the card must too (the switch
      // showed on, the routine was saved without it, and its runs kept asking).
      const pending = options?.pendingAutoApprove;
      if (accept && pending?.enabled && resolved.routine && !current.payload.routineId)
        await peer.call("routines.autoApprove.set", {
          id: resolved.routine.id,
          enabled: true,
          confirmed: pending.confirmed,
          windowsWarningAcknowledged: pending.windowsWarningAcknowledged,
        });
      return resolved;
    });
    if (result && result.proposal.id === current.id && result.proposal.botId === current.botId) {
      setCurrent(result.proposal);
      resolved?.(result.proposal);
      remote.refresh();
    }
  };
  const draft = {
    ...(base ? routineDraft(base) : {}),
    botId: current.botId,
    ...current.payload.draft,
    ...(current.status === "accepted" ? current.payload.acceptedDraft : {}),
  };
  const bot = useRoutineBot(draft.botId);
  const botName = bot.value?.name ?? "Bot";
  const proposedCheck = edited?.check !== undefined ? edited.check : draft.check;
  const stale =
    !!current.payload.routineId && (!base || base.version !== current.payload.expectedVersion);
  const disabled = action.disabled || remote.loading || !!remote.error || stale;
  const open = current.status === "open";
  const valid =
    RoutineDraftSchema.safeParse(draft).success &&
    !current.payload.missingFields.some(
      (field) => !fields.includes(field as (typeof fields)[number]) && !answers[field]?.trim(),
    );
  const submitLabel = t(
    current.payload.routineId ? "routineProposal.save" : "routineProposal.build",
  );
  return (
    <div data-chat-awaiting={open || undefined} tabIndex={-1}>
      <ActionCard
        className={styles.stack}
        tone="proposal"
        icon={<Icon name="clock" />}
        title={t(current.payload.routineId ? "routineProposal.update" : "routineProposal.create")}
        dismiss={
          open
            ? {
                label: t("routineProposal.decline"),
                disabled: action.disabled,
                onClick: () => void finish(false),
              }
            : undefined
        }
        alternate={
          open
            ? {
                label: t(editing ? "routineProposal.hideEditor" : "routineProposal.edit"),
                disabled: remote.loading || stale,
                "aria-expanded": editing,
                onClick: () => setEditing((value) => !value),
              }
            : undefined
        }
        primary={
          open && !editing
            ? { label: submitLabel, disabled: disabled || !valid, onClick: () => void finish(true) }
            : undefined
        }
      >
        <strong>{draft.name ?? t("routineProposal.untitled")}</strong>
        {draft.instructions && (
          <p className={styles.note}>
            <OneLineText>{draft.instructions}</OneLineText>
          </p>
        )}
        <p className={styles.note}>{t("routineProposal.summaryOwner", { name: botName })}</p>
        <p className={styles.note}>
          {t(draft.imDelivery ? "routineProposal.summaryMessaging" : "routineProposal.summaryChat")}
        </p>
        {proposedCheck && (
          <div
            className={styles.checkProposalBox}
            data-command={proposedCheck.kind === "command" || undefined}
          >
            <p className={styles.checkProposalLead}>
              {routineCheckProposalLine(proposedCheck, botName, t)}
            </p>
            <p
              className={
                proposedCheck.kind === "command" ? styles.checkProposalCommand : styles.note
              }
            >
              {routineCheckProposalTarget(proposedCheck, t)}
            </p>
            {current.status === "open" && current.payload.checkAccess?.status === "confirm" && (
              <>
                {current.payload.checkAccess.local && (
                  <p className={styles.warn}>
                    {t("routines.checkAccess.proposalLocal", {
                      host: current.payload.checkAccess.host,
                    })}
                  </p>
                )}
                {current.payload.checkAccess.background && (
                  <p className={styles.warn}>
                    {t("routines.checkAccess.proposalBackground", {
                      host: current.payload.checkAccess.host,
                    })}
                  </p>
                )}
                <p className={styles.note}>{t("routines.checkAccess.proposalUndo")}</p>
              </>
            )}
          </div>
        )}
        {draft.triggers?.map((trigger) => (
          <p key={JSON.stringify(trigger)} className={styles.note}>
            {trigger.kind === "cron"
              ? cronText(trigger.expr, trigger.timezone, language)
              : trigger.kind === "once"
                ? `${t("routines.once")} · ${onceText(trigger.at, trigger.timezone, language)}`
                : trigger.kind === "folder"
                  ? trigger.path
                  : appTriggerText(trigger, t)}
          </p>
        ))}
        {current.status !== "open" ? (
          <p role="status">{t(`routineProposal.${current.status}`)}</p>
        ) : (
          <>
            <p className={styles.note}>{t("routineProposal.note")}</p>
            {current.payload.questions?.map((question) => (
              <p key={question} role="alert" className={styles.warn}>
                {question}
              </p>
            ))}
            {current.payload.missingFields.length > 0 && (
              <section className={styles.stack}>
                <h3>{t("routineProposal.required")}</h3>
                {current.payload.missingFields.map((field) =>
                  fields.includes(field as (typeof fields)[number]) ? (
                    <p key={field} className={styles.note}>
                      {t(`routineProposal.field.${field as (typeof fields)[number]}`)}
                    </p>
                  ) : (
                    <label key={field} className={styles.field}>
                      {field}
                      <input
                        required
                        maxLength={1000}
                        value={answers[field] ?? ""}
                        disabled={disabled}
                        onChange={(e) => {
                          setAnswers((old) => ({ ...old, [field]: e.currentTarget.value }));
                          setMissing(false);
                        }}
                      />
                    </label>
                  ),
                )}
              </section>
            )}
            {base && (
              <details>
                <summary>{t("routineProposal.changes")}</summary>
                <dl>
                  {fields
                    .filter(
                      (field) =>
                        (edited ?? current.payload.draft)[field] !== undefined &&
                        JSON.stringify(routineDraft(base)[field]) !==
                          JSON.stringify((edited ?? current.payload.draft)[field]),
                    )
                    .map((field) => (
                      <div key={field}>
                        <dt>{t(`routineProposal.field.${field}`)}</dt>
                        <dd>
                          {JSON.stringify(routineDraft(base)[field])} →{" "}
                          {JSON.stringify((edited ?? current.payload.draft)[field])}
                        </dd>
                      </div>
                    ))}
                </dl>
              </details>
            )}
            {current.payload.blockedPreauth.map(({ operation }) => (
              <label className={styles.warn} key={JSON.stringify(operation)}>
                <input type="checkbox" checked={false} disabled readOnly />{" "}
                {operationText(operation, t)} · {t("routineProposal.blocked")}
              </label>
            ))}
            {editing && (!current.payload.routineId || base) && (
              <RoutineEditor
                initial={draft}
                onceRequest={current.payload.onceRequest}
                saved={base}
                onDraftChange={setEdited}
                disabled={disabled}
                submitLabel={submitLabel}
                onSubmit={(draft, options) => finish(true, draft, options)}
              />
            )}
          </>
        )}
        {remote.loading && <p role="status">{t("common.loading")}</p>}
        {remote.error && (
          <p className={styles.error} role="alert">
            {t("routineProposal.stale")}{" "}
            <Button onClick={remote.refresh}>{t("common.retry")}</Button>
          </p>
        )}
        {action.error && (
          <p className={styles.error} role="alert">
            {t(action.error)}
          </p>
        )}
        {missing && (
          <p className={styles.error} role="alert">
            {t("routineProposal.fill")}
          </p>
        )}
      </ActionCard>
    </div>
  );
}
