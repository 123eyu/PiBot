import {
  auditFactRows,
  auditGroup,
  auditResult,
  auditSummary,
  routineRunName,
  routineRunStatus,
  runOriginFacts,
  safeAuditText,
  storedRunOrigin,
} from "@pibot/client-core";
import type { AuditEntry, Bot, RoutineHistoryView } from "@pibot/protocol";
import { useAction, useNavigation, useRpc, useSettings } from "@pibot/renderer-kit";
import { routineSummary } from "@pibot/routines/ui";
import { Button, CloseButton, Icon, IconTile } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import { useRunReceipt } from "../receipt/receipt-store.ts";
import { useLog } from "../run-log/use-log.ts";
import styles from "./audit.module.css";
import { locateAuditConversation } from "./links.ts";
import { activityMark } from "./marks.ts";
import { locateRoutineRun } from "./run-navigation.ts";

export type DrawerTarget =
  | {
      kind: "audit";
      entry: AuditEntry;
      source?: AuditEntry;
      bot?: Bot;
    }
  | {
      kind: "routine-run";
      run: RoutineHistoryView;
    };

function DrawerLogOutput({
  runId,
  toolCallId,
  revealKey,
}: {
  runId: string;
  toolCallId?: string;
  revealKey: "log.reveal.mac" | "log.reveal.win" | "log.reveal.linux";
}) {
  const { peer } = useRpc();
  const { t } = useSettings();
  const log = useLog(peer, runId, toolCallId);
  const [copied, setCopied] = useState(false);

  const lines = log.text ? log.text.split(/\r?\n/u).length : 0;

  const copyOutput = () => {
    if (!log.text) return;
    void navigator.clipboard?.writeText(log.text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {
        // Ignore clipboard failure in restricted contexts.
      },
    );
  };

  const reveal = () => {
    if (!peer) return;
    void peer
      .call("runs.revealLog", {
        runId,
        ...(toolCallId ? { toolCallId } : {}),
      })
      .catch(() => {
        // Reveal is optional on headless/unsupported platforms.
      });
  };

  return (
    <section className={styles.drawerSection}>
      <div className={styles.drawerSectionHead}>
        <h3>
          {lines > 0
            ? t("activity.drawerOutputLines", { count: lines })
            : t("activity.drawerOutput")}
        </h3>
        <div className={styles.drawerSectionActions}>
          {log.text && (
            <button type="button" className={styles.drawerTextBtn} onClick={copyOutput}>
              {t(copied ? "activity.drawerCopied" : "activity.drawerCopy")}
            </button>
          )}
          <button type="button" className={styles.drawerTextBtn} onClick={reveal}>
            {t(revealKey)}
          </button>
        </div>
      </div>
      {log.loading && !log.text ? (
        <p className={styles.note} role="status">
          {t("common.loading")}
        </p>
      ) : log.text ? (
        <pre className={styles.drawerOutputBox}>{log.text}</pre>
      ) : (
        <p className={styles.note}>{t("activity.drawerNoOutput")}</p>
      )}
      {log.next !== null && !log.loading && (
        <Button variant="ghost" onClick={() => void log.load()}>
          {t("activity.more")}
        </Button>
      )}
    </section>
  );
}

