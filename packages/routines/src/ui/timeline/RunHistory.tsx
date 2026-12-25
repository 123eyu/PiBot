import { routineCheckWeeklySavingsLine } from "@pibot/client-core";
import {
  AgentErrorCodeSchema,
  type MethodResults,
  type RoutineCheckSummary,
} from "@pibot/protocol";
import {
  ModelErrorText,
  type Peer,
  useMissingModel,
  useNavigation,
  useRpc,
  useSettings,
} from "@pibot/renderer-kit";
import { Button, type DotState, Icon, OneLineText, StatusDot } from "@pibot/ui";
import { useCallback, useEffect, useState } from "react";
import { routineTime } from "../format-time.ts";
import { usePages } from "../page/paging.ts";
import { routineRunTarget } from "../shell/locate.ts";
import { useRoutinesPorts } from "../shell/ports.tsx";
import { useRoutineAction, useRoutineRefresh } from "../shell/remote.ts";
import styles from "../shell/routines.module.css";
import { routineSummary } from "../shell/summary.ts";
import { BlockedStepsList } from "./BlockedStepsList.tsx";
import { FirstRunPromotion } from "./FirstRunPromotion.tsx";
import { RunLedger } from "./RunLedger.tsx";

export type RunView = MethodResults["routines.trialResult"];
export const activeRun = (run: RunView) =>
  run.status === "running" || run.status === "waiting" || run.status === "scheduled";
/** A stopped scheduled run can be continued by hand (never automatically). */
const resumable = (run: RunView) =>
  !!run.routineId && ["failed", "timeout", "cancelled"].includes(run.status);
export function runFailureKey(code: string) {
  if (code === "routine_preauth_reauthorization_required")
    return "routines.reauthorizationRequired" as const;
  if (code === "model_not_configured") return "errors.no_model" as const;
  if (code === "missed_too_old") return "routines.missedTooOld" as const;
  const parsed = AgentErrorCodeSchema.safeParse(code);
  return parsed.success ? (`errors.${parsed.data}` as const) : ("routines.failed" as const);
}
function runDot(status: RunView["status"]): DotState {
  if (status === "running") return "running";
  if (status === "done") return "done";
  if (status === "failed" || status === "timeout") return "failed";
  if (status === "waiting") return "waiting";
  if (status === "scheduled") return "queued";
  return "stopped";
}
/** Local calendar date (`YYYY-MM-DD`) matching `periodKey`'s daily format, to omit duplicate dates. */
function localIsoDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
function formatCompactDuration(ms: number, t: ReturnType<typeof useSettings>["t"]): string | null {
  const sec = Math.floor(ms / 1000);
  if (sec <= 0) return null;
  if (sec < 60) return t("routines.duration.seconds", { seconds: sec });
  const minutes = Math.floor(sec / 60);
  const seconds = sec % 60;
  return seconds > 0
    ? t("routines.duration.minutesSeconds", { minutes, seconds })
    : t("routines.duration.minutes", { minutes });
}

