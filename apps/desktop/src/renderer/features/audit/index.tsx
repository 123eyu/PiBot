import {
  type AuditFilter,
  type AuditRange,
  auditCutoff,
  auditDays,
  auditGroup,
  auditResult,
  auditSummary,
  collapseRepeats,
  isSystemAudit,
  routineRunName,
  safeAuditText,
  withBotContactName,
} from "@pibot/client-core";
import { ComputerStepsLog } from "@pibot/computer-use/ui";
import type { AuditEntry } from "@pibot/protocol";
import { AppSelect, useNavigation, useSettings, useWorkspace } from "@pibot/renderer-kit";
import { Button, Icon, IconTile, OneLineText, PageHeading, pageTone } from "@pibot/ui";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ActivityRow } from "./ActivityRow.tsx";
import { AuditDetailDrawer, type DrawerTarget } from "./AuditDetailDrawer.tsx";
import type { ActivityEntry } from "./activity.ts";
import styles from "./audit.module.css";
import { BackgroundServicesLog } from "./background/BackgroundServicesLog.tsx";
import { activityMark } from "./marks.ts";
import { commandKey } from "./pager.ts";
import {
  type ActivityType,
  activityTypes,
  isActivityType,
  isBlockedActivity,
  readActivityType,
  saveActivityType,
} from "./type-filter.ts";
import { useAuditBots } from "./use-bots.ts";
import { useActivityCounts } from "./use-counts.ts";
import { useActivityRecords } from "./use-records.ts";

const QUICK_TYPES: readonly ActivityType[] = [
  "all",
  "blocked",
  "approval",
  "run",
  "send",
  "todo",
  "scheduling",
];

function repeatKey(
  entry: ActivityEntry,
  t: Parameters<typeof auditResult>[1],
  sources: Map<string, AuditEntry>,
  botNameOf: (botId: string) => string | undefined,
) {
  if (entry.type !== "audit") return undefined;
  const record = withBotContactName(entry.entry, botNameOf);
  if (record.kind === "tool.journal.replay_blocked")
    return JSON.stringify([record.kind, record.botId, record.detail.reasonCode ?? null]);
  const result = auditResult(record, t);
  const todoAction =
    record.kind === "personal_todo.changed" ? (record.detail.reasonCode ?? null) : null;
  return JSON.stringify([
    auditGroup(record),
    auditSummary(record, t, { source: sources.get(commandKey(record)) }),
    record.botId,
    isSystemAudit(record),
    result.text,
    result.tone,
    todoAction,
  ]);
}

function matchesSearch(
  entry: ActivityEntry,
  query: string,
  t: Parameters<typeof auditResult>[1],
  sources: Map<string, AuditEntry>,
  botNameOf: (botId: string) => string | undefined,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const botName = (botNameOf(entry.botId) ?? "").toLowerCase();
  if (botName.includes(needle)) return true;
  if (entry.type === "routine-run") {
    return (
      routineRunName(entry.run, t).toLowerCase().includes(needle) ||
      (entry.run.summary ?? "").toLowerCase().includes(needle)
    );
  }
  const record = withBotContactName(entry.entry, botNameOf);
  const summary = auditSummary(record, t, {
    source: sources.get(commandKey(record)),
    botName,
  }).toLowerCase();
  if (summary.includes(needle)) return true;
  const target = (record.detail.target ?? "").toLowerCase();
  if (target.includes(needle)) return true;
  const programs = (record.detail.programs ?? []).join(" ").toLowerCase();
  return programs.includes(needle);
}

