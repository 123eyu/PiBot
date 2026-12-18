import { auditCutoff, auditDays, auditResult, auditSummary } from "@pibot/client-core";
import type { AuditEntry } from "@pibot/protocol";
import { useNavigation, useRpc, useSettings, useWorkspace } from "@pibot/renderer-kit";
import { Button, Icon, IconTile } from "@pibot/ui";
import { useEffect, useMemo, useState } from "react";
import styles from "./inbox.module.css";

type HandledFilter = "all" | "allowed" | "denied" | "expired" | "login";

function handledKind(entry: AuditEntry): Exclude<HandledFilter, "all"> | null {
  if (entry.kind === "approval.resolved") {
    const decision = entry.detail.decision;
    if (decision === "deny") return "denied";
    if (decision === "allow") return "allowed";
    if (
      entry.detail.reasonCode === "expired" ||
      entry.detail.reasonCode === "timeout" ||
      entry.detail.reasonCode === "cancelled"
    ) {
      return "expired";
    }
    return "allowed";
  }
  if (entry.kind === "oauth.changed" || entry.kind === "connector.changed") {
    return "login";
  }
  return null;
}

export function InboxHandledHistory({ back }: { back(): void }) {
  const { peer } = useRpc();
  const { t, language } = useSettings();
  const { navigate, openPage, openBotPermissions } = useNavigation();
  const workspace = useWorkspace();
  const [filter, setFilter] = useState<HandledFilter>("all");
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!peer) {
      setLoading(false);
      return;
    }
    const abort = new AbortController();
    setLoading(true);
    setError(false);
    const from = auditCutoff("7", new Date());
    void peer
      .call("audit.list", { limit: 100 }, { signal: abort.signal, timeoutMs: 15_000 })
      .then(
        (rows) => {
          if (abort.signal.aborted) return;
          setEntries(
            rows.filter((entry) => (!from || entry.at >= from) && handledKind(entry) !== null),
          );
        },
        () => {
          if (!abort.signal.aborted) setError(true);
        },
      )
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [peer]);

  const bots = useMemo(() => new Map(workspace.bots.map((bot) => [bot.id, bot])), [workspace.bots]);
  const counts = useMemo(() => {
    const out = { all: 0, allowed: 0, denied: 0, expired: 0, login: 0 };
    for (const entry of entries) {
      const kind = handledKind(entry);
      if (!kind) continue;
      out.all++;
      out[kind]++;
    }
    return out;
  }, [entries]);

  const filtered = useMemo(
    () => (filter === "all" ? entries : entries.filter((entry) => handledKind(entry) === filter)),
    [entries, filter],
  );
  const days = useMemo(
    () =>
      auditDays(
        filtered.map((entry) => ({ type: "audit" as const, id: entry.id, at: entry.at, entry })),
        language,
        t,
      ),
    [filtered, language, t],
  );

  const filterDefs: readonly { id: HandledFilter; label: string }[] = [
    { id: "all", label: t("workspace.inboxHandledAll") },
    { id: "allowed", label: t("workspace.inboxHandledAllowed") },
    { id: "denied", label: t("workspace.inboxHandledDenied") },
    { id: "expired", label: t("workspace.inboxHandledExpired") },
    { id: "login", label: t("workspace.inboxHandledLogin") },
  ];

  return (
    <div className={styles.handledWrap}>
      <div className={styles.handledHead}>
        <button type="button" className={styles.backLink} onClick={back}>
          <Icon name="back" size={14} />
          {t("workspace.inboxHandledBack")}
        </button>
        <h2 className={styles.handledTitle}>{t("workspace.inboxHandledTitle")}</h2>
        <div
          className={styles.handledFilters}
          role="tablist"
          aria-label={t("workspace.inboxHandledTitle")}
        >
          {filterDefs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={filter === item.id}
              className={styles.handledPill}
              onClick={() => setFilter(item.id)}
            >
              {item.label} {counts[item.id]}
            </button>
          ))}
        </div>
      </div>

      {loading && (
        <p className={styles.status} role="status">
          {t("common.loading")}
        </p>
      )}
      {error && (
        <p className={styles.banner} role="alert">
          {t("workspace.unavailable")}
        </p>
      )}
      {!loading && !error && !days.length && (
        <div className={styles.empty}>
          <IconTile icon="check" tone="neutral" size="lg" className={styles.emptyMark} />
          <strong>{t("workspace.inboxHandledEmpty")}</strong>
        </div>
      )}

      {days.map(([day, group]) => (
        <section key={day} className={styles.handledDay} aria-label={group.label}>
          <h3>{group.label}</h3>
          <div className={styles.handledCard}>
            {group.entries.map((row) => {
              const entry = row.entry;
              const bot = bots.get(entry.botId);
              const kind = handledKind(entry);
              const title = auditSummary(entry, t, { botName: bot?.name });
              const result = auditResult(entry, t);
              const time = new Date(entry.at).toLocaleTimeString(language, {
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
              });
              const canRevoke =
                kind === "allowed" &&
                entry.detail.remember === true &&
                Boolean(bot && !bot.archivedAt);
              const canAskAgain =
                kind === "expired" &&
                Boolean(entry.detail.groupId || (bot && !bot.archivedAt) || entry.detail.routineId);
              const askAgain = () => {
                if (entry.detail.groupId) {
                  navigate({ name: "chat", groupId: entry.detail.groupId });
                } else if (bot && !bot.archivedAt) {
                  navigate({ name: "chat", botId: bot.id });
                } else if (entry.detail.routineId) {
                  openPage("routines");
                }
              };
              const icon =
                kind === "denied"
                  ? "close"
                  : kind === "expired"
                    ? "clock"
                    : kind === "login"
                      ? "globe"
                      : "check";
              const tone =
                kind === "denied"
                  ? "red"
                  : kind === "expired"
                    ? "amber"
                    : kind === "login"
                      ? "blue"
                      : "green";
              return (
                <div key={entry.id} className={styles.handledRow}>
                  <IconTile icon={icon} tone={tone} size="sm" />
                  <div className={styles.handledText}>
                    <strong>{title}</strong>
                    <span className={styles.source}>
                      {[bot?.name, result.text].filter(Boolean).join(" · ")}
                      {canRevoke && bot && (
                        <>
                          {" · "}
                          <button
                            type="button"
                            className={styles.inlineLink}
                            onClick={() => openBotPermissions(bot.id)}
                          >
                            {t("workspace.inboxHandledRevoke")}
                          </button>
                        </>
                      )}
                      {canAskAgain && (
                        <>
                          {" · "}
                          <button type="button" className={styles.inlineLink} onClick={askAgain}>
                            {t("workspace.inboxHandledAskAgain")}
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                  <time className={styles.handledTime} dateTime={entry.at}>
                    {time}
                  </time>
                </div>
              );
            })}
          </div>
        </section>
      ))}

      <p className={styles.handledFooter}>
        {t("workspace.inboxHandledFooter")}{" "}
        <Button variant="ghost" className={styles.inlineLink} onClick={() => openPage("audit")}>
          {t("workspace.auditShort")}
        </Button>{" "}
        {t("workspace.inboxHandledFooterTail")}
      </p>
    </div>
  );
}
