import type { Routine, RoutineSettings } from "@pibot/protocol";
import { useRpc, useSettings } from "@pibot/renderer-kit";
import { CloseButton, Icon, IconTile } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import { routineTime } from "../format-time.ts";
import { useRoutineAction } from "../shell/remote.ts";
import styles from "../shell/routines.module.css";
import type { RoutineRowState } from "./rows.ts";

const DAY_MS = 86_400_000;

interface MissedEntry {
  routine: Routine;
  kind: "catchup" | "skipped" | "pending";
  at: string;
}

export function MissedRunsBanner({
  routines,
  states,
  settings,
  onPolicyChanged,
}: {
  routines: readonly Routine[];
  states?: ReadonlyMap<string, RoutineRowState>;
  settings?: RoutineSettings;
  onPolicyChanged(): void;
}) {
  const { peer } = useRpc();
  const { t, language } = useSettings();
  const action = useRoutineAction();
  const [dismissed, setDismissed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  if (dismissed || !states) return null;

  const cutoff = Date.now() - DAY_MS;
  const entries: MissedEntry[] = [];
  for (const routine of routines) {
    const state = states.get(routine.id);
    const last = state?.lastResult;
    if (!last) continue;
    const ts = Date.parse(last.finishedAt ?? last.scheduledFor);
    if (!Number.isFinite(ts) || ts < cutoff) continue;
    if (last.reason === "catchup") {
      entries.push({ routine, kind: "catchup", at: last.finishedAt ?? last.scheduledFor });
    }
  }
  if (!entries.length) return null;

  const currentPolicy = settings?.missedPolicy ?? "catchup";
  const selectPolicy = (policy: "catchup" | "skip") => {
    if (!peer || action.disabled) return;
    setMenuOpen(false);
    void action
      .run(() => peer.call("routines.settings.set", { missedPolicy: policy }))
      .then((res) => {
        if (res) onPolicyChanged();
      });
  };

  const summary = entries
    .slice(0, 3)
    .map((entry) => {
      if (entry.kind === "catchup") {
        return t("routines.missed.bannerCatchup", {
          name: entry.routine.name,
          time: routineTime(entry.at, language),
        });
      }
      if (entry.kind === "skipped") {
        return t("routines.missed.bannerSkipped", { name: entry.routine.name });
      }
      return t("routines.missed.bannerPending", { name: entry.routine.name });
    })
    .join("；");

  return (
    <div className={styles.missedBanner} ref={wrapRef} role="status">
      <IconTile icon="clock" tone="amber" size="sm" />
      <div className={styles.grow}>
        <strong>{t("routines.missed.bannerTitle", { count: entries.length })}</strong>
        <p className={styles.note}>{summary}</p>
      </div>
      <div className={styles.missedMenuWrap}>
        <button
          type="button"
          className={styles.missedActionBtn}
          aria-expanded={menuOpen}
          disabled={action.disabled}
          onClick={() => setMenuOpen((v) => !v)}
        >
          <span>{t("routines.missed.bannerAction")}</span>
          <Icon name="chevron" size={12} />
        </button>
        {menuOpen && (
          <div className={styles.missedPopover} role="menu" aria-label={t("routines.missed")}>
            <strong className={styles.missedPopoverTitle}>{t("routines.missed")}</strong>
            {(
              [
                {
                  id: "catchup" as const,
                  title: t("routines.missed.catchup"),
                  hint: t("routines.missed.catchupHint"),
                },
                {
                  id: "skip" as const,
                  title: t("routines.missed.skip"),
                  hint: t("routines.missed.skipHint"),
                },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="menuitemradio"
                aria-checked={currentPolicy === opt.id}
                className={styles.missedOption}
                onClick={() => selectPolicy(opt.id)}
              >
                <span className={styles.missedOptionCheck} aria-hidden="true">
                  {currentPolicy === opt.id && <Icon name="check" size={13} />}
                </span>
                <span className={styles.missedOptionText}>
                  <strong>{opt.title}</strong>
                  <small>{opt.hint}</small>
                </span>
              </button>
            ))}
            <p className={styles.missedPopoverNote}>{t("routines.missed.residentNote")}</p>
          </div>
        )}
      </div>
      <CloseButton label={t("workspace.close")} onClick={() => setDismissed(true)} />
    </div>
  );
}
