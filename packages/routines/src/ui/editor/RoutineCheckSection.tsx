import { routineCheckErrorText, routineCheckStatsLine } from "@pibot/client-core";
import {
  CheckUrlSchema,
  type RoutineCheck,
  type RoutineCheckNowResult,
  RoutineCheckSchema,
  type RoutineCheckSummary,
  type RoutineDraft,
} from "@pibot/protocol";
import { useRpc, useSettings, waitRpc } from "@pibot/renderer-kit";
import { Button, Icon, Switch } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import { routineTime } from "../format-time.ts";
import { routineError, useRoutineAction } from "../shell/remote.ts";
import styles from "../shell/routines.module.css";
import { type CheckAccessCard, CheckAccessConfirmModal } from "./CheckAccessConfirmModal.tsx";
import { withCheckAccess } from "./check-access.ts";

type StandardKind = "web" | "feed" | "status";
const STANDARD_KINDS: readonly StandardKind[] = ["web", "feed", "status"];
const COMMAND_MODES = ["exit_or_output", "exit_nonzero", "output_changed"] as const;
const STATUS_METHODS = ["HEAD", "GET"] as const;
const KEYWORD_MODES = ["present", "absent"] as const;
const CHECK_NOW_TIMEOUT_MS = 65_000;

function defaultCheck(
  kind: RoutineCheck["kind"],
  prevUrl: string,
  prevCommand: string,
  prevInterval?: number,
): RoutineCheck {
  const interval = Number.isFinite(prevInterval) ? Math.trunc(prevInterval as number) : 5;
  if (kind === "web") return { kind: "web", url: prevUrl, intervalMin: Math.max(5, interval) };
  if (kind === "feed") return { kind: "feed", url: prevUrl, intervalMin: Math.max(5, interval) };
  if (kind === "status") {
    return {
      kind: "status",
      url: prevUrl,
      method: "HEAD",
      intervalMin: Math.max(5, interval),
      keywordMode: "present",
    };
  }
  return {
    kind: "command",
    command: prevCommand,
    intervalMin: Math.max(1, interval),
    mode: "exit_or_output",
  };
}

export interface RoutineCheckSectionProps {
  savedId?: string;
  savedCheck?: RoutineCheck | null;
  botId: string;
  workplace: RoutineDraft["workplace"];
  value: RoutineCheck | null | undefined;
  checkSummary?: RoutineCheckSummary | null;
  /** Increases each time a save was refused for a missing or invalid address. */
  revealUrl?: number;
  disabled?: boolean;
  onChange(next: RoutineCheck | null): void;
  onCheckRan?(): void;
}

