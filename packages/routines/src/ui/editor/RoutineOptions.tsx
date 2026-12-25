import {
  type RoutineDraft,
  RoutineOutputFolderSchema,
  RoutineWebhookDeliverySchema,
} from "@pibot/protocol";
import { useRpc, useSettings } from "@pibot/renderer-kit";
import { Button, type IconName, IconTile, SegmentedControl, Switch, type Tone } from "@pibot/ui";
import { type ReactNode, useState } from "react";
import styles from "../shell/routines.module.css";

/** 运行方式: one row per option — coloured tile, name and note, control on the right. */
export function OptionRow({
  icon,
  tone,
  label,
  note,
  control,
  children,
}: {
  icon: IconName;
  tone: Tone;
  label: ReactNode;
  note?: ReactNode;
  control?: ReactNode;
  /** Full-width content under the row (a folder picker, the output folder fields). */
  children?: ReactNode;
}) {
  return (
    <div className={styles.optRow}>
      <IconTile icon={icon} tone={tone} size="lg" />
      <div className={styles.optText}>
        <strong>{label}</strong>
        {note && <small>{note}</small>}
      </div>
      {control}
      {children && <div className={styles.optBody}>{children}</div>}
    </div>
  );
}

/** Where each period's results go, relative to the task's own folder. */
function OutputOptions({
  draft,
  change,
}: {
  draft: RoutineDraft;
  change(patch: Partial<RoutineDraft>): void;
}) {
  const { t } = useSettings();
  const output = draft.output;
  const [folder, setFolder] = useState(output.folder ?? "");
  const invalid = folder.trim() !== "" && !RoutineOutputFolderSchema.safeParse(folder).success;
  return (
    <OptionRow
      icon="archive"
      tone="teal"
      label={t("routines.output")}
      note={t("routines.output.enabled")}
      control={
        <Switch
          label={t("routines.output.enabled")}
          checked={output.enabled}
          onCheckedChange={(enabled) => change({ output: { ...output, enabled } })}
        />
      }
    >
      {output.enabled && (
        <>
          <label className={styles.field}>
            {t("routines.output.folder")}
            <input
              value={folder}
              placeholder={t("routines.output.folderDefault", { name: draft.name || "…" })}
              aria-invalid={invalid}
              onChange={(e) => {
                const value = e.currentTarget.value;
                setFolder(value);
                const parsed = RoutineOutputFolderSchema.safeParse(value);
                if (!value.trim()) change({ output: { ...output, folder: null } });
                else if (parsed.success) change({ output: { ...output, folder: parsed.data } });
              }}
            />
          </label>
          <div className={styles.field}>
            <span className={styles.label}>{t("routines.output.period")}</span>
            <div className={styles.chips}>
              {(["auto", "day", "week", "month"] as const).map((period) => (
                <button
                  key={period}
                  type="button"
                  className={styles.chip}
                  aria-pressed={output.period === period}
                  onClick={() => change({ output: { ...output, period } })}
                >
                  {t(`routines.output.period.${period}`)}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
      {invalid && (
        <p className={styles.error} role="alert">
          {t("routines.output.folderInvalid")}
        </p>
      )}
      <p className={styles.note}>{t("routines.output.note")}</p>
    </OptionRow>
  );
}
// Only the scheme typed so far (or prefilled): not an address yet, so no error while typing.
const SCHEME_ONLY_URL = /^https?:\/\/$/i;

function WebhookDeliveryOptions({
  draft,
  change,
}: {
  draft: RoutineDraft;
  change(patch: Partial<RoutineDraft>): void;
}) {
  const { t } = useSettings();
  const { peer } = useRpc();
  const delivery = draft.webhookDelivery ?? null;
  const [urlInput, setUrlInput] = useState(delivery?.url ?? "");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    httpStatus: number | null;
    errorCode: string | null;
    durationMs: number;
  } | null>(null);

  const enabled = delivery !== null;
  const parsed = delivery
    ? RoutineWebhookDeliverySchema.safeParse({ ...delivery, url: urlInput })
    : null;
  const trimmedUrl = urlInput.trim();
  const hasUrlBody = trimmedUrl !== "" && !SCHEME_ONLY_URL.test(trimmedUrl);
  const urlInvalid = enabled && hasUrlBody && !parsed?.success;

  const runTest = async () => {
    if (!peer || !parsed?.success) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await peer.call("routines.webhookDelivery.test", {
        delivery: parsed.data,
        botId: draft.botId,
        ...(draft.name.trim() ? { routineName: draft.name.trim() } : {}),
      });
      setTestResult(res);
    } catch {
      setTestResult({ ok: false, httpStatus: null, errorCode: "network_failed", durationMs: 0 });
    } finally {
      setTesting(false);
    }
  };

  return (
    <OptionRow
      icon="link"
      tone="blue"
      label={t("routines.webhookDelivery")}
      note={t("routines.webhookDelivery.note")}
      control={
        <Switch
          label={t("routines.webhookDelivery")}
          checked={enabled}
          onCheckedChange={(checked) => {
            setTestResult(null);
            if (checked) {
              const initialUrl = urlInput.trim() || "https://";
              setUrlInput(initialUrl);
              change({
                webhookDelivery: {
                  url: initialUrl,
                  format: "generic",
                  on: "always",
                  allowLocal: false,
                },
              });
            } else {
              change({ webhookDelivery: null });
            }
          }}
        />
      }
    >
      {delivery && (
        <>
          <label className={styles.field}>
            {t("routines.webhookDelivery.url")}
            <input
              type="url"
              className={styles.monoInput}
              placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
              value={urlInput}
              aria-invalid={urlInvalid}
              onChange={(e) => {
                const nextUrl = e.currentTarget.value;
                setUrlInput(nextUrl);
                setTestResult(null);
                change({ webhookDelivery: { ...delivery, url: nextUrl.trim() } });
              }}
            />
          </label>
          {urlInvalid && (
            <p className={styles.error} role="alert">
              {t("routines.webhookDelivery.urlInvalid")}
            </p>
          )}
          <div className={styles.field}>
            <span className={styles.label}>{t("routines.webhookDelivery.format")}</span>
            <div className={styles.chips}>
              {(["generic", "feishu", "dingtalk", "slack"] as const).map((format) => (
                <button
                  key={format}
                  type="button"
                  className={styles.chip}
                  aria-pressed={delivery.format === format}
                  onClick={() => {
                    setTestResult(null);
                    change({ webhookDelivery: { ...delivery, format } });
                  }}
                >
                  {t(`routines.webhookDelivery.format.${format}`)}
                </button>
              ))}
            </div>
          </div>
          <div className={styles.field}>
            <span className={styles.label}>{t("routines.webhookDelivery.on")}</span>
            <div className={styles.chips}>
              {(["always", "on_attention", "on_error"] as const).map((on) => (
                <button
                  key={on}
                  type="button"
                  className={styles.chip}
                  aria-pressed={delivery.on === on}
                  onClick={() => change({ webhookDelivery: { ...delivery, on } })}
                >
                  {t(`routines.webhookDelivery.on.${on}`)}
                </button>
              ))}
            </div>
          </div>
          <div className={styles.switchRow}>
            <span>{t("routines.webhookDelivery.allowLocal")}</span>
            <Switch
              label={t("routines.webhookDelivery.allowLocal")}
              checked={delivery.allowLocal}
              onCheckedChange={(allowLocal) => {
                setTestResult(null);
                change({ webhookDelivery: { ...delivery, allowLocal } });
              }}
            />
          </div>
          <div className={styles.row}>
            <Button
              variant="secondary"
              disabled={testing || !parsed?.success || !peer}
              onClick={() => void runTest()}
            >
              {t(testing ? "routines.webhookDelivery.testing" : "routines.webhookDelivery.test")}
            </Button>
            {testResult && (
              <span className={testResult.ok ? styles.statusOk : styles.error} role="status">
                {testResult.ok
                  ? t("routines.webhookDelivery.testOk", {
                      status: testResult.httpStatus ?? 200,
                      ms: testResult.durationMs,
                    })
                  : t("routines.webhookDelivery.testFailed", {
                      reason: webhookFailureText(testResult, t),
                    })}
              </span>
            )}
          </div>
        </>
      )}
    </OptionRow>
  );
}
/** The reason in words; a server's own refusal keeps its status number, which its owner can look up. */
function webhookFailureText(
  result: { httpStatus: number | null; errorCode: string | null },
  t: ReturnType<typeof useSettings>["t"],
) {
  // Feishu and DingTalk refuse with HTTP 200 and a number of their own.
  if (result.errorCode?.startsWith("refused_"))
    return t("routines.webhookDelivery.error.refused", {
      code: result.errorCode.slice("refused_".length),
    });
  switch (result.errorCode) {
    case "private_address_denied":
    case "cloud_metadata_denied":
    case "pibot_local_service_denied":
    case "dns_failed":
    case "timeout":
    case "redirect_blocked":
    case "unsupported_url":
      return t(`routines.webhookDelivery.error.${result.errorCode}`);
    default:
      return result.httpStatus === null
        ? t("routines.webhookDelivery.error.network_failed")
        : t("routines.webhookDelivery.error.http", { status: result.httpStatus });
  }
}
export function RoutineOptions({
  draft,
  change,
}: {
  draft: RoutineDraft;
  change(patch: Partial<RoutineDraft>): void;
}) {
  const { t } = useSettings();
  return (
    <>
      <OptionRow
        icon="refresh"
        tone="pink"
        label={t("routines.carry")}
        control={
          <Switch
            label={t("routines.carry")}
            checked={draft.carryLastResult}
            onCheckedChange={(carryLastResult) => change({ carryLastResult })}
          />
        }
      />
      <OutputOptions draft={draft} change={change} />
      <OptionRow
        icon="message"
        tone="violet"
        label={t("routines.notify")}
        control={
          <SegmentedControl
            className={styles.seg}
            label={t("routines.notify")}
            value={draft.notify}
            options={(["always", "on_attention", "never"] as const).map((v) => ({
              value: v,
              label: t(`routines.notify.${v}`),
            }))}
            onValueChange={(notify) => change({ notify })}
          />
        }
      />
      <WebhookDeliveryOptions draft={draft} change={change} />
      <OptionRow
        icon="clock"
        tone="orange"
        label={t("routines.duration")}
        control={
          <input
            required
            type="number"
            className={styles.small}
            aria-label={t("routines.duration")}
            min={5}
            max={120}
            value={draft.maxDurationMin}
            onChange={(e) => change({ maxDurationMin: e.currentTarget.valueAsNumber })}
          />
        }
      />
      <OptionRow
        icon="moon"
        tone="amber"
        label={t("routines.missed")}
        note={t("routines.missed.residentNote")}
      >
        <div className={styles.chips}>
          {(["global", "catchup", "skip", "ask"] as const).map((v) => (
            <button
              key={v}
              type="button"
              className={styles.chip}
              aria-pressed={(draft.missedPolicy ?? "global") === v}
              onClick={() => change({ missedPolicy: v === "global" ? null : v })}
            >
              {t(`routines.missed.${v}`)}
            </button>
          ))}
        </div>
      </OptionRow>
      <OptionRow
        icon="power"
        tone="green"
        label={t("routines.enabled")}
        control={
          <Switch
            label={t("routines.enabled")}
            checked={draft.enabled}
            onCheckedChange={(enabled) => change({ enabled })}
          />
        }
      />
    </>
  );
}
