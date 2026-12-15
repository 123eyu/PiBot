import type { WebhookTrigger } from "@pibot/protocol";
import { useRpc, useSettings } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { useCallback, useEffect, useState } from "react";
import styles from "../shell/routines.module.css";

/** Generates a 128-bit opaque webhook path token (`wh_<32 hex chars>`). */
export function generateWebhookToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `wh_${hex}`;
}

export function WebhookFields({
  value,
  change,
  disabled,
}: {
  value: WebhookTrigger;
  change(next: WebhookTrigger): void;
  disabled?: boolean;
}) {
  const { t } = useSettings();
  const { peer } = useRpc();
  const [info, setInfo] = useState<{ listening: boolean; baseUrl: string | null } | null>(null);
  const [copiedKind, setCopiedKind] = useState<"url" | "curl" | null>(null);

  const loadInfo = useCallback(async () => {
    if (!peer) return;
    try {
      const result = await peer.call("routines.webhook.info", {});
      setInfo({ listening: result.listening, baseUrl: result.baseUrl });
    } catch {
      // Listener info is purely informational; fall back to default loopback preview.
    }
  }, [peer]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const baseUrl = info?.baseUrl ?? "http://127.0.0.1:17890";
  const endpointUrl = `${baseUrl}/hooks/${value.token}`;
  const curlCommand = `curl -X POST "${endpointUrl}" -H "Content-Type: application/json" -d '{"event":"ping"}'`;

  const copyText = (kind: "url" | "curl", text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopiedKind(kind);
        setTimeout(() => setCopiedKind((prev) => (prev === kind ? null : prev)), 1500);
      },
      () => {
        // Clipboard may be unavailable in restricted contexts; ignore safely.
      },
    );
  };

  return (
    <>
      <div className={styles.field}>
        <span className={styles.label}>{t("routines.webhook.url")}</span>
        <code className={styles.checkPreview}>{endpointUrl}</code>
        <div className={styles.row}>
          <Button
            variant="secondary"
            disabled={disabled}
            onClick={() => copyText("url", endpointUrl)}
          >
            {t(copiedKind === "url" ? "routines.webhook.copied" : "routines.webhook.copyUrl")}
          </Button>
          <Button
            variant="secondary"
            disabled={disabled}
            onClick={() => copyText("curl", curlCommand)}
          >
            {t(copiedKind === "curl" ? "routines.webhook.copied" : "routines.webhook.copyCurl")}
          </Button>
          <Button
            variant="ghost"
            disabled={disabled}
            onClick={() => change({ ...value, token: generateWebhookToken() })}
          >
            {t("routines.webhook.rotate")}
          </Button>
        </div>
        {info && !info.listening && (
          <p className={styles.note}>{t("routines.webhook.startsOnSave")}</p>
        )}
      </div>
      <label className={styles.field}>
        {t("routines.webhook.label")}
        <input
          disabled={disabled}
          maxLength={80}
          placeholder={t("routines.webhook.labelPlaceholder")}
          value={value.label ?? ""}
          onChange={(e) => {
            const next = e.currentTarget.value.trim();
            if (next) change({ ...value, label: e.currentTarget.value });
            else {
              const { label: _removed, ...rest } = value;
              change(rest);
            }
          }}
        />
      </label>
      <label className={styles.switchRow}>
        <span>{t("routines.webhook.cooldown")}</span>
        <input
          disabled={disabled}
          type="number"
          className={styles.small}
          min={0}
          max={3600}
          value={value.cooldownSec}
          onChange={(e) => {
            const next = Number.isFinite(e.currentTarget.valueAsNumber)
              ? Math.max(0, Math.min(3600, Math.round(e.currentTarget.valueAsNumber)))
              : 10;
            change({ ...value, cooldownSec: next });
          }}
        />
      </label>
      <p className={styles.note}>{t("routines.webhook.note")}</p>
    </>
  );
}