export function AuditLog({
  initialBotId = "",
  groupId,
}: {
  initialBotId?: string;
  groupId?: string;
}) {
  const { t, language } = useSettings();
  const { settingsOverlay } = useNavigation();
  const workspace = useWorkspace();
  const directory = useAuditBots();
  const [botId, setBotId] = useState(initialBotId);
  const [range, setRange] = useState<AuditRange>("7");
  const [type, setType] = useState(readActivityType);
  const [search, setSearch] = useState("");
  const sourceTab = type === "computer" || type === "background" ? type : undefined;
  const filter: AuditFilter = sourceTab || type === "blocked" ? "all" : (type as AuditFilter);
  const [exportState, setExportState] = useState<"idle" | "busy" | "saved" | "failed">("idle");

  const choose = (value: string) => {
    if (!isActivityType(value)) return;
    setType(value);
    saveActivityType(value);
    setOpen(undefined);
    setDrawer(undefined);
  };

  const [showInternal, setShowInternal] = useState(false);
  const [open, setOpen] = useState<string>();
  const [drawer, setDrawer] = useState<{ id: string; target: DrawerTarget }>();
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const toggleUnfolded = (id: string) =>
    setUnfolded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const heading = useRef<HTMLHeadingElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const list = useActivityRecords(
    botId,
    filter,
    range,
    showInternal,
    50,
    !groupId && type !== "blocked",
    groupId,
    !sourceTab,
  );
  const counts = useActivityCounts(botId, groupId, range, showInternal, list.day);
  const from = auditCutoff(range, new Date(list.day));

  const bots = useMemo(
    () => new Map([...directory.bots, ...workspace.bots].map((bot) => [bot.id, bot])),
    [workspace.bots, directory.bots],
  );
  const botNameOf = useCallback((id: string) => bots.get(id)?.name, [bots]);

  useLayoutEffect(() => {
    const opener = document.activeElement;
    heading.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
      else
        document.querySelector<HTMLElement>("[data-audit-trigger]")?.focus({ preventScroll: true });
    };
  }, []);

  const settingsOpen = useRef(false);
  useEffect(() => {
    if (settingsOpen.current && !settingsOverlay) {
      void list.refresh();
      counts.refresh();
    }
    settingsOpen.current = !!settingsOverlay;
  }, [settingsOverlay, list.refresh, counts.refresh]);

  // Auto-load earlier pages when scrolling to the bottom sentinel.
  useEffect(() => {
    if (sourceTab || !list.more || list.loading) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void list.load();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [sourceTab, list.more, list.loading, list.load]);

  const observedNames = new Map(
    list.entries.flatMap((entry) =>
      entry.type === "routine-run" && entry.run.bot
        ? [[entry.botId, entry.run.bot.name] as const]
        : [],
    ),
  );
  const botOptions = [
    { value: "", label: t("audit.allBots") },
    ...[...bots.values()].map((bot) => ({
      value: bot.id,
      label: `${bot.name}${bot.archivedAt ? ` · ${t("activity.archived")}` : ""}`,
    })),
    ...[...new Set([...list.entries.map((entry) => entry.botId), ...(botId ? [botId] : [])])]
      .filter((id) => !bots.has(id))
      .map((id) => ({ value: id, label: safeAuditText(observedNames.get(id) ?? id, 200) })),
    ...(directory.more
      ? [{ value: "more", label: t("activity.moreBots"), disabled: directory.loading }]
      : []),
  ];

  const visibleEntries = useMemo(() => {
    const byType =
      type === "blocked" ? list.entries.filter((entry) => isBlockedActivity(entry)) : list.entries;
    return search.trim()
      ? byType.filter((entry) => matchesSearch(entry, search, t, list.sources, botNameOf))
      : byType;
  }, [type, list.entries, list.sources, search, t, botNameOf]);

  const extraTypes = useMemo(() => activityTypes.filter((item) => !QUICK_TYPES.includes(item)), []);
  const activeInExtra = extraTypes.includes(type);

  const handleExportLogs = async () => {
    if (typeof window.pibot?.exportLogs !== "function" || exportState === "busy") return;
    setExportState("busy");
    try {
      const result = await window.pibot.exportLogs();
      setExportState(result === "saved" ? "saved" : result === "failed" ? "failed" : "idle");
      if (result === "saved") {
        setTimeout(() => setExportState("idle"), 2500);
      }
    } catch {
      setExportState("failed");
    }
  };

  const selectedBotName = botId ? (bots.get(botId)?.name ?? observedNames.get(botId) ?? botId) : "";
  const emptyDescKey =
    type === "blocked"
      ? "activity.emptyFilteredDesc.blocked"
      : type === "send"
        ? "activity.emptyFilteredDesc.send"
        : type === "run"
          ? "activity.emptyFilteredDesc.run"
          : type === "approval"
            ? "activity.emptyFilteredDesc.approval"
            : "activity.emptyFilteredDesc.default";

  return (
    <main className={styles.main} style={pageTone("teal")}>
      <header className={styles.header}>
        <div>
          <PageHeading icon="audit" tone="teal" ref={heading} tabIndex={-1}>
            {t("workspace.auditShort")}
          </PageHeading>
          <span className={styles.lead}>
            {t(groupId ? "activity.groupScope" : "activity.note")}
          </span>
        </div>
        {typeof window.pibot?.exportLogs === "function" && (
          <Button
            variant="secondary"
            loading={exportState === "busy"}
            onClick={() => void handleExportLogs()}
          >
            <Icon name="download" size={14} />
            <OneLineText>
              {t(
                exportState === "saved"
                  ? "activity.exportSaved"
                  : exportState === "failed"
                    ? "activity.exportFailed"
                    : "activity.exportLogs",
              )}
            </OneLineText>
          </Button>
        )}
      </header>

      <div className={styles.filterStack}>
        <div className={styles.searchToolbar}>
          <div className={styles.searchBox}>
            <Icon name="search" size={14} className={styles.searchIcon} />
            <input
              type="search"
              className={styles.searchInput}
              aria-label={t("activity.searchPlaceholder")}
              placeholder={t("activity.searchPlaceholder")}
              value={search}
              onChange={(e) => setSearch(e.currentTarget.value)}
            />
          </div>
          <AppSelect
            label={t("audit.bot")}
            hideLabel
            variant="pill"
            value={botId}
            options={botOptions}
            change={(value) => {
              if (value === "more") void directory.load();
              else {
                setBotId(value);
                setOpen(undefined);
                setDrawer(undefined);
              }
            }}
          />
          <AppSelect
            label={t("activity.time")}
            hideLabel
            variant="pill"
            value={range}
            options={(["7", "30", "90", "all"] as const).map((value) => ({
              value,
              label: t(`activity.range.${value}`),
            }))}
            change={(value) => {
              setRange(value as AuditRange);
              setOpen(undefined);
              setDrawer(undefined);
            }}
          />
        </div>

        <div className={styles.typeBar} role="tablist" aria-label={t("audit.kind")}>
          {QUICK_TYPES.map((value) => {
            const label = t(value === "all" ? "activity.kind.all" : `activity.kind.${value}`);
            const count = counts.counts?.[value];
            const mark = activityMark(value);
            return (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={type === value}
                className={styles.typePill}
                onClick={() => choose(value)}
              >
                {value !== "all" && <Icon name={mark.icon} size={13} />}
                <span>{label}</span>
                {count !== undefined && <span className={styles.typePillCount}>{count}</span>}
              </button>
            );
          })}
          <AppSelect
            label={t("activity.moreTypes")}
            hideLabel
            variant="pill"
            value={activeInExtra ? type : "all"}
            options={[
              { value: "all", label: t("activity.moreTypes") },
              ...extraTypes.map((value) => {
                const label = t(`activity.kind.${value}`);
                const count = counts.counts?.[value];
                const mark = activityMark(value);
                return {
                  value,
                  label: `${label} · ${count ?? "…"}`,
                  muted: count === 0,
                  leading: <IconTile icon={mark.icon} tone={mark.tone} size="sm" />,
                };
              }),
            ]}
            change={(val) => {
              if (val !== "all") choose(val);
            }}
          />
        </div>
      </div>

      <div className={styles.bodySplit} data-drawer-open={drawer ? "true" : undefined}>
        <div className={styles.scroll}>
          <div className={styles.content}>
            {counts.error && (
              <p className={styles.danger} role="alert">
                {t("audit.countsError")}
              </p>
            )}
            {sourceTab === "computer" ? (
              <ComputerStepsLog
                key={`${groupId ?? "all"}:${botId}:${from}`}
                groupId={groupId}
                from={from}
                onVisibleCount={() => {}}
                botId={botId}
                botName={(id) => bots.get(id)?.name ?? observedNames.get(id)}
              />
            ) : sourceTab === "background" ? (
              <BackgroundServicesLog
                key={`${groupId ?? "all"}:${botId}:${from}`}
                botId={botId}
                groupId={groupId}
                from={from}
                onVisibleCount={() => {}}
                bots={bots}
              />
            ) : (
              <>
                {directory.error && (
                  <p className={styles.danger} role="alert">
                    {t("audit.botsError")}{" "}
                    <Button
                      variant="pill"
                      disabled={directory.loading}
                      onClick={() => void directory.load()}
                    >
                      {t("common.retry")}
                    </Button>
                  </p>
                )}
                {list.error && (
                  <p className={styles.danger} role="alert">
                    {t("audit.error")}{" "}
                    <Button variant="pill" disabled={list.loading} onClick={() => void list.load()}>
                      {t("common.retry")}
                    </Button>
                  </p>
                )}

                {auditDays(visibleEntries, language, t).map(([day, group]) => (
                  <section key={day} aria-label={group.label} className={styles.day}>
                    <div className={styles.dayHeading}>
                      <h2>{group.label}</h2>
                      <span className={styles.note}>
                        {t("activity.dayCount", { count: group.entries.length })}
                      </span>
                    </div>
                    <div className={styles.dayCard}>
                      {collapseRepeats(
                        group.entries,
                        (entry) => entry.id,
                        (entry) => repeatKey(entry, t, list.sources, botNameOf),
                      ).map((repeat) => {
                        const row = (entry: (typeof repeat.rows)[number]) => (
                          <ActivityRow
                            key={entry.id}
                            entry={entry}
                            bot={bots.get(entry.botId)}
                            sources={list.sources}
                            botNameOf={botNameOf}
                            expanded={open === entry.id}
                            selected={drawer?.id === entry.id}
                            toggle={() => setOpen(open === entry.id ? undefined : entry.id)}
                            onOpenDrawer={() =>
                              setDrawer({
                                id: entry.id,
                                target:
                                  entry.type === "audit"
                                    ? {
                                        kind: "audit",
                                        entry: withBotContactName(entry.entry, botNameOf),
                                        source: list.sources.get(commandKey(entry.entry)),
                                        bot: bots.get(entry.botId),
                                      }
                                    : {
                                        kind: "routine-run",
                                        run: entry.run,
                                      },
                              })
                            }
                          />
                        );
                        const [first, ...rest] = repeat.rows;
                        if (!first || !rest.length) return first ? row(first) : null;
                        const shown = unfolded.has(repeat.id);
                        return (
                          <div key={repeat.id} className={styles.repeat}>
                            {row(first)}
                            <Button
                              variant="pill"
                              className={styles.repeatToggle}
                              aria-expanded={shown}
                              onClick={() => toggleUnfolded(repeat.id)}
                            >
                              {t(shown ? "activity.repeatHide" : "activity.repeatShow", {
                                count: repeat.rows.length,
                              })}
                            </Button>
                            {shown && <div className={styles.repeatRows}>{rest.map(row)}</div>}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}

                {list.loading && (
                  <p role="status" className={styles.loadingMore}>
                    {t(visibleEntries.length ? "activity.loadingEarlier" : "common.loading")}
                  </p>
                )}

                {!visibleEntries.length && !list.loading && !list.error && (
                  <div className={styles.empty}>
                    <IconTile
                      icon={activityMark(type).icon}
                      tone="neutral"
                      size="lg"
                      className={styles.emptyMark}
                    />
                    <strong className={styles.emptyTitle}>
                      {selectedBotName
                        ? t("activity.emptyFilteredBot", { bot: selectedBotName })
                        : t("activity.emptyFilteredTitle")}
                    </strong>
                    <p className={styles.emptyDesc}>{t(emptyDescKey)}</p>
                    <div className={styles.emptyActions}>
                      {range !== "all" && (
                        <Button
                          variant="secondary"
                          onClick={() =>
                            setRange(range === "7" ? "30" : range === "30" ? "90" : "all")
                          }
                        >
                          {t("activity.widenRange")}
                        </Button>
                      )}
                      {botId && (
                        <Button variant="ghost" onClick={() => setBotId("")}>
                          {t("activity.allBotsAction")}
                        </Button>
                      )}
                      {(botId || type !== "all" || range !== "7" || search.trim()) && (
                        <Button
                          variant="ghost"
                          onClick={() => {
                            setBotId("");
                            setRange("7");
                            setSearch("");
                            choose("all");
                          }}
                        >
                          {t("activity.clearFilters")}
                        </Button>
                      )}
                    </div>
                  </div>
                )}

                {list.more && (
                  <div ref={sentinelRef} className={styles.scrollSentinel}>
                    <Button
                      variant="pill"
                      className={styles.more}
                      disabled={list.loading}
                      onClick={() => void list.load()}
                    >
                      {t("activity.more")}
                    </Button>
                  </div>
                )}

                {visibleEntries.length > 0 && (
                  <p className={styles.scrollHint}>
                    {t("activity.scrollHint", { count: visibleEntries.length })}
                  </p>
                )}

                <footer className={styles.bottomBar}>
                  <span>
                    {t("activity.retentionShort")} ·{" "}
                    <button
                      type="button"
                      className={styles.internalLink}
                      onClick={() => {
                        setShowInternal((v) => !v);
                        setOpen(undefined);
                      }}
                    >
                      {t(showInternal ? "activity.hideInternal" : "audit.showInternal")}
                    </button>
                  </span>
                  <span>{t("activity.privacyShort")}</span>
                </footer>
              </>
            )}
          </div>
        </div>

        {drawer && <AuditDetailDrawer target={drawer.target} close={() => setDrawer(undefined)} />}
      </div>
    </main>
  );
}
