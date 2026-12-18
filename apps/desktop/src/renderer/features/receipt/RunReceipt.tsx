import {
  formatReceiptDuration,
  type ReceiptRow,
  type ReceiptSection,
  receiptBudgetRaise,
  receiptMustShow,
  receiptSections,
  runOriginLine,
} from "@pibot/client-core";
import type { AgentTurnFacts } from "@pibot/external-agents-contract";
import type { Approval, RunReceipt as Receipt } from "@pibot/protocol";
import { RevealFileButton, useNavigation, useRpc, useSettings, useT } from "@pibot/renderer-kit";
import { Button, Icon, OneLineText } from "@pibot/ui";
import { useChangesLink } from "@pibot/workspaces/ui";
import { memo, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { LayoutHint } from "../../app/layout-hints.tsx";
import { useBackgroundRun } from "../chat/status/use-background-run.ts";
import { useExecution } from "../execution/workspace.tsx";
import { useOpenMemory } from "../workspace/memory/use-open-memory.ts";
import { agentReceiptSection } from "./agent-receipt.ts";
import { GroupExecutionFact } from "./GroupExecutionFact.tsx";
import styles from "./receipt.module.css";
import { useRunReceipt } from "./receipt-store.ts";

const jumpHighlight = styles.jumpHighlight;

import { quietReceipt, receiptHighlight, receiptLine, receiptQuestions } from "./receipt-view.ts";

export const RunReceipt = memo(function RunReceipt({
  runId,
  messageId,
  embedded = false,
  files = true,
  attachments = false,
  agent,
  steps,
  stepCount,
  failedSteps,
  focusSteps = false,
  approvalTrail = [],
  onStoppedChange,
  onReady,
}: {
  agent?: AgentTurnFacts;
  runId: string;
  messageId?: string;
  embedded?: boolean;
  files?: boolean;
  attachments?: boolean;
  steps?: ReactNode;
  stepCount?: number;
  failedSteps?: number;
  focusSteps?: boolean;
  approvalTrail?: Pick<
    Approval,
    "id" | "toolCallId" | "title" | "status" | "resolvedAt" | "remembered"
  >[];
  onStoppedChange?(stopped: boolean): void;
  onReady?(ready: boolean): void;
}) {
  const { peer } = useRpc();
  const { openAudit, openSettings } = useNavigation();
  const changes = useChangesLink();
  const execution = useExecution();
  const openMemory = useOpenMemory();
  const { t, language, settings } = useSettings();
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const highlightedStep = useRef<HTMLElement | null>(null);
  const [canReturn, setCanReturn] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(
    () => () => {
      if (jumpHighlight) highlightedStep.current?.classList.remove(jumpHighlight);
    },
    [],
  );
  const { data, error, retry } = useRunReceipt(peer, runId);
  const background = useBackgroundRun(data?.botId, runId);
  const ready =
    !!data && data.outcome !== "running" && (!messageId || data.messageId === messageId);
  const stopped = ready && data.outcome === "stopped";
  useEffect(() => {
    onStoppedChange?.(stopped);
    return () => onStoppedChange?.(false);
  }, [onStoppedChange, stopped]);
  useEffect(() => {
    onReady?.(ready);
    return () => onReady?.(false);
  }, [onReady, ready]);
  useEffect(() => {
    if (focusSteps && ready) setOpen(true);
  }, [focusSteps, ready]);

  if (!data)
    return error ? (
      <div className={styles.failed} role="status">
        <span>{t("receipt.error")}</span>
        <button type="button" className={styles.link} onClick={retry}>
          {t("common.retry")}
        </button>
      </div>
    ) : null;
  if (!ready) return null;
  // Only the row under a chat reply can be turned off; a task's own page always has its receipt,
  // and so does a reply someone opened from Activity to see one step.
  if (
    messageId &&
    settings?.showRunReceipts === false &&
    !focusSteps &&
    !background.pending &&
    agent?.isolation !== "unisolated" &&
    !receiptMustShow(data)
  )
    return null;
  const highlight = receiptHighlight(data, t);
  const away = data.runnerDevice || data.origin?.kind !== "desktop" || data.source !== "chat";
  const origin =
    away && (data.origin || data.runnerDevice || data.source !== "chat")
      ? runOriginLine(data, t)
      : undefined;
  const quietAgent =
    !agent ||
    (!agent.steps &&
      !agent.commands &&
      !agent.edits &&
      !agent.approvals?.asked &&
      agent.isolation !== "unisolated");
  const quiet =
    !!messageId && quietReceipt(data) && quietAgent && !stepCount && !background.pending;
  const line = receiptLine(data, t, {
    origin,
    agent,
    files,
    attachments,
    stepCount,
    failedSteps,
    // A command still running will change this line when it ends; say so, so it isn't read as final.
    background: background.pending
      ? background.waiting && background.running
        ? t("background.receiptRunning", { count: background.running })
        : t(background.waiting ? "background.receiptWaiting" : "background.continued")
      : undefined,
  });
  const summary = line.map((part) => part.text).join(" · ");
  const condensed = line
    .filter((part) => !part.extra)
    .map((part) => part.text)
    .join(" · ");
  const sections = open
    ? receiptSections(data, t).filter((section) => !agent || section.id !== "cost")
    : [];
  if (open && agent) sections.push(agentReceiptSection(agent, t));
  // A question with nothing under it is left out, like the empty sections themselves.
  const questions = receiptQuestions.filter(
    ({ key, sections: ids }) =>
      ids.some((id) => sections.some((section) => section.id === id)) ||
      (key === "receipt.question.asked" && approvalTrail.length > 0) ||
      (key === "receipt.question.did" && !!steps) ||
      key === "receipt.question.checked" ||
      key === "receipt.question.cost",
  );
  const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clearJump = () => {
    if (jumpHighlight) highlightedStep.current?.classList.remove(jumpHighlight);
    highlightedStep.current = null;
    setCanReturn(false);
  };
  const jumpToApproval = (toolCallId: string) => {
    const step = detail.current?.querySelector<HTMLElement>(
      `[data-receipt-steps] [data-tool-call-id="${CSS.escape(toolCallId)}"]`,
    );
    if (!step) return;
    clearJump();
    const trigger = step.querySelector<HTMLButtonElement>("button[aria-expanded]");
    if (trigger?.getAttribute("aria-expanded") === "false") trigger.click();
    trigger?.focus({ preventScroll: true });
    step.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "instant" : "smooth" });
    if (jumpHighlight) step.classList.add(jumpHighlight);
    highlightedStep.current = step;
    setCanReturn(true);
  };
  const jumpToSteps = () => {
    const block = detail.current?.querySelector<HTMLElement>("[data-receipt-steps]");
    if (!block) {
      openAudit(data.botId, data.groupId ?? undefined);
      return;
    }
    clearJump();
    block.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "instant" : "smooth" });
    if (jumpHighlight) block.classList.add(jumpHighlight);
    highlightedStep.current = block;
    setCanReturn(true);
  };
  const rowJumpAction = (
    sectionId: ReceiptSection["id"],
    row: ReceiptRow,
  ): { label: string; onClick(): void } | undefined => {
    if (row.filePath) return undefined;
    if (sectionId === "inputs") {
      if (row.label === t("receipt.memories.title")) {
        return {
          label: t("receipt.jumpMemory"),
          onClick: () =>
            openMemory(
              data.groupId
                ? { scope: "group", ownerId: data.groupId }
                : { scope: "bot", ownerId: data.botId },
            ),
        };
      }
      if (
        row.label.startsWith(t("receipt.inputs.files")) ||
        row.label.startsWith(t("receipt.inputs.web")) ||
        row.label.startsWith(t("receipt.inputs.searches")) ||
        row.label.startsWith(t("receipt.inputs.connectors")) ||
        row.label.startsWith(t("receipt.inputs.phone")) ||
        row.label === t("receipt.inputs.browser") ||
        row.label === t("receipt.inputs.messages")
      ) {
        return steps
          ? { label: t("receipt.jumpSteps"), onClick: jumpToSteps }
          : {
              label: t("receipt.jumpAudit"),
              onClick: () => openAudit(data.botId, data.groupId ?? undefined),
            };
      }
    }
    if (sectionId === "outputs" && changes && row.label.startsWith(t("receipt.outputs.files"))) {
      return {
        label: t("receipt.jumpFiles"),
        onClick: () => changes.open({ scope: "turn", runId }),
      };
    }
    if (sectionId === "actions") {
      if (row.label === t("receipt.actions.children") && execution) {
        return {
          label: t("receipt.jumpTasks"),
          onClick: () => execution.open(data.botId),
        };
      }
      if (row.label === t("receipt.actions.commands") && steps) {
        return { label: t("receipt.jumpSteps"), onClick: jumpToSteps };
      }
      if (row.label) {
        return {
          label: t("receipt.jumpAudit"),
          onClick: () => openAudit(data.botId, data.groupId ?? undefined),
        };
      }
    }
    if (sectionId === "approvals" && row.label) {
      const firstApproval = approvalTrail[0];
      if (firstApproval && steps) {
        return {
          label: t("receipt.jumpApproval"),
          onClick: () => jumpToApproval(firstApproval.toolCallId),
        };
      }
      return {
        label: t("receipt.jumpAudit"),
        onClick: () => openAudit(data.botId, data.groupId ?? undefined),
      };
    }
    if (sectionId === "unverified" && row.label === t("receipt.unverified.todos") && execution) {
      return {
        label: t("receipt.jumpTasks"),
        onClick: () => execution.revealPlan(data.botId),
      };
    }
    if (
      (sectionId === "uncertain" && row.label) ||
      (sectionId === "unverified" && row.label === t("receipt.unverified.evidence"))
    ) {
      return steps
        ? { label: t("receipt.jumpSteps"), onClick: jumpToSteps }
        : {
            label: t("receipt.jumpAudit"),
            onClick: () => openAudit(data.botId, data.groupId ?? undefined),
          };
    }
    return undefined;
  };
  const backToReceipt = () => {
    clearJump();
    button.current?.focus({ preventScroll: true });
    button.current?.scrollIntoView({
      block: "nearest",
      behavior: reducedMotion() ? "instant" : "smooth",
    });
  };
  const showDetails = () => {
    setOpen((value) => !value);
    if (open) clearJump();
    if (!open && !reducedMotion()) {
      requestAnimationFrame(() => {
        const element = detail.current;
        if (element && element.getBoundingClientRect().bottom > innerHeight)
          button.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      });
    }
  };
  return (
    <section
      className={embedded ? styles.footer : styles.card}
      aria-label={t("receipt.title")}
      data-work-receipt={quiet ? "quiet" : (highlight?.kind ?? "regular")}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || !open) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        backToReceipt();
      }}
    >
      <button
        type="button"
        ref={button}
        className={quiet && !open ? `${styles.summary} ${styles.quietTrigger}` : styles.summary}
        aria-expanded={open}
        aria-controls={id}
        aria-label={t("receipt.summaryAccessible", {
          summary: quiet ? t("receipt.quiet") : summary,
        })}
        title={quiet ? t("receipt.quiet") : summary}
        onClick={showDetails}
      >
        <Icon
          name={highlight ? "warning" : quiet ? "audit" : "check"}
          size={14}
          className={highlight ? styles[highlight.tone] : undefined}
        />
        <OneLineText className={`${styles.summaryText} ${styles.fullLine}`}>
          {quiet ? t("receipt.title") : summary}
        </OneLineText>
        <OneLineText className={`${styles.summaryText} ${styles.compactLine}`}>
          {quiet ? t("receipt.title") : condensed}
        </OneLineText>
        <span>{t(open ? "receipt.hide" : "receipt.details")}</span>
        <Icon name="chevron" size={13} className={open ? styles.up : undefined} />
      </button>
      {messageId && !quiet && (
        <>
          <LayoutHint kind="receipt" anchor={button} afterDismiss={() => button.current?.focus()} />
          {!!stepCount && (
            <LayoutHint
              kind="receiptSteps"
              anchor={button}
              afterDismiss={() => button.current?.focus()}
            />
          )}
        </>
      )}
      {highlight && (
        <div className={`${styles.attention} ${styles[highlight.tone]}`}>
          <p role="status">{highlight.text}</p>
          {highlight.kind === "budget" ? (
            <BudgetRaise receipt={data} reload={retry} compact />
          ) : (
            <Button
              variant="ghost"
              onClick={() => {
                if (highlight.kind === "outside") openAudit(data.botId, data.groupId ?? undefined);
                else if (highlight.kind === "stopped")
                  openAudit(data.botId, data.groupId ?? undefined);
                else setOpen(true);
              }}
            >
              {t(
                highlight.kind === "outside" || highlight.kind === "stopped"
                  ? "receipt.viewActivity"
                  : "receipt.details",
              )}
            </Button>
          )}
        </div>
      )}
      {(data.approvals.sandboxContained ||
        data.approvals.outsideReads ||
        data.approvals.sandboxUpgradeNotice ||
        data.approvals.nonCowWorkspace ||
        data.approvals.userReferenced ||
        (data.approvals.jevAutoAllowed && data.approvals.jevAutoAllowed.count > 0)) && (
        <div className={styles.calmNotes}>
          {!!data.approvals.sandboxContained && data.approvals.sandboxContained > 0 && (
            <p className={styles.calmNote}>
              {t(
                data.approvals.windowsSandbox
                  ? "receipt.approvals.windowsSandboxContained"
                  : "receipt.approvals.sandboxContained",
                {
                  count: data.approvals.sandboxContained,
                },
              )}
            </p>
          )}
          {!!data.approvals.outsideReads && (
            <p className={styles.calmNote}>
              {t("receipt.approvals.outsideReads", { count: data.approvals.outsideReads })}
            </p>
          )}
          {data.approvals.sandboxUpgradeNotice && (
            <p className={styles.calmNote}>
              <span>{t("receipt.approvals.sandboxUpgradeNotice")}</span>{" "}
              <button
                type="button"
                className={styles.link}
                onClick={() => openSettings("permissions")}
              >
                {t("settings.permissions")}
              </button>
            </p>
          )}
          {data.approvals.nonCowWorkspace && (
            <p className={styles.calmNote}>{t("receipt.approvals.nonCowWorkspace")}</p>
          )}
          {!!data.approvals.userReferenced && data.approvals.userReferenced > 0 && (
            <p className={styles.calmNote}>{t("receipt.approvals.userReferenced")}</p>
          )}
          {data.approvals.jevAutoAllowed && data.approvals.jevAutoAllowed.count > 0 && (
            <JevAutoAllowNotice jevAutoAllowed={data.approvals.jevAutoAllowed} />
          )}
        </div>
      )}
      <div id={id} ref={detail} hidden={!open}>
        {open && (
          <div className={styles.questions}>
            <header className={styles.receiptMeta}>
              <OneLineText>
                {[
                  ...line
                    .filter((part) => ["outcome", "time"].includes(part.key))
                    .map((part) => part.text),
                  data.finishedAt &&
                    new Intl.DateTimeFormat(language, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }).format(new Date(data.finishedAt)),
                  origin,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </OneLineText>
              {data.cost && (
                <p>
                  {t("receipt.cost.active")} · {formatReceiptDuration(data.cost.activeMs, t)}
                </p>
              )}
              {data.trigger && (
                <p>{t("background.receiptTrigger", { id: data.backgroundCommandId ?? "" })}</p>
              )}
            </header>
            {questions.map(({ key, sections: ids }) => (
              <section key={key} className={styles.question}>
                <h4>{t(key)}</h4>
                {ids
                  .flatMap((sectionId) => sections.filter((section) => section.id === sectionId))
                  .map((section) => (
                    <dl key={section.id} className={styles.facts}>
                      {section.rows.length
                        ? section.rows.map((row) => {
                            const action = rowJumpAction(section.id, row);
                            return (
                              <div key={row.key}>
                                {row.label && <dt>{row.label}</dt>}
                                <dd className={row.code ? styles.code : undefined}>{row.value}</dd>
                                {row.filePath ? (
                                  <div className={styles.rowActions}>
                                    {changes && (
                                      <Button
                                        variant="ghost"
                                        onClick={() =>
                                          changes.open({ scope: "turn", runId, path: row.filePath })
                                        }
                                      >
                                        {t("changes.card.view")}
                                      </Button>
                                    )}
                                    <RevealFileButton
                                      className={styles.reveal}
                                      source={{ runId, path: row.filePath }}
                                    />
                                  </div>
                                ) : row.revealPath ? (
                                  <div className={styles.rowActions}>
                                    <RevealFileButton
                                      className={styles.reveal}
                                      source={{ runId, path: row.revealPath }}
                                      label={t("receipt.delivery.folder")}
                                    />
                                  </div>
                                ) : action ? (
                                  <div className={styles.rowActions}>
                                    <Button variant="ghost" onClick={action.onClick}>
                                      {action.label}
                                    </Button>
                                  </div>
                                ) : null}
                              </div>
                            );
                          })
                        : section.empty && (
                            <div>
                              <dd>{section.empty}</dd>
                            </div>
                          )}
                    </dl>
                  ))}
                {key === "receipt.question.asked" && approvalTrail.length > 0 && (
                  <ul className={styles.approvalTrail}>
                    {approvalTrail.map((approval) => (
                      <li key={approval.id}>
                        <span>
                          {approval.title} · {t(`approval.${approval.status}`)}
                        </span>
                        {approval.resolvedAt && (
                          <time dateTime={approval.resolvedAt}>
                            {new Intl.DateTimeFormat(language, { timeStyle: "short" }).format(
                              new Date(approval.resolvedAt),
                            )}
                          </time>
                        )}
                        {approval.remembered && <small>{t("receipt.rememberedAnswer")}</small>}
                        {steps && (
                          <Button
                            variant="ghost"
                            onClick={() => jumpToApproval(approval.toolCallId)}
                          >
                            {t("receipt.jumpApproval")}
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {key === "receipt.question.did" && steps}
                {key === "receipt.question.checked" && data.groupExecution && (
                  <GroupExecutionFact fact={data.groupExecution} />
                )}
                {key === "receipt.question.checked" &&
                  data.budgetRaise &&
                  highlight?.kind !== "budget" && <BudgetRaise receipt={data} reload={retry} />}
                {key === "receipt.question.cost" && agent && (
                  <p>{t("receipt.agentEvidence", { name: agent.name })}</p>
                )}
              </section>
            ))}
            <Button
              variant="ghost"
              onClick={() => openAudit(data.botId, data.groupId ?? undefined)}
            >
              {t("receipt.viewActivity")}
            </Button>
            <p className={styles.footnote}>{t("receipt.footnote")}</p>
            {canReturn && (
              <Button
                variant="secondary"
                className={styles.returnToReceipt}
                onClick={backToReceipt}
              >
                {t("receipt.backToReceipt")}
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  );
});

function JevAutoAllowNotice({
  jevAutoAllowed,
}: {
  jevAutoAllowed: NonNullable<Receipt["approvals"]["jevAutoAllowed"]>;
}) {
  const { peer } = useRpc();
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  const mute = async () => {
    if (!peer || request.current || !jevAutoAllowed.categories.length) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailed(false);
    try {
      for (const category of jevAutoAllowed.categories) {
        await peer.call(
          "judgment.muteAutoAllow",
          { category },
          { signal: controller.signal, timeoutMs: 15_000 },
        );
      }
      if (!controller.signal.aborted) setDone(true);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (request.current === controller) request.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return (
    <div className={styles.jevAutoAllow} role="status">
      <span>
        {t(
          jevAutoAllowed.count === 1
            ? "judgment.receipt.autoAllowed.one"
            : "judgment.receipt.autoAllowed",
          { count: jevAutoAllowed.count },
        )}
      </span>
      {jevAutoAllowed.categories.length > 0 &&
        (done ? (
          <span className={styles.muted}>{t("judgment.receipt.askNextTimeDone")}</span>
        ) : (
          <Button
            type="button"
            variant="ghost"
            loading={busy}
            disabled={!peer || busy}
            onClick={() => void mute()}
          >
            {t("judgment.receipt.askNextTime")}
          </Button>
        ))}
      {failed && (
        <span role="alert" className={styles.danger}>
          {t("judgment.failed")}
        </span>
      )}
    </div>
  );
}

/**
 * 「预算用完 · 加预算继续」 under a workflow run stopped at its cost cap. One click resumes the
 * same run on the same ledger with the cap raised; the brain re-checks everything it shows here.
 */
export function BudgetRaise({
  receipt,
  reload,
  compact = false,
}: {
  receipt: Receipt;
  reload(): void;
  /** In a summary row whose chip already says 预算用完 · 上限: only the action (or why not). */
  compact?: boolean;
}) {
  const { peer } = useRpc();
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  const line = receiptBudgetRaise(receipt, t);
  if (!line) return null;
  const raise = async () => {
    if (!peer || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailed(false);
    try {
      await peer.call(
        "runs.resume",
        {
          botId: receipt.botId,
          conversationId: receipt.conversationId,
          runId: receipt.runId,
          raiseBudget: true,
          origin: "user",
        },
        { signal: controller.signal, timeoutMs: 30_000 },
      );
      if (!controller.signal.aborted) reload();
    } catch {
      // The brain names the reason in its error code; the card only offers another try.
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (request.current === controller) request.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return (
    <div className={compact ? styles.budgetInline : styles.budget}>
      {!compact && <span className={styles.warn}>{line.text}</span>}
      {line.action ? (
        <Button
          type="button"
          variant={compact ? "primary" : "secondary"}
          className={compact ? styles.budgetAction : undefined}
          loading={busy}
          onClick={() => void raise()}
        >
          {line.action}
        </Button>
      ) : (
        <span className={styles.muted}>{line.note}</span>
      )}
      {failed && (
        <span role="alert" className={styles.danger}>
          {t("receipt.budgetRaise.error")}
        </span>
      )}
    </div>
  );
}