export function RunRow({
  run,
  defaultExpanded = false,
  onChanged,
}: {
  run: RunView;
  defaultExpanded?: boolean;
  onChanged?(): void;
}) {
  const { t, language } = useSettings();
  const { peer } = useRpc();
  const { navigate, closeSettings, openSettings, openBotPanel } = useNavigation();
  const noModel = run.errorCode === "model_not_configured" || run.errorCode === "no_model";
  // Read only once the row is open, where the button is.
  const [expanded, setExpanded] = useState(defaultExpanded);
  const goneModel = useMissingModel(noModel && expanded, [run.botId]);
  const action = useRoutineAction();
  const { RunReceipt } = useRoutinesPorts();
  const [copied, setCopied] = useState(false);

  const conversationId = run.conversationId;
  const executionId = run.runId;
  const formattedTime = routineTime(run.scheduledFor, language);
  // Daily period keys (`YYYY-MM-DD`) duplicate the date already shown in `formattedTime`;
  // keep periodKey only when it adds information (weekly/monthly periods or another zone's date).
  const showPeriod = !!run.periodKey && run.periodKey !== localIsoDate(run.scheduledFor);
  const duration = formatCompactDuration(run.activeMs, t);
  const summaryText = run.summary ? routineSummary(run.summary) : "";

  const copySummary = () => {
    if (!summaryText) return;
    void navigator.clipboard?.writeText(summaryText).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {
        // Clipboard may be unavailable in restricted contexts; ignore safely.
      },
    );
  };

  return (
    <div className={styles.runRowItem}>
      <button
        type="button"
        className={styles.runRowHeader}
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <StatusDot state={runDot(run.status)} />
        <div className={styles.runRowMain}>
          <div className={styles.runRowTitleLine}>
            <time dateTime={run.scheduledFor} title={formattedTime}>
              <strong>{formattedTime}</strong>
            </time>
            <span className={styles.runRowStatus}>
              · {t(`routines.status.${run.status}`)}
              {run.reason === "webhook" ? ` · ${t("routines.reason.webhook")}` : ""}
              {run.reason === "catchup" ? ` · ${t("routines.reason.catchup")}` : ""}
              {run.resumeOf ? ` · ${t("routines.resumeRun.tag")}` : ""}
              {showPeriod ? ` · ${run.periodKey}` : ""}
            </span>
          </div>
          {summaryText && !expanded && <p className={styles.runRowSnippet}>{summaryText}</p>}
          {run.errorCode && (
            <p className={styles.error}>
              <ModelErrorText textKey={runFailureKey(run.errorCode)} botId={run.botId} />
            </p>
          )}
        </div>
        {duration && <span className={styles.runRowMeta}>{duration}</span>}
        <Icon
          name="chevron"
          size={13}
          className={styles.runRowChevron}
          style={{ transform: expanded ? "rotate(180deg)" : undefined }}
        />
      </button>

      {expanded && (
        <div className={styles.runRowDetail}>
          {summaryText && <div className={styles.runRowSummaryBox}>{summaryText}</div>}
          {run.blockedSteps && run.blockedSteps.length > 0 && (
            <BlockedStepsList
              routineRunId={run.id}
              steps={run.blockedSteps}
              onChanged={onChanged}
            />
          )}
          {run.isFirstRun && !run.trialPromotedAt && !activeRun(run) && run.routineId && (
            <FirstRunPromotion routineRunId={run.id} onChanged={onChanged} />
          )}
          {!activeRun(run) && run.runId && <RunReceipt runId={run.runId} />}
          <div className={styles.runRowActions}>
            {noModel && (
              <Button
                variant="ghost"
                onClick={() =>
                  goneModel ? openBotPanel(run.botId, "details") : openSettings("models")
                }
              >
                {t(goneModel ? "chat.chooseModel" : "chat.configureModel")}
              </Button>
            )}
            {run.conversationId && (
              <Button
                variant="secondary"
                disabled={action.disabled}
                onClick={() => {
                  if (peer && conversationId)
                    void action
                      .run((signal) => routineRunTarget(peer, run, signal))
                      .then((view) => {
                        if (view) {
                          closeSettings();
                          navigate(view);
                        }
                      });
                }}
              >
                <OneLineText>{t("routines.openTopic")}</OneLineText>
                <Icon name="chevronRight" size={13} />
              </Button>
            )}
            {summaryText && (
              <Button variant="ghost" onClick={copySummary}>
                <OneLineText>
                  {t(copied ? "routines.detail.copiedResult" : "routines.detail.copyResult")}
                </OneLineText>
              </Button>
            )}
            {activeRun(run) && (
              <Button
                variant="secondary"
                disabled={action.disabled || !run.runId}
                onClick={() => {
                  if (peer && executionId)
                    void action.run(() => peer.call("chat.abort", { runId: executionId }));
                }}
              >
                {t("routines.stop")}
              </Button>
            )}
            {resumable(run) && (
              <Button
                variant="secondary"
                disabled={action.disabled}
                onClick={() => {
                  if (peer) void action.run(() => peer.call("routines.resumeRun", { id: run.id }));
                }}
              >
                {t("routines.resumeRun")}
              </Button>
            )}
          </div>
          {run.reason !== "trial" && <RunLedger id={run.id} botId={run.botId} />}
          {action.error && (
            <p className={styles.error} role="alert">
              {t(action.error)}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function isNoChangeRun(run: RunView): boolean {
  if (run.errorCode || run.attentionReason || run.blockedSteps?.length || run.isFirstRun) {
    return false;
  }
  return run.status === "done" && !run.runId && !run.conversationId;
}

type HistoryEntry =
  | { kind: "single"; run: RunView }
  | { kind: "noChangeGroup"; key: string; runs: RunView[] };

function groupHistoryRows(rows: RunView[]): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  let quietRunBatch: RunView[] = [];
  const flush = () => {
    if (quietRunBatch.length === 0) return;
    if (quietRunBatch.length === 1 && quietRunBatch[0]) {
      entries.push({ kind: "single", run: quietRunBatch[0] });
    } else if (quietRunBatch[0]) {
      entries.push({
        kind: "noChangeGroup",
        key: `no-change:${quietRunBatch[0].id}:${quietRunBatch.length}`,
        runs: quietRunBatch,
      });
    }
    quietRunBatch = [];
  };
  for (const run of rows) {
    if (isNoChangeRun(run)) {
      quietRunBatch.push(run);
    } else {
      flush();
      entries.push({ kind: "single", run });
    }
  }
  flush();
  return entries;
}

function NoChangeGroupRow({ runs, onChanged }: { runs: RunView[]; onChanged?(): void }) {
  const { t, language } = useSettings();
  const [expanded, setExpanded] = useState(false);
  const newest = runs[0];
  const oldest = runs.at(-1);
  const rangeLabel =
    newest && oldest
      ? `${routineTime(oldest.scheduledFor, language)} – ${routineTime(newest.scheduledFor, language)}`
      : "";
  return (
    <div className={styles.runRowItem}>
      <button
        type="button"
        className={styles.runRowHeader}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <StatusDot state="done" />
        <div className={styles.runRowMain}>
          <div className={styles.runRowTitleLine}>
            <strong>{t("routines.detail.noChangeMerged", { count: runs.length })}</strong>
          </div>
          {rangeLabel && <p className={styles.runRowSnippet}>{rangeLabel}</p>}
        </div>
        <Icon
          name="chevron"
          size={13}
          className={styles.runRowChevron}
          style={{ transform: expanded ? "rotate(180deg)" : undefined }}
        />
      </button>
      {expanded && (
        <div className={styles.noChangeGroupList}>
          {runs.map((run) => (
            <RunRow key={run.id} run={run} onChanged={onChanged} />
          ))}
        </div>
      )}
    </div>
  );
}

export function RunHistory({
  routineId,
  botId,
  checkSummary,
  compact = false,
  onLastRunAt,
}: {
  routineId: string;
  botId: string;
  checkSummary?: RoutineCheckSummary | null;
  compact?: boolean;
  onLastRunAt?(timestamp: string | null): void;
}) {
  const { t } = useSettings();
  const [showAll, setShowAll] = useState(!compact);
  const load = useCallback(
    async (peer: Peer, before?: string) => {
      const rows = await peer.call("routines.runs", { id: routineId, before, limit: 50 });
      if (rows.some((r) => r.routineId !== routineId)) throw new Error("Run ownership mismatch");
      return rows;
    },
    [routineId],
  );
  const page = usePages(load);
  useRoutineRefresh(page.refresh, botId, { routineId });
  useEffect(() => {
    if (!onLastRunAt || page.loading || page.error) return;
    const latest = page.rows[0];
    onLastRunAt(latest ? (latest.finishedAt ?? latest.scheduledFor) : null);
  }, [onLastRunAt, page.loading, page.error, page.rows]);

  const groupedEntries = groupHistoryRows(page.rows);
  const visibleEntries = showAll ? groupedEntries : groupedEntries.slice(0, 4);
  const hiddenCount = Math.max(0, groupedEntries.length - visibleEntries.length);
  const savingsLine = checkSummary ? routineCheckWeeklySavingsLine(checkSummary, t) : null;

  return (
    <section className={styles.runHistorySection}>
      <div className={styles.runHistoryHead}>
        <h3>{t("routines.detail.recentRuns")}</h3>
        <span className={styles.note}>{t("routines.detail.recentRunsHint")}</span>
      </div>
      {visibleEntries.length > 0 && (
        <div className={styles.runListCard}>
          {visibleEntries.map((entry) =>
            entry.kind === "noChangeGroup" ? (
              <NoChangeGroupRow key={entry.key} runs={entry.runs} onChanged={page.refresh} />
            ) : (
              <RunRow key={entry.run.id} run={entry.run} onChanged={page.refresh} />
            ),
          )}
        </div>
      )}
      {!page.loading && !page.error && !page.rows.length && (
        <p className={styles.note}>{t("routines.none")}</p>
      )}
      {page.loading && <p role="status">{t("common.loading")}</p>}
      {page.error && (
        <p role="alert" className={styles.error}>
          {t(page.error)} <Button onClick={page.refresh}>{t("common.retry")}</Button>
        </p>
      )}
      {hiddenCount > 0 && (
        <button type="button" className={styles.viewAllRunsBtn} onClick={() => setShowAll(true)}>
          {t("routines.detail.viewAllRuns", { count: page.rows.length })}
        </button>
      )}
      {showAll && compact && groupedEntries.length > 4 && (
        <button type="button" className={styles.viewAllRunsBtn} onClick={() => setShowAll(false)}>
          {t("routines.detail.showLessRuns")}
        </button>
      )}
      {showAll && page.more && (
        <Button variant="secondary" disabled={page.loading} onClick={() => void page.next()}>
          {t("routines.more")}
        </Button>
      )}
      {savingsLine && <p className={styles.weeklySavingsLine}>{savingsLine}</p>}
    </section>
  );
}