export function AuditDetailDrawer({ target, close }: { target: DrawerTarget; close(): void }) {
  const { peer } = useRpc();
  const { t, language } = useSettings();
  const { navigate } = useNavigation();
  const task = useAction();
  const [copiedCmd, setCopiedCmd] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const opener = document.activeElement;
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  const revealKey =
    window.pibot?.platform === "darwin"
      ? ("log.reveal.mac" as const)
      : window.pibot?.platform === "win32"
        ? ("log.reveal.win" as const)
        : ("log.reveal.linux" as const);

  const runId =
    target.kind === "audit" ? (target.entry.runId ?? undefined) : (target.run.runId ?? undefined);
  const receipt = useRunReceipt(peer, runId).data;

  let title = "";
  let mark = activityMark("all");
  let resultText = "";
  let resultTone: string | undefined;
  let commandText: string | undefined;
  let toolCallId: string | undefined;
  let facts: { label: string; value: string }[] = [];
  let canOpenChat = false;

  if (target.kind === "audit") {
    const detail = { ...target.source?.detail, ...target.entry.detail };
    const enriched = { ...target.entry, detail };
    const botName = target.bot?.name ?? t("audit.actor.deletedBot");
    const group = auditGroup(target.entry);
    mark = activityMark(group);
    title = auditSummary(enriched, t, { source: target.source, botName });
    const res = auditResult(target.entry, t);
    resultText = res.text;
    resultTone = res.tone;
    toolCallId = detail.toolCallId;
    if (target.entry.kind === "exec.finished" || group === "run") {
      commandText = title;
    }
    const rawFacts = [
      ...runOriginFacts(
        {
          origin: storedRunOrigin(target.entry.detail, target.entry.detail.originDeviceName),
          runnerDevice: receipt?.runnerDevice,
        },
        t,
      ),
      ...auditFactRows(enriched, t, botName),
    ];
    facts = [...new Map(rawFacts.map((f) => [`${f.label}:${f.value}`, f])).values()];
    canOpenChat = Boolean(target.entry.runId);
  } else {
    const run = target.run;
    mark = activityMark("scheduling");
    title = routineRunName(run, t);
    const res = routineRunStatus(run, t);
    resultText = res.text;
    resultTone = res.tone;
    const formatDate = (value: string | null) =>
      value ? new Date(value).toLocaleString(language) : t("activity.routineNotStarted");
    const rawFacts: { label: string; value: string }[] = [
      ...runOriginFacts(receipt ?? {}, t),
      {
        label: t("audit.bot"),
        value: safeAuditText(run.bot?.name ?? "", 200) || t("activity.routineBotMissing"),
      },
      { label: t("activity.routineReason"), value: t(`routines.reason.${run.reason}`) },
      { label: t("activity.routineStarted"), value: formatDate(run.startedAt ?? run.createdAt) },
      ...(run.finishedAt
        ? [{ label: t("activity.routineFinished"), value: formatDate(run.finishedAt) }]
        : []),
      ...(run.activeMs > 0
        ? [
            {
              label: t("activity.routineActive"),
              value: t("activity.routineSeconds", { seconds: (run.activeMs / 1000).toFixed(1) }),
            },
          ]
        : []),
    ];
    facts = [...new Map(rawFacts.map((f) => [`${f.label}:${f.value}`, f])).values()];
    commandText = run.summary ? safeAuditText(routineSummary(run.summary), 2000) : undefined;
    canOpenChat = Boolean(
      run.conversationId &&
        run.triggerMessageId &&
        (run.reason === "trial" || (run.routineId && run.taskName && !run.taskDeleted)),
    );
  }

  const openChat = () => {
    if (!peer || !canOpenChat) return;
    void task
      .run(
        async (signal) => {
          const bounded = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
          return target.kind === "audit"
            ? locateAuditConversation(peer, target.entry, bounded)
            : locateRoutineRun(peer, target.run, bounded);
        },
        () => "activity.chatUnavailable",
      )
      .then((view) => {
        if (view) navigate(view);
      });
  };

  const copyCommand = () => {
    if (!commandText) return;
    void navigator.clipboard?.writeText(commandText).then(
      () => {
        setCopiedCmd(true);
        setTimeout(() => setCopiedCmd(false), 1500);
      },
      () => {
        // Ignore clipboard failure in restricted contexts.
      },
    );
  };

  return (
    <aside className={styles.drawer} aria-label={t("activity.drawerTitle")}>
      <header className={styles.drawerHeader}>
        <IconTile icon={mark.icon} tone={mark.tone} size="sm" />
        <h2 className={styles.drawerTitle} title={title}>
          {title}
        </h2>
        <CloseButton ref={closeRef} label={t("workspace.close")} onClick={close} />
      </header>

      <div className={styles.drawerBody}>
        <dl className={styles.drawerFacts}>
          {resultText && (
            <div>
              <dt>{t("activity.drawerResult")}</dt>
              <dd>
                <span className={styles.result} data-tone={resultTone}>
                  {resultText}
                </span>
              </dd>
            </div>
          )}
          {facts.map((fact) => (
            <div key={`${fact.label}:${fact.value}`}>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>

        {commandText && (
          <section className={styles.drawerSection}>
            <div className={styles.drawerSectionHead}>
              <h3>{t("activity.drawerCommand")}</h3>
              <button type="button" className={styles.drawerTextBtn} onClick={copyCommand}>
                {t(copiedCmd ? "activity.drawerCopied" : "activity.drawerCopy")}
              </button>
            </div>
            <pre className={styles.drawerCodeBox}>{commandText}</pre>
          </section>
        )}

        {runId && <DrawerLogOutput runId={runId} toolCallId={toolCallId} revealKey={revealKey} />}

        {task.error && (
          <p className={styles.danger} role="alert">
            {t(task.error)}
          </p>
        )}
      </div>

      <footer className={styles.drawerFooter}>
        {canOpenChat ? (
          <Button variant="secondary" disabled={task.busy} onClick={openChat}>
            {t("activity.drawerBackToMessage")} <Icon name="chevronRight" size={13} />
          </Button>
        ) : (
          <span />
        )}
        <span className={styles.note}>{t("activity.drawerLocalOnly")}</span>
      </footer>
    </aside>
  );
}
