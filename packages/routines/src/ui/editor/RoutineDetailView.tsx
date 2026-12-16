import {
  routineCheckAccessFixable,
  routineCheckErrorText,
  routineCheckTarget,
} from "@pibot/client-core";
import {
  type Routine,
  type RoutineCheck,
  type RoutineCheckSummary,
  type RoutineDraft,
  RoutineDraftSchema,
  type RoutinePatch,
} from "@pibot/protocol";
import { BotAvatar, FolderPicker, type Peer, useRpc, useSettings } from "@pibot/renderer-kit";
import { Button, formatShortcut, Icon, IconTile, OneLineText } from "@pibot/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { routineTime } from "../format-time.ts";
import { usePages } from "../page/paging.ts";
import { useRoutinePermissions } from "../preauth/PreauthEditor.tsx";
import { useRoutinesPorts } from "../shell/ports.tsx";
import { useRoutineAction } from "../shell/remote.ts";
import styles from "../shell/routines.module.css";
import { routineScheduleSummary } from "../shell/summary.ts";
import { RunHistory } from "../timeline/RunHistory.tsx";
import { useTriggerSources } from "../triggers/ConnectionFields.tsx";
import { TriggerEditor } from "../triggers/TriggerEditor.tsx";
import { CheckAccessAllowButton } from "./CheckAccessAllowButton.tsx";
import { CheckNoiseStrip } from "./CheckNoiseStrip.tsx";
import { RoutineCheckSection } from "./RoutineCheckSection.tsx";
import { routineDraft } from "./RoutineEditor.tsx";
import { OptionRow, RoutineOptions } from "./RoutineOptions.tsx";
import { RoutinePermissionsSection } from "./RoutinePermissionsSection.tsx";
import { useRoutineBot } from "./use-routine-bot.ts";
import { useRoutineFolders } from "./use-routine-folders.ts";

export type SaveIndicator = "idle" | "saving" | "saved" | "error";

