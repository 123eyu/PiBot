import { type ReleaseNotes, ReleaseNotesSchema } from "@pibot/protocol";
import { useRpc, useSettings } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { useMemo, useState } from "react";
import { openWebsite } from "./AppPanels.tsx";
import styles from "./app-menu.module.css";
import { useOptionalUpdates } from "./updates.tsx";

export interface ReleaseNotesEntry {
  version: string;
  notes: ReleaseNotes;
}

const bundledModules = import.meta.glob<{ default: unknown }>("../../../../release-notes/*.json", {
  eager: true,
});

function compareSemverDesc(a: string, b: string): number {
  const pa = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}

function loadBundledNotes(): ReleaseNotesEntry[] {
  const entries: ReleaseNotesEntry[] = [];
  for (const [filePath, mod] of Object.entries(bundledModules)) {
    const match = filePath.match(/\/(\d+\.\d+\.\d+)\.json$/);
    if (!match?.[1]) continue;
    const parsed = ReleaseNotesSchema.safeParse(mod?.default);
    if (parsed.success) entries.push({ version: match[1], notes: parsed.data });
  }
  return entries.sort((a, b) => compareSemverDesc(a.version, b.version));
}

const BUNDLED_NOTES: readonly ReleaseNotesEntry[] = loadBundledNotes();

export function useReleaseNotesCatalog(initialVersion?: string) {
  const release = useOptionalUpdates()?.state;
  const entries = useMemo(() => {
    const map = new Map<string, ReleaseNotes>();
    for (const item of BUNDLED_NOTES) map.set(item.version, item.notes);
    if (release?.version && release.notes) map.set(release.version, release.notes);
    return Array.from(map.entries())
      .map(([version, notes]) => ({ version, notes }))
      .sort((a, b) => compareSemverDesc(a.version, b.version));
  }, [release?.notes, release?.version]);

  const currentVersion = release?.currentVersion?.split(":")[0];
  const preferred =
    (initialVersion && entries.some((entry) => entry.version === initialVersion)
      ? initialVersion
      : undefined) ??
    (currentVersion && entries.some((entry) => entry.version === currentVersion)
      ? currentVersion
      : undefined) ??
    entries[0]?.version ??
    "";

  const [selected, setSelected] = useState(preferred);
  const activeVersion = entries.some((entry) => entry.version === selected) ? selected : preferred;
  const active = entries.find((entry) => entry.version === activeVersion);

  return {
    entries,
    activeVersion,
    active,
    currentVersion,
    pendingVersion: release?.version,
    setSelected,
  };
}

export function ReleaseNotesVersionSelect({
  versions,
  value,
  onChange,
}: {
  versions: readonly string[];
  value: string;
  onChange(version: string): void;
}) {
  const { t } = useSettings();
  if (versions.length <= 1) return null;
  return (
    <label className={styles.versionSelectWrap}>
      <select
        className={styles.versionSelect}
        aria-label={t("appMenu.releaseNotesVersionLabel")}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {versions.map((version) => (
          <option key={version} value={version}>
            {version}
          </option>
        ))}
      </select>
      <Icon name="chevron" size={13} className={styles.versionSelectIcon} />
    </label>
  );
}

export function ReleaseNotesPanel({
  catalog,
  onClose,
  onBack,
}: {
  catalog: ReturnType<typeof useReleaseNotesCatalog>;
  onClose?: () => void;
  onBack?: () => void;
}) {
  const { t, language } = useSettings();
  const { peer } = useRpc();
  const [linkFailed, setLinkFailed] = useState(false);
  const { entries, active, activeVersion, currentVersion, pendingVersion, setSelected } = catalog;
  const lines = active ? (language.startsWith("zh") ? active.notes.zh : active.notes.en) : [];
  const subtitle =
    activeVersion && activeVersion === currentVersion
      ? t("appMenu.releaseNotesCurrent")
      : activeVersion && activeVersion === pendingVersion
        ? t("appMenu.releaseNotesNew", { version: activeVersion })
        : undefined;

  return (
    <div className={styles.releaseNotesBody}>
      {onBack && (
        <div className={styles.subviewHeader}>
          <Button variant="ghost" className={styles.subviewBack} onClick={onBack}>
            <Icon name="back" size={15} />
            {t("appMenu.back")}
          </Button>
          <span className={styles.subviewTitle}>{t("appMenu.releaseNotes")}</span>
          <ReleaseNotesVersionSelect
            versions={entries.map((entry) => entry.version)}
            value={activeVersion}
            onChange={setSelected}
          />
        </div>
      )}
      {subtitle && <p className={styles.releaseNotesSubtitle}>{subtitle}</p>}
      {lines.length > 0 ? (
        <ul className={styles.releaseNotesList}>
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : (
        <p className={styles.note}>{t("appMenu.releaseNotesEmpty")}</p>
      )}
      {linkFailed && (
        <p role="alert" className={styles.error}>
          {t("workspace.failed")}
        </p>
      )}
      <div className={styles.releaseNotesFooter}>
        <button
          type="button"
          className={styles.inlineLink}
          disabled={!peer}
          onClick={() => {
            setLinkFailed(false);
            void openWebsite(peer, "https://pibot.space").catch(() => setLinkFailed(true));
          }}
        >
          {t("appMenu.releaseNotesFooter")}
        </button>
        {onClose && (
          <Button variant="primary" className={styles.releaseNotesDone} onClick={onClose}>
            {t("appMenu.done")}
          </Button>
        )}
      </div>
    </div>
  );
}
