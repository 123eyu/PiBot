import { toIntlLocale } from "@pibot/i18n";
import type { PhoneControlSet, PhoneControlView } from "@pibot/remote-contract";
import {
  SettingsLine,
  SettingsRow,
  SettingsSection,
  useRpc,
  useRpcEvent,
  useSettings,
} from "@pibot/renderer-kit";
import { Button, Switch } from "@pibot/ui";
import { useCallback, useEffect, useState } from "react";
import styles from "./remote.module.css";

/**
 * One switch per phone and one for the optional local connection tool. Turning one on
 * first shows what Bots may do, what always asks, what is never touched and where to undo it.
 * A minimal first version for review; the layout follows the rest of the devices page.
 */
export function PhoneControlSettings({ onPairPhone }: { onPairPhone(): void }) {
  const { t, language } = useSettings();
  const { peer } = useRpc();
  const [view, setView] = useState<PhoneControlView>();
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const [confirm, setConfirm] = useState<{ set: PhoneControlSet; name: string }>();

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!peer) return;
      try {
        const next = await peer.call(
          "remote.phoneControl.get",
          undefined,
          signal ? { signal } : {},
        );
        if (!signal?.aborted) {
          setView(next);
          setFailed(false);
        }
      } catch {
        if (!signal?.aborted) setFailed(true);
      }
    },
    [peer],
  );
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useRpcEvent("devices.changed", refresh);
  useRpcEvent("endpoints.changed", refresh);
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision tracks pairing and phone-side changes.
  useEffect(() => {
    if (saving) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, revision, saving]);

  const save = async (set: PhoneControlSet) => {
    if (!peer) return;
    setSaving(true);
    try {
      setView(await peer.call("remote.phoneControl.set", set));
      setFailed(false);
      setConfirm(undefined);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  // Turning on always goes through the explanation; turning off never asks.
  const change = (set: PhoneControlSet, name: string) =>
    set.allowed ? setConfirm({ set, name }) : void save(set);

  const installed = view?.pinky.status === "installed";
  const phones = (view?.phones ?? []).filter((phone) => phone.driver !== "pinky" || installed);
  const android = phones.filter(
    (phone) => phone.driver === "paired_app" && phone.platform === "android",
  );
  const paired = android.find((phone) => phone.online) ?? android[0];
  const ready = phones.some((phone) => phone.allowed && phone.online && !phone.noteCode);
  const toolName = t("remote.phoneControl.connectionTool");
  return (
    <SettingsSection title={t("remote.phoneControl.title")}>
      <SettingsLine>{t("remote.phoneControl.note")}</SettingsLine>
      {failed && (
        <SettingsLine
          role="alert"
          tone="danger"
          action={
            <Button variant="secondary" onClick={refresh}>
              {t("remote.retry")}
            </Button>
          }
        >
          {t("remote.cap.loadFailed")}
        </SettingsLine>
      )}
      {!view && !failed && <SettingsLine role="status">{t("remote.loading")}</SettingsLine>}
      {confirm && (
        <div
          className={styles.endpointCard}
          role="dialog"
          aria-label={t("remote.phoneControl.title")}
        >
          <h3>{t("remote.phoneControl.confirmTitle", { name: confirm.name })}</h3>
          <SettingsLine>
            <span className={styles.preLine}>{t("remote.phoneControl.confirmBody")}</span>
          </SettingsLine>
          {"pinky" in confirm.set && (
            <SettingsLine>{t("remote.phoneControl.connectionToolConsent")}</SettingsLine>
          )}
          <div className={styles.confirmActions}>
            <Button variant="ghost" disabled={saving} onClick={() => setConfirm(undefined)}>
              {t("remote.phoneControl.cancel")}
            </Button>
            <Button loading={saving} onClick={() => void save(confirm.set)}>
              {t("remote.phoneControl.confirmAllow")}
            </Button>
          </div>
        </div>
      )}
      {phones.map((phone) => {
        const iosPairedApp = phone.driver === "paired_app" && phone.platform === "ios";
        return (
          <SettingsRow
            key={phone.id}
            icon="phone"
            tone="teal"
            label={phone.name}
            note={[
              t(
                phone.driver === "pinky"
                  ? "remote.phoneControl.viaConnectionTool"
                  : "remote.phoneControl.viaApp",
              ),
              ...(iosPairedApp
                ? [t("remote.phoneControl.iosUnsupported")]
                : phone.noteCode
                  ? [t(`remote.phoneControl.noteCode.${phone.noteCode}`)]
                  : phone.online
                    ? phone.note
                      ? [phone.note]
                      : []
                    : [t("remote.phoneControl.offline")]),
              ...(phone.lastUsedAt
                ? [
                    t("remote.phoneControl.lastUsed", {
                      time: new Date(phone.lastUsedAt).toLocaleString(toIntlLocale(language)),
                    }),
                  ]
                : []),
            ].join(" · ")}
          >
            <Switch
              label={t("remote.phoneControl.allowNamed", { name: phone.name })}
              checked={phone.allowed}
              disabled={
                saving ||
                (phone.driver === "pinky" && !view?.pinky.allowed) ||
                (iosPairedApp && !phone.allowed)
              }
              onCheckedChange={(allowed) => change({ phone: phone.id, allowed }, phone.name)}
            />
          </SettingsRow>
        );
      })}
      {view && !ready && (
        <>
          {!phones.length && <SettingsLine>{t("remote.phoneControl.empty")}</SettingsLine>}
          <ol>
            <li>
              {paired
                ? t("remote.phoneControl.setupPaired", { name: paired.name })
                : t("remote.phoneControl.setupPair")}{" "}
              {!paired && (
                <button type="button" className={styles.inlineLink} onClick={onPairPhone}>
                  {t("remote.phoneControl.setupPairLink")}
                </button>
              )}
            </li>
            <li>
              {paired?.noteCode === "switch_off"
                ? t("remote.phoneControl.setupPairedSwitchOff", { name: paired.name })
                : paired?.noteCode === "accessibility_off"
                  ? t("remote.phoneControl.noteCode.accessibility_off")
                  : paired?.online && !paired.noteCode
                    ? t("remote.phoneControl.setupPhoneEnabled", { name: paired.name })
                    : t("remote.phoneControl.setupEnable")}
            </li>
          </ol>
          <SettingsLine>{t("remote.phoneControl.setupIphone")}</SettingsLine>
        </>
      )}
      {installed && (
        <SettingsRow
          icon="plug"
          tone="violet"
          label={toolName}
          note={t("remote.phoneControl.connectionToolDescription")}
        >
          <Switch
            label={toolName}
            checked={view.pinky.allowed}
            disabled={saving}
            onCheckedChange={(allowed) => change({ pinky: true, allowed }, toolName)}
          />
        </SettingsRow>
      )}
    </SettingsSection>
  );
}
