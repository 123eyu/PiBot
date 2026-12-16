import { toBuiltinLanguage } from "@pibot/i18n";
import type { DesktopUpdateState } from "@pibot/protocol";
import {
  LayoutHint,
  useLayoutHintFlight,
  useNavigation,
  useRpc,
  useSettings,
  useT,
} from "@pibot/renderer-kit";
import {
  ActionCard,
  type ActionCardAction,
  Button,
  type DotState,
  Icon,
  type IconName,
  IconTile,
  Logo,
  StatusDot,
  type Tone,
} from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import { AppDialog } from "./AppDialog.tsx";
import { openWebsite } from "./AppPanels.tsx";
import styles from "./app-menu.module.css";
import { ReleaseNotesPanel, useReleaseNotesCatalog } from "./ReleaseNotesPanel.tsx";
import notesStyles from "./update-notes.module.css";
import { useOptionalUpdates, useUpdates } from "./updates.tsx";

const WHATS_NEW_SEEN_KEY = "pibot.whatsNew.seenVersion";
const WHATS_NEW_MARKS: readonly [IconName, Tone][] = [
  ["star", "violet"],
  ["clock", "blue"],
  ["shield", "green"],
];

function formatUpdateSize(bytes: number): string {
  if (bytes >= 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** The update message leads with a state dot (checking breathes, ready is green, failed red). */
const phaseDot: Record<DesktopUpdateState["phase"], DotState> = {
  idle: "running",
  checking: "running",
  current: "done",
  available: "waiting",
  downloading: "running",
  downloaded: "done",
  installing: "running",
  error: "failed",
};

/** Message, progress and actions for one update state; shared by the panel and the notice. */
function UpdateStatus({
  state,
  place,
  details,
  openNotes,
}: {
  state: DesktopUpdateState;
  place: "panel" | "notice";
  details?: () => void;
  openNotes?: (version?: string) => void;
}) {
  const { t, language } = useSettings();
  const { openSettings } = useNavigation();
  const {
    run,
    check,
    openDownload,
    askInstall,
    waitingToInstall,
    cancelWait,
    skippedVersion,
    skipVersion,
    clearSkippedVersion,
  } = useUpdates();
  const [linkFailed, setLinkFailed] = useState(false);
  const version = state.version ?? "";
  const isSkipped = !!version && skippedVersion === version;
  const sizeLabel =
    state.sizeBytes && ["available", "downloading", "downloaded"].includes(state.phase)
      ? t("appMenu.update.size", { size: formatUpdateSize(state.sizeBytes) })
      : undefined;
  const notice = place === "notice";
  const later: ActionCardAction = {
    label: t("appMenu.update.later"),
    onClick: () => run("dismiss"),
  };
  const download: ActionCardAction = {
    label: t("appMenu.download"),
    onClick: () => {
      setLinkFailed(false);
      void openDownload().catch(() => setLinkFailed(true));
    },
  };
  let message: string;
  let detail: string | undefined;
  let primary: ActionCardAction | undefined;
  let alternate: ActionCardAction | undefined;
  switch (state.phase) {
    case "idle":
    case "checking":
      message = t("appMenu.checking");
      break;
    case "current":
      message = t("appMenu.update.current");
      break;
    case "available":
      message = t(notice ? "appMenu.update.noticeTitle" : "appMenu.update.available", { version });
      if (state.reason) detail = t(`appMenu.update.reason.${state.reason}`);
      primary = state.installable
        ? { label: t("appMenu.update.update"), onClick: () => run("download") }
        : download;
      if (notice) alternate = later;
      break;
    case "downloading":
      message = t("appMenu.update.downloading", { version, percent: state.percent ?? 0 });
      primary = { label: t("appMenu.update.cancel"), onClick: () => run("cancel") };
      break;
    case "downloaded":
      message = notice
        ? t("appMenu.update.readyVersion", { version })
        : t("appMenu.update.readyVersion", { version });
      detail = state.error
        ? t("appMenu.update.error.install")
        : window.pibot.platform === "win32"
          ? t("appMenu.update.restartHintWin")
          : t("appMenu.update.restartHint");
      if (waitingToInstall) {
        detail = t("globalNotice.updateWaiting");
        primary = { label: t("appMenu.update.cancel"), onClick: cancelWait };
        break;
      }
      primary = { label: t("appMenu.update.restart"), onClick: askInstall };
      alternate =
        notice && !state.error ? { ...later, label: t("appMenu.update.installOnQuit") } : later;
      break;
    case "installing":
      message = t("appMenu.update.installing");
      break;
    case "error":
      message = t(`appMenu.update.error.${state.error ?? "network"}`);
      // Say why the check failed and that a proxy may be the fix (its button is below).
      if (!state.error || state.error === "network")
        detail = t("appMenu.update.error.networkDetail");
      if (state.error === "signature") {
        detail = t("appMenu.update.signatureFailedDetail");
        primary = {
          label: t("appMenu.update.downloadInstaller"),
          onClick: () => {
            const url =
              toBuiltinLanguage(language) === "zh"
                ? "https://pibot.space/cn/download/"
                : "https://pibot.space/en/download/";
            window.open(url, "_blank", "noopener,noreferrer");
          },
        };
      } else {
        primary =
          state.error === "install" || state.error === "unsupported"
            ? download
            : {
                label: t("common.retry"),
                onClick: () => (state.error === "download" ? run("download") : check()),
              };
      }
      if (notice) alternate = later;
      break;
  }

  const content = (
    <>
      {state.phase === "downloading" && (
        <progress
          className={styles.progress}
          aria-label={message}
          value={state.percent ?? 0}
          max={100}
        />
      )}
      {detail && <p className={styles.note}>{detail}</p>}
      {notice &&
        state.notes &&
        ["available", "downloading", "downloaded"].includes(state.phase) && (
          <UpdateNotes notes={state.notes} limit={3} />
        )}
      {state.phase === "error" && (state.error === "network" || state.error === "download") && (
        <div className={styles.actions}>
          <Button variant="ghost" onClick={() => openSettings("dataNetwork", "network-proxy")}>
            {t("settings.proxy.expand")}
          </Button>
          <Button variant="ghost" onClick={download.onClick}>
            {download.label}
          </Button>
        </div>
      )}
      {linkFailed && (
        <p role="alert" className={styles.error}>
          {t("workspace.failed")}
        </p>
      )}
      {notice && details && state.error !== "signature" && (
        <button className={styles.releaseDetails} type="button" onClick={details}>
          {t("appMenu.update.allNotes")}
        </button>
      )}
    </>
  );

  if (notice || (state.phase === "error" && state.error === "signature")) {
    return (
      <div role="status" data-sidebar-update={notice ? state.phase : undefined}>
        <ActionCard
          variant="compact"
          title={message}
          icon={<StatusDot state={phaseDot[state.phase]} />}
          alternate={alternate}
          primary={primary}
        >
          {content}
        </ActionCard>
      </div>
    );
  }

  const isCallout =
    state.phase === "error" ||
    (state.phase === "available" && !state.installable && !!state.reason);

  if (isCallout) {
    const calloutTitle = state.phase === "error" ? message : t("appMenu.update.cannotInApp");
    const calloutBody =
      state.phase === "error"
        ? detail
        : state.reason
          ? t(`appMenu.update.reason.${state.reason}`)
          : undefined;
    return (
      <div className={styles.updateSection}>
        <div
          className={styles.updateCallout}
          data-tone={state.phase === "error" ? "danger" : "warn"}
          role="status"
        >
          <Icon
            name={state.phase === "error" ? "warning" : "info"}
            size={16}
            className={styles.updateCalloutIcon}
          />
          <div className={styles.updateCalloutText}>
            <strong className={styles.updateCalloutTitle}>{calloutTitle}</strong>
            {calloutBody && <p className={styles.updateCalloutBody}>{calloutBody}</p>}
          </div>
        </div>
        <div className={styles.updatePrimaryActions}>
          {primary && (
            <Button variant="primary" className={styles.compactButton} onClick={primary.onClick}>
              {primary.label}
            </Button>
          )}
          {state.phase === "error" && (state.error === "network" || state.error === "download") && (
            <>
              <Button
                variant="secondary"
                className={styles.compactButton}
                onClick={() => openSettings("dataNetwork", "network-proxy")}
              >
                {t("settings.proxy.expand")}
              </Button>
              <Button variant="ghost" className={styles.compactButton} onClick={download.onClick}>
                {download.label}
              </Button>
            </>
          )}
          {openNotes && state.version && (
            <Button
              variant="secondary"
              className={styles.compactButton}
              onClick={() => openNotes(state.version)}
            >
              {t("appMenu.releaseNotesSeeChanges")}
            </Button>
          )}
        </div>
        {linkFailed && (
          <p role="alert" className={styles.error}>
            {t("workspace.failed")}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className={styles.updateSection}>
      <div className={styles.updateHero}>
        <Logo size={46} />
        <div className={styles.updateHeroText}>
          <strong role="status" className={styles.updateHeroTitle}>
            <StatusDot state={phaseDot[state.phase]} />
            <span>{message}</span>
          </strong>
          <p className={styles.updateHeroSub}>
            {t("appMenu.currentVersion", { version: state.currentVersion.split(":")[0] ?? "" })}
            {sizeLabel ? ` · ${sizeLabel}` : ""}
          </p>
        </div>
      </div>
      {state.phase === "downloading" && (
        <progress
          className={styles.progress}
          aria-label={message}
          value={state.percent ?? 0}
          max={100}
        />
      )}
      {detail && <p className={styles.note}>{detail}</p>}
      {isSkipped && state.phase === "available" && (
        <p className={styles.note}>{t("appMenu.update.skippedNote", { version })}</p>
      )}
      {(primary ||
        alternate ||
        (openNotes && ["available", "downloaded"].includes(state.phase)) ||
        (state.phase === "available" && !!version)) && (
        <div className={styles.updatePrimaryActions}>
          {primary && (
            <Button variant="primary" className={styles.compactButton} onClick={primary.onClick}>
              {primary.label}
            </Button>
          )}
          {openNotes && ["available", "downloaded"].includes(state.phase) && (
            <Button
              variant="secondary"
              className={styles.compactButton}
              onClick={() => openNotes(state.version)}
            >
              {t("appMenu.releaseNotesSeeChanges")}
            </Button>
          )}
          {state.phase === "available" && !!version && (
            <Button
              variant="ghost"
              className={styles.compactButton}
              onClick={() => (isSkipped ? clearSkippedVersion() : skipVersion(version))}
            >
              {t(isSkipped ? "appMenu.update.unskipVersion" : "appMenu.update.skipVersion")}
            </Button>
          )}
          {alternate && (
            <Button variant="ghost" className={styles.compactButton} onClick={alternate.onClick}>
              {alternate.label}
            </Button>
          )}
        </div>
      )}
      {linkFailed && (
        <p role="alert" className={styles.error}>
          {t("workspace.failed")}
        </p>
      )}
    </div>
  );
}

/** Maintainers 2026-11-13: what the new version changes, as plain text lines in the UI language. */
function UpdateNotes({
  notes,
  limit,
}: {
  notes: NonNullable<DesktopUpdateState["notes"]>;
  limit?: number;
}) {
  const { t, language } = useSettings();
  const lines = language.startsWith("zh") ? notes.zh : notes.en;
  return (
    <section className={notesStyles.notes} aria-label={t("appMenu.update.notes")}>
      <h3>{t("appMenu.update.notes")}</h3>
      <ul>
        {(limit ? lines.slice(0, limit) : lines).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}

export function UpdatesPanel({
  openReleaseNotes,
}: {
  openReleaseNotes?: (version?: string) => void;
}) {
  const t = useT(),
    { peer } = useRpc(),
    { state, bridgeFailed, fallback, check, holdNotice } = useUpdates();
  const checked = useRef(false);
  const [linkFailed, setLinkFailed] = useState(false);
  const [inlineNotesVersion, setInlineNotesVersion] = useState<string | null>(null);
  const notesCatalog = useReleaseNotesCatalog(inlineNotesVersion ?? undefined);

  useEffect(() => holdNotice(), [holdNotice]);
  // Opening the panel is a manual check, once the bridge says which check applies.
  useEffect(() => {
    if (checked.current || (!state && !bridgeFailed)) return;
    checked.current = true;
    if (
      state?.error !== "signature" &&
      (!state || !["downloading", "downloaded", "installing"].includes(state.phase))
    )
      check();
  }, [state, bridgeFailed, check]);

  const openNotes = (version?: string) => {
    if (openReleaseNotes) openReleaseNotes(version);
    else setInlineNotesVersion(version ?? state?.currentVersion.split(":")[0] ?? "");
  };

  if (inlineNotesVersion !== null) {
    return <ReleaseNotesPanel catalog={notesCatalog} onBack={() => setInlineNotesVersion(null)} />;
  }

  const legacy = state?.reason === "dev" || (!state && bridgeFailed);
  const result = fallback.result;
  const idle = !state || ["idle", "current", "available", "error"].includes(state.phase);
  const currentVersion =
    state?.currentVersion.split(":")[0] ?? result?.currentVersion.split(":")[0] ?? "";
  const isErrorCallout =
    !legacy &&
    state &&
    (state.phase === "error" ||
      (state.phase === "available" && !state.installable && !!state.reason));

  return (
    <div className={styles.updatesRoot}>
      {legacy ? (
        <div className={styles.updateSection}>
          <div className={styles.updateHero}>
            <Logo size={46} />
            <div className={styles.updateHeroText}>
              <strong role="status" className={styles.updateHeroTitle}>
                <span>
                  {fallback.busy
                    ? t("appMenu.checking")
                    : fallback.failed
                      ? t("appMenu.updateUnavailable")
                      : result
                        ? result.status === "available"
                          ? t("appMenu.update.available", { version: result.version })
                          : t(`appMenu.update.${result.status}`)
                        : t("appMenu.updates")}
                </span>
              </strong>
              <p className={styles.updateHeroSub}>
                {t("appMenu.currentVersion", { version: currentVersion })}
              </p>
            </div>
          </div>
          {state?.reason === "dev" && (
            <div className={styles.updateCallout} data-tone="warn">
              <Icon name="info" size={16} className={styles.updateCalloutIcon} />
              <div className={styles.updateCalloutText}>
                <p className={styles.updateCalloutBody}>{t("appMenu.update.reason.dev")}</p>
              </div>
            </div>
          )}
          {result?.status === "available" && (
            <div className={styles.updatePrimaryActions}>
              <Button
                variant="primary"
                className={styles.compactButton}
                onClick={() => {
                  setLinkFailed(false);
                  void openWebsite(peer, result.url).catch(() => setLinkFailed(true));
                }}
              >
                {t("appMenu.download")}
              </Button>
            </div>
          )}
          {linkFailed && (
            <p role="alert" className={styles.error}>
              {t("workspace.failed")}
            </p>
          )}
        </div>
      ) : (
        state && <UpdateStatus state={state} place="panel" openNotes={openNotes} />
      )}

      {isErrorCallout && (
        <p className={styles.updateHeroSub}>
          {t("appMenu.currentVersion", { version: currentVersion })}
        </p>
      )}

      <div className={styles.aboutCard}>
        <div className={styles.aboutStaticRow}>
          <IconTile icon="clock" tone="neutral" size="md" />
          <span className={styles.aboutRowText}>
            <span className={styles.aboutRowTitle}>{t("appMenu.autoCheckTitle")}</span>
            <span className={styles.aboutRowSub}>{t("appMenu.manualUpdates")}</span>
          </span>
        </div>
        <button
          type="button"
          className={styles.aboutRow}
          onClick={() => openNotes(state?.version ?? currentVersion)}
        >
          <IconTile icon="star" tone="violet" size="md" />
          <span className={styles.aboutRowText}>
            <span className={styles.aboutRowTitle}>{t("appMenu.releaseNotes")}</span>
            <span className={styles.aboutRowSub}>{t("appMenu.releaseNotesSummary")}</span>
          </span>
          <Icon name="chevronRight" size={14} className={styles.aboutRowTrail} />
        </button>
      </div>

      {(legacy || state?.phase !== "error") && (
        <div className={styles.updateFooter}>
          <Button
            variant="ghost"
            className={styles.recheckButton}
            disabled={legacy ? fallback.busy : !idle}
            onClick={check}
          >
            <Icon name="refresh" size={14} />
            {t("appMenu.update.recheck")}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The non-blocking corner prompts: app updates and the one-time macOS signature transition note. */
export function UpdateNotice() {
  const updates = useOptionalUpdates();
  return updates ? <SidebarUpdateNotice /> : null;
}

function SidebarUpdateNotice() {
  const t = useT(),
    { state, noticeHeld, skippedVersion } = useUpdates();
  const [details, setDetails] = useState(false);
  const stack = useRef<HTMLDivElement>(null);
  // Update prompts used to rise in the window's bottom-right corner.
  useLayoutHintFlight(
    "updateCard",
    stack,
    () => new DOMRect(window.innerWidth - window.innerWidth / 4, window.innerHeight - 96, 0, 0),
  );
  const showUpdate = !!(
    state?.notice &&
    !noticeHeld &&
    state.version &&
    state.version !== skippedVersion
  );
  if (!showUpdate && !details) return null;
  return (
    <div ref={stack} className={styles.noticeStack}>
      {showUpdate && state && (
        <UpdateStatus state={state} place="notice" details={() => setDetails(true)} />
      )}
      {showUpdate && <LayoutHint kind="updateCard" />}
      {details && (
        <AppDialog
          kind="updates"
          title={t("appMenu.updates")}
          mark={{ icon: "refresh", tone: "green" }}
          close={() => setDetails(false)}
        >
          <UpdatesPanel />
        </AppDialog>
      )}
    </div>
  );
}

function splitHighlight(line: string): { title?: string; body: string } {
  const match = /^([^:：]{2,32})[：:]\s*(.+)$/u.exec(line.trim());
  if (!match?.[1] || !match[2]) return { body: line };
  return { title: match[1].trim(), body: match[2].trim() };
}

/** One-time 3-card welcome dialog shown after upgrading to a version with bundled release notes. */
export function WhatsNewDialog({ suppressed = false }: { suppressed?: boolean }) {
  const { t, language } = useSettings();
  const updates = useOptionalUpdates();
  const currentVersion = updates?.state?.currentVersion?.split(":")[0];
  const catalog = useReleaseNotesCatalog(currentVersion);
  const [dismissedVersion, setDismissedVersion] = useState<string | undefined>(() => {
    try {
      return localStorage.getItem(WHATS_NEW_SEEN_KEY) || undefined;
    } catch {
      return undefined;
    }
  });
  const [showAllNotes, setShowAllNotes] = useState(false);

  const entry = currentVersion
    ? catalog.entries.find((item) => item.version === currentVersion)
    : undefined;
  if (suppressed || !currentVersion || !entry || dismissedVersion === currentVersion) return null;

  const lines = language.startsWith("zh") ? entry.notes.zh : entry.notes.en;
  const highlights = lines.slice(0, 3);
  if (!highlights.length) return null;

  const dismiss = () => {
    setDismissedVersion(currentVersion);
    setShowAllNotes(false);
    try {
      localStorage.setItem(WHATS_NEW_SEEN_KEY, currentVersion);
    } catch {
      // Optional local persistence; in-memory state still prevents reopening this session.
    }
  };

  return (
    <AppDialog
      title={t("appMenu.whatsNew.title", { version: currentVersion })}
      mark={{ icon: "star", tone: "violet" }}
      close={dismiss}
    >
      {showAllNotes ? (
        <ReleaseNotesPanel
          catalog={catalog}
          onBack={() => setShowAllNotes(false)}
          onClose={dismiss}
        />
      ) : (
        <div className={notesStyles.whatsNewRoot}>
          <p className={notesStyles.whatsNewSubtitle}>{t("appMenu.whatsNew.subtitle")}</p>
          <div className={notesStyles.whatsNewGrid}>
            {highlights.map((line, index) => {
              const [icon, tone] = WHATS_NEW_MARKS[index % WHATS_NEW_MARKS.length] ?? [
                "star",
                "violet",
              ];
              const { title, body } = splitHighlight(line);
              return (
                <article key={line} className={notesStyles.whatsNewCard}>
                  <IconTile icon={icon} tone={tone} size="md" />
                  <div className={notesStyles.whatsNewCardBody}>
                    {title && <strong>{title}</strong>}
                    <p>{body}</p>
                  </div>
                </article>
              );
            })}
          </div>
          <div className={notesStyles.whatsNewFooter}>
            <Button variant="ghost" onClick={() => setShowAllNotes(true)}>
              {t("appMenu.update.allNotes")}
            </Button>
            <Button variant="primary" onClick={dismiss}>
              {t("appMenu.whatsNew.done")}
            </Button>
          </div>
        </div>
      )}
    </AppDialog>
  );
}
