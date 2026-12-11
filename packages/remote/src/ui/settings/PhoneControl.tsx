import type { PhoneControlSet, PhoneControlView } from "@pibot/remote-contract";
import {
  SettingsEmpty,
  SettingsLine,
  SettingsRow,
  SettingsSection,
  useRpc,
  useT,
} from "@pibot/renderer-kit";
import { Button, Switch } from "@pibot/ui";
import { useCallback, useEffect, useState } from "react";
import styles from "./remote.module.css";

/**
 * 「Bot 操作手机」: one switch per phone and one for phones reached through Pinky. Turning one on
 * first shows what Bots may do, what always asks, what is never touched and where to undo it.
 * A minimal first version for review; the layout follows the rest of the devices page.
 */
export function PhoneControlSettings() {
  const t = useT();
  const { peer } = useRpc();
  const [view, setView] = useState<PhoneControlView>();
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<{ set: PhoneControlSet; name: string }>();

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!peer) return;
      try {
        setView(await peer.call("remote.phoneControl.get", undefined, signal ? { signal } : {}));
        setFailed(false);
      } catch {
        if (!signal?.aborted) setFailed(true);
      }
    },
    [peer],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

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

  const phones = view?.phones ?? [];
  return (
    <SettingsSection title={t("remote.phoneControl.title")}>
      <SettingsLine>{t("remote.phoneControl.note")}</SettingsLine>
      {failed && (
        <SettingsLine
          role="alert"
          tone="danger"
          action={
            <Button variant="secondary" onClick={() => void load()}>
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
            <SettingsLine>{t("remote.phoneControl.pinkyNote")}</SettingsLine>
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
                  ? "remote.phoneControl.viaPinky"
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
                      time: new Date(phone.lastUsedAt).toLocaleString(),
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
      {view && !phones.length && (
        <SettingsEmpty icon="phone" title={t("remote.phoneControl.empty")} />
      )}
      {view && (
        <SettingsRow
          icon="plug"
          tone="violet"
          label={t("remote.phoneControl.pinky")}
          note={
            view.pinky.status === "installed"
              ? undefined
              : t(
                  view.pinky.status === "unsupported_platform"
                    ? "remote.phoneControl.pinkyUnsupported"
                    : "remote.phoneControl.pinkyMissing",
                )
          }
          info={t("remote.phoneControl.pinkyNote")}
        >
          <Switch
            label={t("remote.phoneControl.pinky")}
            checked={view.pinky.allowed}
            disabled={saving || (view.pinky.status !== "installed" && !view.pinky.allowed)}
            onCheckedChange={(allowed) => change({ pinky: true, allowed }, "Pinky")}
          />
        </SettingsRow>
      )}
    </SettingsSection>
  );
}