export function RoutineDetailView({
  routine,
  checkSummary,
  expectedVersion,
  disabled,
  onSaved,
  onRunNow,
  onCheckNow,
  onSaveStatusChange,
  onAutoApproveUpdated,
  onPreauthUpdated,
  onCheckRan,
}: {
  routine: Routine;
  checkSummary?: RoutineCheckSummary | null;
  expectedVersion: number;
  disabled: boolean;
  onSaved(updated: Routine): void;
  onRunNow(): void;
  onCheckNow(): void;
  onSaveStatusChange(status: SaveIndicator): void;
  onAutoApproveUpdated(): void;
  onPreauthUpdated(): void;
  onCheckRan(): void;
}) {
  const { peer } = useRpc();
  const { t, language } = useSettings();
  const { platform } = useRoutinesPorts();
  const action = useRoutineAction();

  const [draft, setDraft] = useState<RoutineDraft>(() => routineDraft(routine));
  const [openSection, setOpenSection] = useState<
    "check" | "permissions" | "more" | "triggers" | null
  >(null);
  const [saveError, setSaveError] = useState<"routines.failed">();

  const versionRef = useRef(expectedVersion);
  versionRef.current = Math.max(versionRef.current, expectedVersion);
  const routineRef = useRef(routine);
  routineRef.current = routine;
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const savedResetRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Sync external metadata updates (e.g. enabled toggle from header) without clobbering active typing.
  useEffect(() => {
    setDraft((old) => ({
      ...old,
      enabled: routine.enabled,
    }));
  }, [routine.enabled]);

  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const unsavedRef = useRef<RoutineDraft | undefined>(undefined);
  const savingRef = useRef(false);

  const saveDraft = useCallback(
    async (nextDraft: RoutineDraft) => {
      if (!peer) return;
      const parsed = RoutineDraftSchema.safeParse(nextDraft);
      if (!parsed.success) return;
      onSaveStatusChange("saving");
      setSaveError(undefined);
      try {
        const current = routineRef.current;
        const includePreauth = parsed.data.botId !== current.botId || !!current.authorizationError;
        const patch: RoutinePatch = includePreauth
          ? parsed.data
          : (({ preauth: _preauth, ...rest }) => rest)(parsed.data);
        const updated = await peer.call("routines.update", {
          id: current.id,
          expectedVersion: versionRef.current,
          patch,
        });
        versionRef.current = updated.version;
        onSaved(updated);
        onSaveStatusChange("saved");
        clearTimeout(savedResetRef.current);
        savedResetRef.current = setTimeout(() => onSaveStatusChange("idle"), 1500);
      } catch {
        setSaveError("routines.failed");
        onSaveStatusChange("error");
      }
    },
    [peer, onSaved, onSaveStatusChange],
  );

  // One save at a time: each needs the version the previous one returned. Edits made meanwhile, or
  // while the window is busy, stay in `unsavedRef` and follow in the next save.
  const saveUnsaved = useCallback(async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      while (unsavedRef.current && !disabledRef.current) {
        const next = unsavedRef.current;
        unsavedRef.current = undefined;
        await saveDraft(next);
      }
    } finally {
      savingRef.current = false;
    }
  }, [saveDraft]);
  const saveUnsavedRef = useRef(saveUnsaved);
  saveUnsavedRef.current = saveUnsaved;

  useEffect(() => {
    if (!disabled && unsavedRef.current && debounceRef.current === undefined) void saveUnsaved();
  }, [disabled, saveUnsaved]);

  useEffect(() => {
    return () => {
      clearTimeout(debounceRef.current);
      clearTimeout(savedResetRef.current);
      // Closing the window right after an edit must not drop it.
      void saveUnsavedRef.current();
    };
  }, []);

  const scheduleAutoSave = useCallback(
    (nextDraft: RoutineDraft, immediate = false) => {
      clearTimeout(debounceRef.current);
      debounceRef.current = undefined;
      unsavedRef.current = nextDraft;
      if (immediate) {
        void saveUnsaved();
      } else {
        debounceRef.current = setTimeout(() => {
          debounceRef.current = undefined;
          void saveUnsaved();
        }, 600);
      }
    },
    [saveUnsaved],
  );

  const updateDraft = useCallback(
    (patch: Partial<RoutineDraft>, immediate = false) => {
      setDraft((old) => {
        const next = { ...old, ...patch };
        scheduleAutoSave(next, immediate);
        return next;
      });
    },
    [scheduleAutoSave],
  );

  const loadBots = useCallback(
    (peer: Peer, before?: string) => peer.call("bots.list", { before, limit: 50 }),
    [],
  );
  const bots = usePages(loadBots);
  const bot = useRoutineBot(draft.botId);
  const permissions = useRoutinePermissions(draft.botId);
  const folders = useRoutineFolders(
    draft.botId,
    draft.workplace,
    permissions.value?.places,
    (workplace) => updateDraft({ workplace }, true),
  );
  const sources = useTriggerSources(draft.botId);

  const schedulePhrase = useMemo(
    () =>
      routineScheduleSummary(
        {
          ...routine,
          triggers: draft.triggers.map((config, i) => ({
            id: String(i),
            routineId: routine.id,
            config,
            state: {},
            createdAt: routine.createdAt,
          })),
          check: draft.check,
        },
        language,
        t,
      ),
    [routine, draft.triggers, draft.check, language, t],
  );

  const runShortcut = useMemo(
    () => formatShortcut({ key: "Enter", mod: true }, platform),
    [platform],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = platform === "darwin" ? event.metaKey : event.ctrlKey;
      if (mod && event.key === "Enter" && !disabled) {
        event.preventDefault();
        if (draft.check) onCheckNow();
        else onRunNow();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disabled, draft.check, onCheckNow, onRunNow, platform]);

  const checkTarget = draft.check ? routineCheckTarget(draft.check, 60) : null;
  const textFilter = draft.check?.kind === "web" ? draft.check.textFilter : undefined;
  const [lastRun, setLastRun] = useState<{ id: string; at: string | null }>();
  const lastRunAt = lastRun?.id === routine.id ? lastRun.at : undefined;
  const handleLastRunAt = useCallback(
    (at: string | null) => setLastRun({ id: routine.id, at }),
    [routine.id],
  );

  return (
    <div className={styles.detailRoot}>
      {checkSummary?.failureNoticeActive && (
        <div role="alert" className={styles.detailFailureCard}>
          <strong>{t("routines.detail.failedBannerTitle")}</strong>
          <p className={styles.detailFailureText}>
            {t("routines.checkFirst.failureNoticeInline", {
              count: checkSummary.consecutiveFailures,
              reason: routineCheckErrorText(
                checkSummary.lastErrorCode,
                checkSummary.lastErrorMessage,
                t,
              ),
            })}
          </p>
          <div className={styles.detailFailureActions}>
            {routineCheckAccessFixable(checkSummary.lastErrorCode) && (
              <CheckAccessAllowButton routine={routine} onDone={onCheckRan} />
            )}
            <Button variant="primary" disabled={disabled} onClick={onCheckNow}>
              <Icon name="refresh" size={13} />
              <OneLineText>{t("routines.detail.tryAgain")}</OneLineText>
            </Button>
            <Button variant="secondary" onClick={() => setOpenSection("check")}>
              <OneLineText>{t("routines.detail.editSettings")}</OneLineText>
            </Button>
            <span className={styles.note}>{t("routines.detail.failedBannerHint")}</span>
          </div>
        </div>
      )}

      {checkSummary?.noiseSuggestion && (
        <CheckNoiseStrip
          routineId={routine.id}
          suggestion={checkSummary.noiseSuggestion}
          disabled={disabled}
          onDone={onCheckRan}
        />
      )}

      {/* One-sentence natural summary with clickable chips */}
      <div className={styles.sentenceRow}>
        <button
          type="button"
          className={styles.sentenceChip}
          disabled={disabled}
          onClick={() =>
            setOpenSection((cur) =>
              cur === (draft.check ? "check" : "triggers")
                ? null
                : draft.check
                  ? "check"
                  : "triggers",
            )
          }
        >
          <OneLineText>{schedulePhrase}</OneLineText>
          <Icon name="chevron" size={12} />
        </button>

        {draft.check && checkTarget ? (
          <>
            <span className={styles.sentenceWord}>{t("routines.detail.whenCheck")}</span>
            <button
              type="button"
              className={styles.sentenceChip}
              disabled={disabled}
              onClick={() => setOpenSection((cur) => (cur === "check" ? null : "check"))}
            >
              <Icon name="globe" size={13} />
              <OneLineText>{checkTarget}</OneLineText>
              <Icon name="chevron" size={12} />
            </button>
            <span className={styles.sentenceWord}>{t("routines.detail.whenChanged")}</span>
          </>
        ) : (
          <span className={styles.sentenceWord}>{t("routines.detail.let")}</span>
        )}

        <label className={styles.sentenceBotSelect}>
          <BotAvatar
            bot={bot.value ?? undefined}
            size={18}
            label={bot.value?.name ?? draft.botId}
            state="idle"
          />
          <select
            aria-label={t("routines.bot")}
            value={draft.botId}
            disabled={disabled}
            onChange={(e) =>
              updateDraft(
                {
                  botId: e.currentTarget.value,
                  preauth: [],
                  workplace: { kind: "bot" },
                  workflow: null,
                },
                true,
              )
            }
          >
            {bots.rows.map((row) => (
              <option key={row.id} value={row.id} disabled={!!row.archivedAt}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
        <span className={styles.sentenceWord}>{t("routines.detail.doLabel")}</span>
      </div>

      {/* Instructions textarea with auto-save */}
      <textarea
        className={styles.detailInstructions}
        aria-label={t("routines.instructions")}
        rows={3}
        maxLength={4000}
        disabled={disabled}
        value={draft.instructions}
        onChange={(e) => updateDraft({ instructions: e.currentTarget.value })}
        onBlur={() => {
          clearTimeout(debounceRef.current);
          debounceRef.current = undefined;
          void saveUnsaved();
        }}
      />

      {/* Next / Last status + Run now CTA */}
      <div className={styles.detailActionBar}>
        <div className={styles.detailStatusMeta}>
          {textFilter ? (
            <span className={styles.note}>
              {t("routines.detail.textFilterHint", { filter: textFilter })}{" "}
              <button
                type="button"
                className={styles.inlineLink}
                onClick={() => setOpenSection("check")}
              >
                {t("routines.detail.changeSection")}
              </button>
            </span>
          ) : (
            <span className={styles.note}>
              {checkSummary?.lastCheckedAt
                ? `${t("routines.checkFirst.lastCheck")}: ${routineTime(checkSummary.lastCheckedAt, language)}`
                : `${t("routines.last")}: ${lastRunAt ? routineTime(lastRunAt, language) : t("routines.none")}`}
            </span>
          )}
        </div>
        <Button
          variant="secondary"
          disabled={disabled || bot.blocked}
          title={runShortcut}
          onClick={draft.check ? onCheckNow : onRunNow}
        >
          <Icon name="play" size={12} />
          <OneLineText>
            {t(draft.check ? "routines.detail.checkNow" : "routines.runNow")}
          </OneLineText>
          <kbd className={styles.shortcutHint}>{runShortcut}</kbd>
        </Button>
      </div>

      {saveError && (
        <p role="alert" className={styles.error}>
          {t(saveError)}
        </p>
      )}

      {/* Run History FIRST (above settings) */}
      <RunHistory
        routineId={routine.id}
        botId={routine.botId}
        checkSummary={checkSummary}
        onLastRunAt={handleLastRunAt}
        compact
      />

      {/* Compact Settings Rows */}
      <section className={styles.detailSettingsSection}>
        <h3>{t("routines.detail.settingsTitle")}</h3>
        <div className={styles.detailSettingsCard}>
          {/* Check-first row */}
          <div className={styles.detailSettingItem}>
            <button
              type="button"
              className={styles.detailSettingRow}
              aria-expanded={openSection === "check"}
              onClick={() => setOpenSection((cur) => (cur === "check" ? null : "check"))}
            >
              <IconTile icon="bolt" tone="teal" size="sm" />
              <div className={styles.detailSettingText}>
                <strong>{t("routines.checkFirst.title")}</strong>
                <small>{t("routines.checkFirst.subtitle")}</small>
              </div>
              <Icon
                name="chevronRight"
                size={14}
                style={{ transform: openSection === "check" ? "rotate(90deg)" : undefined }}
              />
            </button>
            {openSection === "check" && (
              <div className={styles.detailSettingBody}>
                <RoutineCheckSection
                  savedId={routine.id}
                  savedCheck={routine.check}
                  botId={draft.botId}
                  workplace={draft.workplace}
                  value={draft.check}
                  checkSummary={checkSummary}
                  disabled={disabled}
                  onChange={(next: RoutineCheck | null) => updateDraft({ check: next }, true)}
                  onCheckRan={onCheckRan}
                />
              </div>
            )}
          </div>

          {/* Triggers row */}
          <div className={styles.detailSettingItem}>
            <button
              type="button"
              className={styles.detailSettingRow}
              aria-expanded={openSection === "triggers"}
              onClick={() => setOpenSection((cur) => (cur === "triggers" ? null : "triggers"))}
            >
              <IconTile icon="clock" tone="orange" size="sm" />
              <div className={styles.detailSettingText}>
                <strong>{t("routines.detail.triggerPickerTitle")}</strong>
                <small>{schedulePhrase}</small>
              </div>
              <Icon
                name="chevronRight"
                size={14}
                style={{ transform: openSection === "triggers" ? "rotate(90deg)" : undefined }}
              />
            </button>
            {openSection === "triggers" && (
              <div className={styles.detailSettingBody}>
                <TriggerEditor
                  botId={draft.botId}
                  sources={sources}
                  disabled={disabled}
                  allowEmpty={draft.check != null}
                  values={draft.triggers}
                  change={(triggers) => updateDraft({ triggers }, true)}
                />
              </div>
            )}
          </div>

          {/* Permissions row */}
          {bot.value?.kind !== "agent" && (
            <div className={styles.detailSettingItem}>
              <button
                type="button"
                className={styles.detailSettingRow}
                aria-expanded={openSection === "permissions"}
                onClick={() =>
                  setOpenSection((cur) => (cur === "permissions" ? null : "permissions"))
                }
              >
                <IconTile icon="shield" tone="blue" size="sm" />
                <div className={styles.detailSettingText}>
                  <strong>{t("routines.detail.directPermissions")}</strong>
                  <small>{t("routines.detail.directPermissionsHint")}</small>
                </div>
                <Icon
                  name="chevronRight"
                  size={14}
                  style={{ transform: openSection === "permissions" ? "rotate(90deg)" : undefined }}
                />
              </button>
              {openSection === "permissions" && (
                <div className={styles.detailSettingBody}>
                  <RoutinePermissionsSection
                    routineId={routine.id}
                    routineName={draft.name}
                    botId={draft.botId}
                    draftPreauth={draft.preauth}
                    permissions={permissions.value?.permissions}
                    disabled={disabled}
                    saved={routine}
                    onPendingAutoApproveChange={() => {}}
                    onDraftPreauthChange={(preauth) => updateDraft({ preauth }, true)}
                    onAutoApproveUpdated={onAutoApproveUpdated}
                    onPreauthUpdated={onPreauthUpdated}
                  />
                </div>
              )}
            </div>
          )}

          {/* More settings row */}
          <div className={styles.detailSettingItem}>
            <button
              type="button"
              className={styles.detailSettingRow}
              aria-expanded={openSection === "more"}
              onClick={() => setOpenSection((cur) => (cur === "more" ? null : "more"))}
            >
              <IconTile icon="more" tone="neutral" size="sm" />
              <div className={styles.detailSettingText}>
                <strong>{t("routines.moreSettings")}</strong>
                <small>
                  {t(`routines.summary.missed.${draft.missedPolicy ?? "global"}`)} ·{" "}
                  {t("routines.summary.duration", { minutes: draft.maxDurationMin })}
                </small>
              </div>
              <Icon
                name="chevronRight"
                size={14}
                style={{ transform: openSection === "more" ? "rotate(90deg)" : undefined }}
              />
            </button>
            {openSection === "more" && (
              <div className={styles.detailSettingBody}>
                <OptionRow
                  icon="folder"
                  tone="amber"
                  label={t("routines.workplace")}
                  note={t("workspace.boundaryNote")}
                >
                  {folders.model ? (
                    <FolderPicker
                      model={folders.model}
                      variant="field"
                      inherit={folders.inherit}
                      disabled={disabled || action.disabled || !draft.botId}
                      heading={t("routines.folders.title")}
                    />
                  ) : (
                    <span className={styles.note}>{t("common.loading")}</span>
                  )}
                </OptionRow>
                <RoutineOptions draft={draft} change={(patch) => updateDraft(patch, true)} />
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