export function RoutineCheckSection({
  savedId,
  savedCheck,
  botId,
  workplace,
  value,
  checkSummary,
  revealUrl = 0,
  disabled = false,
  onChange,
  onCheckRan,
}: RoutineCheckSectionProps) {
  const { peer } = useRpc();
  const { t, language } = useSettings();
  const lastUrl = useRef(value && value.kind !== "command" ? value.url : "");
  const lastCommand = useRef(value && value.kind === "command" ? value.command : "");
  const [advancedOpen, setAdvancedOpen] = useState(value?.kind === "command");
  const [latencyText, setLatencyText] = useState(() =>
    value?.kind === "status" && value.maxLatencyMs !== undefined
      ? String(value.maxLatencyMs / 1000)
      : "",
  );
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<RoutineCheckNowResult>();
  const summary = testResult?.summary;
  const preview =
    value?.kind === "web" && summary?.startsWith("--- a/")
      ? summary
          .split("\n")
          .slice(3)
          .filter((line) => line !== "\\ No newline at end of file")
          .join("\n")
          .trimEnd()
      : summary;
  const [testError, setTestError] = useState<ReturnType<typeof routineError>>();
  const noiseAction = useRoutineAction();
  const [accessCard, setAccessCard] = useState<CheckAccessCard>();
  const [accessRefusal, setAccessRefusal] = useState<string>();
  const controllerRef = useRef<AbortController | null>(null);
  const urlRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (value?.kind === "command") {
      lastCommand.current = value.command;
      setAdvancedOpen(true);
    } else if (value) {
      lastUrl.current = value.url;
    }
  }, [value]);

  const target = value?.kind === "command" ? value.command : value?.url;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the target is the trigger, not an input
  useEffect(() => {
    // A result or refusal belongs to the address it was about; it would read as a verdict on the new one.
    setTestResult(undefined);
    setTestError(undefined);
    setAccessRefusal(undefined);
  }, [target]);

  const enabled = value != null;
  const parsed = value ? RoutineCheckSchema.safeParse(value) : undefined;
  const urlInvalid =
    value != null &&
    value.kind !== "command" &&
    value.url.trim() !== "" &&
    !CheckUrlSchema.safeParse(value.url).success;
  const urlMissing =
    revealUrl > 0 && value != null && value.kind !== "command" && !value.url.trim();

  useEffect(() => {
    if (revealUrl === 0) return;
    const input = urlRef.current;
    if (!input) return;
    input.scrollIntoView({ block: "center", behavior: "smooth" });
    input.focus({ preventScroll: true });
  }, [revealUrl]);

  const latencySec = latencyText.trim() === "" ? undefined : Number(latencyText);
  const latencyInvalid =
    value?.kind === "status" &&
    latencyText.trim() !== "" &&
    (!Number.isFinite(latencySec) || (latencySec as number) < 0.5 || (latencySec as number) > 20);

  const switchKind = (kind: RoutineCheck["kind"]) => {
    if (value?.kind === kind) return;
    setTestResult(undefined);
    setTestError(undefined);
    const next = defaultCheck(kind, lastUrl.current, lastCommand.current, value?.intervalMin);
    if (next.kind === "status") {
      setLatencyText(next.maxLatencyMs !== undefined ? String(next.maxLatencyMs / 1000) : "");
    }
    if (kind === "command") setAdvancedOpen(true);
    onChange(next);
  };

  const runCheckNow = async (confirmed?: RoutineCheck) => {
    if (!peer || !parsed?.success || !botId || disabled || testing) return;
    const check = confirmed ?? parsed.data;
    controllerRef.current?.abort();
    const owner = new AbortController();
    controllerRef.current = owner;
    setTesting(true);
    setTestError(undefined);
    setAccessRefusal(undefined);
    try {
      const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(CHECK_NOW_TIMEOUT_MS)]);
      const sameAsSaved =
        !!savedId && !!savedCheck && JSON.stringify(savedCheck) === JSON.stringify(check);
      // A trial of an unsaved local-network or "ask" address needs the same card as saving.
      if (!sameAsSaved && !confirmed && check.kind !== "command") {
        const needs = await waitRpc(
          () =>
            peer.call("routines.checkAccess", {
              botId,
              ...(savedId ? { routineId: savedId } : {}),
              check,
              workplace,
            }),
          signal,
        );
        if (owner.signal.aborted) return;
        if (needs.status === "refused") {
          setAccessRefusal(t(`routines.checkFirst.error.${needs.reason}`));
          return;
        }
        if (needs.status === "confirm") {
          setAccessCard(needs);
          return;
        }
      }
      // Checking the saved check is a real check: it records the new baseline, so a change it
      // finds must wake the Bot now, as Retry on the routine card does. Otherwise the change
      // would be consumed here and the next scheduled check would see nothing new.
      const params = savedId
        ? sameAsSaved
          ? { id: savedId, wakeOnChange: true }
          : { id: savedId, check }
        : { botId, check, workplace };
      const result = await waitRpc(() => peer.call("routines.checkNow", params), signal);
      if (owner.signal.aborted) return;
      setTestResult(result);
      if (sameAsSaved) onCheckRan?.();
    } catch (error) {
      if (!owner.signal.aborted) setTestError(routineError(error));
    } finally {
      if (!owner.signal.aborted) setTesting(false);
    }
  };

  const intervalValue = value && Number.isFinite(value.intervalMin) ? value.intervalMin : "";
  const parseInterval = (raw: string) => (raw === "" ? Number.NaN : Math.trunc(Number(raw)));
  const noiseRules = value?.kind === "web" && savedId ? (checkSummary?.noiseRules ?? []) : [];

  const restoreNoiseRule = (ruleId: string) => {
    if (!peer || !savedId || disabled || noiseAction.disabled) return;
    void noiseAction
      .run(() => peer.call("routines.checkNoise.restore", { id: savedId, ruleId }))
      .then((result) => {
        if (result) onCheckRan?.();
      });
  };

  return (
    <section className={styles.formCard} data-mark="teal">
      <div className={styles.checkHeader}>
        <div className={styles.optText}>
          <h2 className={styles.checkHeading}>{t("routines.checkFirst.title")}</h2>
          <small>{t("routines.checkFirst.subtitle")}</small>
        </div>
        <Switch
          label={t("routines.checkFirst.enable")}
          checked={enabled}
          disabled={disabled}
          onCheckedChange={(on) => {
            setTestResult(undefined);
            setTestError(undefined);
            if (!on) {
              onChange(null);
              return;
            }
            onChange(defaultCheck("web", lastUrl.current, lastCommand.current, 5));
          }}
        />
      </div>

      {value && (
        <>
          <div className={styles.field}>
            <span className={styles.label}>{t("routines.checkFirst.kind")}</span>
            <div className={styles.chips}>
              {STANDARD_KINDS.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={styles.chip}
                  aria-pressed={value.kind === kind}
                  disabled={disabled}
                  onClick={() => switchKind(kind)}
                >
                  {t(`routines.checkFirst.kind.${kind}`)}
                </button>
              ))}
            </div>
          </div>

          {value.kind !== "command" && (
            <div className={styles.card}>
              <div className={styles.checkGrid}>
                <label className={styles.field}>
                  {t(
                    value.kind === "feed"
                      ? "routines.checkFirst.feedUrl"
                      : "routines.checkFirst.url",
                  )}
                  <input
                    ref={urlRef}
                    type="url"
                    required
                    maxLength={2048}
                    aria-invalid={urlInvalid || urlMissing}
                    placeholder={t(
                      value.kind === "feed"
                        ? "routines.checkFirst.feedUrlPlaceholder"
                        : "routines.checkFirst.urlPlaceholder",
                    )}
                    value={value.url}
                    onChange={(e) => {
                      lastUrl.current = e.currentTarget.value;
                      onChange({ ...value, url: e.currentTarget.value });
                    }}
                  />
                </label>
                <label className={styles.field}>
                  {t("routines.checkFirst.interval")}
                  <input
                    type="number"
                    required
                    min={5}
                    max={1440}
                    className={styles.small}
                    value={intervalValue}
                    onChange={(e) =>
                      onChange({ ...value, intervalMin: parseInterval(e.currentTarget.value) })
                    }
                  />
                </label>
              </div>
              {(urlInvalid || urlMissing) && (
                <p role="alert" className={styles.error}>
                  {t(
                    urlMissing
                      ? value.kind === "feed"
                        ? "routines.checkFirst.feedUrlRequired"
                        : "routines.checkFirst.urlRequired"
                      : "routines.checkFirst.urlInvalid",
                  )}
                </p>
              )}
              <p className={styles.note}>{t("routines.checkFirst.intervalHintWeb")}</p>

              {value.kind === "web" && (
                <>
                  <details
                    className={styles.ledger}
                    open={Boolean(value.selector || value.textFilter)}
                  >
                    <summary>{t("routines.checkFirst.webMore")}</summary>
                    <div className={styles.grid}>
                      <label className={styles.field}>
                        {t("routines.checkFirst.selector")}
                        <input
                          maxLength={300}
                          placeholder={t("routines.checkFirst.selectorPlaceholder")}
                          value={value.selector ?? ""}
                          onChange={(e) => {
                            const next = e.currentTarget.value;
                            onChange({
                              ...value,
                              selector: next.trim() ? next : undefined,
                            });
                          }}
                        />
                      </label>
                      <label className={styles.field}>
                        {t("routines.checkFirst.textFilter")}
                        <input
                          maxLength={300}
                          placeholder={t("routines.checkFirst.textFilterPlaceholder")}
                          value={value.textFilter ?? ""}
                          onChange={(e) => {
                            const next = e.currentTarget.value;
                            onChange({
                              ...value,
                              textFilter: next.trim() ? next : undefined,
                            });
                          }}
                        />
                      </label>
                    </div>
                  </details>
                  {noiseRules.length > 0 && (
                    <div className={styles.checkNoiseListBox}>
                      <div className={styles.optText}>
                        <strong>
                          {t("routines.checkFirst.noiseListTitle", { count: noiseRules.length })}
                        </strong>
                        <small>{t("routines.checkFirst.noiseListHint")}</small>
                      </div>
                      <ul className={styles.checkNoiseList}>
                        {noiseRules.map((rule) => (
                          <li key={rule.id} className={styles.checkNoiseRow}>
                            <div className={styles.checkNoiseRowMeta}>
                              <span className={styles.checkNoiseSample}>{rule.sample}</span>
                              <span className={styles.checkNoiseTag}>
                                {t(`routines.checkFirst.noiseSource.${rule.source}`)}
                              </span>
                            </div>
                            <Button
                              variant="secondary"
                              disabled={disabled || noiseAction.disabled}
                              onClick={() => restoreNoiseRule(rule.id)}
                            >
                              {t("routines.checkFirst.noiseRestore")}
                            </Button>
                          </li>
                        ))}
                      </ul>
                      {noiseAction.error && (
                        <p role="alert" className={styles.error}>
                          {t(noiseAction.error)}
                        </p>
                      )}
                    </div>
                  )}
                  <p className={styles.note}>{t("routines.checkFirst.webNote")}</p>
                </>
              )}

              {value.kind === "feed" && (
                <p className={styles.note}>{t("routines.checkFirst.feedNote")}</p>
              )}

              {value.kind === "status" && (
                <>
                  <div className={styles.field}>
                    <span className={styles.label}>{t("routines.checkFirst.method")}</span>
                    <div className={styles.chips}>
                      {STATUS_METHODS.map((method) => (
                        <button
                          key={method}
                          type="button"
                          className={styles.chip}
                          aria-pressed={value.method === method}
                          disabled={disabled}
                          onClick={() => onChange({ ...value, method })}
                        >
                          {t(`routines.checkFirst.method.${method}`)}
                        </button>
                      ))}
                    </div>
                  </div>
                  <details
                    className={styles.ledger}
                    open={Boolean(value.keyword || value.maxLatencyMs)}
                  >
                    <summary>{t("routines.checkFirst.statusMore")}</summary>
                    <div className={styles.stack}>
                      <div className={styles.grid}>
                        <label className={styles.field}>
                          {t("routines.checkFirst.keyword")}
                          <input
                            maxLength={300}
                            placeholder={t("routines.checkFirst.keywordPlaceholder")}
                            value={value.keyword ?? ""}
                            onChange={(e) => {
                              const next = e.currentTarget.value;
                              onChange({
                                ...value,
                                keyword: next.trim() ? next : undefined,
                              });
                            }}
                          />
                        </label>
                        <label className={styles.field}>
                          {t("routines.checkFirst.maxLatencySec")}
                          <input
                            type="number"
                            step="0.5"
                            min={0.5}
                            max={20}
                            aria-invalid={latencyInvalid}
                            placeholder={t("routines.checkFirst.maxLatencyPlaceholder")}
                            value={latencyText}
                            onChange={(e) => {
                              const raw = e.currentTarget.value;
                              setLatencyText(raw);
                              if (raw.trim() === "") {
                                onChange({ ...value, maxLatencyMs: undefined });
                                return;
                              }
                              const sec = Number(raw);
                              if (Number.isFinite(sec)) {
                                onChange({ ...value, maxLatencyMs: Math.round(sec * 1000) });
                              }
                            }}
                          />
                        </label>
                      </div>
                      {value.keyword && (
                        <>
                          <div className={styles.field}>
                            <span className={styles.label}>
                              {t("routines.checkFirst.keywordMode")}
                            </span>
                            <div className={styles.chips}>
                              {KEYWORD_MODES.map((mode) => (
                                <button
                                  key={mode}
                                  type="button"
                                  className={styles.chip}
                                  aria-pressed={value.keywordMode === mode}
                                  disabled={disabled}
                                  onClick={() => onChange({ ...value, keywordMode: mode })}
                                >
                                  {t(`routines.checkFirst.keywordMode.${mode}`)}
                                </button>
                              ))}
                            </div>
                          </div>
                          <p className={styles.note}>{t("routines.checkFirst.keywordGetHint")}</p>
                        </>
                      )}
                    </div>
                  </details>
                  <p className={styles.note}>{t("routines.checkFirst.statusNote")}</p>
                </>
              )}
            </div>
          )}

          <details
            className={styles.ledger}
            open={advancedOpen}
            onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
          >
            <summary>{t("routines.checkFirst.advancedToggle")}</summary>
            {value.kind !== "command" ? (
              <div className={styles.checkSandboxBox}>
                <p className={styles.note}>{t("routines.checkFirst.commandSandboxNote")}</p>
                <div>
                  <Button
                    variant="secondary"
                    disabled={disabled}
                    onClick={() => switchKind("command")}
                  >
                    <Icon name="terminal" size={14} />
                    {t("routines.checkFirst.kind.command")}
                  </Button>
                </div>
              </div>
            ) : (
              <div className={styles.card}>
                <div className={styles.checkGrid}>
                  <label className={styles.field}>
                    {t("routines.checkFirst.command")}
                    <input
                      required
                      maxLength={2000}
                      className={styles.monoInput}
                      placeholder={t("routines.checkFirst.commandPlaceholder")}
                      value={value.command}
                      onChange={(e) => {
                        lastCommand.current = e.currentTarget.value;
                        onChange({ ...value, command: e.currentTarget.value });
                      }}
                    />
                  </label>
                  <label className={styles.field}>
                    {t("routines.checkFirst.interval")}
                    <input
                      type="number"
                      required
                      min={1}
                      max={1440}
                      className={styles.small}
                      value={intervalValue}
                      onChange={(e) =>
                        onChange({ ...value, intervalMin: parseInterval(e.currentTarget.value) })
                      }
                    />
                  </label>
                </div>
                <p className={styles.note}>{t("routines.checkFirst.intervalHintCommand")}</p>
                <div className={styles.field}>
                  <span className={styles.label}>{t("routines.checkFirst.commandMode")}</span>
                  <div className={styles.chips}>
                    {COMMAND_MODES.map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        className={styles.chip}
                        aria-pressed={value.mode === mode}
                        disabled={disabled}
                        onClick={() => onChange({ ...value, mode })}
                      >
                        {t(`routines.checkFirst.commandMode.${mode}`)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className={styles.checkSandboxBox}>
                  <div className={styles.row}>
                    <Icon name="shield" size={14} />
                    <p className={styles.note}>{t("routines.checkFirst.commandSandboxNote")}</p>
                  </div>
                </div>
              </div>
            )}
          </details>

          <div className={styles.checkResultBox}>
            <div className={styles.row}>
              <div className={styles.optText}>
                <strong>{t("routines.checkFirst.lastCheck")}</strong>
                {checkSummary && <small>{routineCheckStatsLine(checkSummary, t)}</small>}
              </div>
              <Button
                variant="secondary"
                disabled={
                  disabled || !peer || !botId || !parsed?.success || latencyInvalid || testing
                }
                onClick={() => void runCheckNow()}
              >
                <Icon name="refresh" size={13} />
                {t(testing ? "routines.checkFirst.checking" : "routines.checkFirst.checkNow")}
              </Button>
            </div>

            {testError && (
              <p role="alert" className={styles.error}>
                {t(testError)}
              </p>
            )}
            {accessRefusal && (
              <p role="alert" className={styles.error}>
                {accessRefusal}
              </p>
            )}
            {accessCard && (
              <CheckAccessConfirmModal
                needs={accessCard}
                onCancel={() => setAccessCard(undefined)}
                onConfirm={() => {
                  const card = accessCard;
                  setAccessCard(undefined);
                  if (!parsed?.success) return;
                  const confirmed = withCheckAccess(parsed.data, card);
                  onChange(confirmed);
                  void runCheckNow(confirmed);
                }}
              />
            )}

            {testResult ? (
              <div className={styles.checkResultMeta}>
                <div className={styles.row}>
                  <span className={styles.checkOutcome} data-outcome={testResult.outcome}>
                    {t(`routines.checkFirst.outcome.${testResult.outcome}`)}
                  </span>
                  <span className={styles.note}>
                    {[
                      routineTime(testResult.checkedAt, language),
                      t("routines.checkFirst.durationMs", { ms: testResult.durationMs }),
                      testResult.httpStatus != null
                        ? t("routines.checkFirst.httpStatus", { status: testResult.httpStatus })
                        : null,
                      testResult.exitCode != null
                        ? t("routines.checkFirst.exitCode", { code: testResult.exitCode })
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
                {testResult.outcome === "failed" && (
                  <p role="alert" className={styles.error}>
                    {routineCheckErrorText(
                      testResult.errorCode,
                      testResult.errorMessage,
                      t,
                      testResult.httpStatus,
                    )}
                  </p>
                )}
                {preview && <pre className={styles.checkPreview}>{preview}</pre>}
              </div>
            ) : checkSummary?.lastCheckedAt && checkSummary.lastOutcome ? (
              <div className={styles.checkResultMeta}>
                <div className={styles.row}>
                  <span className={styles.checkOutcome} data-outcome={checkSummary.lastOutcome}>
                    {t(`routines.checkFirst.outcome.${checkSummary.lastOutcome}`)}
                  </span>
                  <span className={styles.note}>
                    {routineTime(checkSummary.lastCheckedAt, language)}
                  </span>
                </div>
                {checkSummary.lastOutcome === "failed" && (
                  <p role="alert" className={styles.error}>
                    {routineCheckErrorText(
                      checkSummary.lastErrorCode,
                      checkSummary.lastErrorMessage,
                      t,
                    )}
                  </p>
                )}
              </div>
            ) : (
              <p className={styles.note}>{t("routines.checkFirst.noChecksYet")}</p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
