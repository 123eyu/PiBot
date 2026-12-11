import { SettingsRow, useRpc, useT } from "@pibot/renderer-kit";
import { Switch } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";

type Phone = { deviceId: string; name: string; shared: boolean };

/** Only listed, already-paired phones may receive the user's Jev key. */
export function PhoneShares({ disabled }: { disabled: boolean }) {
  const { peer } = useRpc();
  const t = useT();
  const [phones, setPhones] = useState<Phone[]>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const lifetime = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    setPhones(undefined);
    setBusy(false);
    setFailed(false);
    if (!peer) return;
    const scope = new AbortController();
    lifetime.current = scope;
    let read = false;
    let again = false;
    const load = async (): Promise<void> => {
      if (read) {
        again = true;
        return;
      }
      read = true;
      try {
        const page = await peer.call("remote.offline.judgmentShares", undefined, {
          signal: scope.signal,
        });
        if (!scope.signal.aborted) {
          setPhones(page.items);
          setFailed(false);
        }
      } catch {
        if (!scope.signal.aborted) setFailed(true);
      } finally {
        read = false;
        if (again && !scope.signal.aborted) {
          again = false;
          void load();
        }
      }
    };
    void load();
    const off = peer.on("devices.changed", () => void load());
    return () => {
      scope.abort();
      lifetime.current = undefined;
      off();
    };
  }, [peer]);

  const share = async (deviceId: string, judgmentShare: boolean) => {
    const scope = lifetime.current;
    if (!peer || !scope || scope.signal.aborted || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const next = await peer.call(
        "remote.offline.set",
        { deviceId, judgmentShare },
        { signal: scope.signal },
      );
      const judgment = next.judgment;
      if (judgment && !scope.signal.aborted)
        setPhones((old) =>
          old?.map((phone) =>
            phone.deviceId === deviceId ? { ...phone, shared: judgment.shared } : phone,
          ),
        );
    } catch {
      if (!scope.signal.aborted) setFailed(true);
    } finally {
      if (!scope.signal.aborted) setBusy(false);
    }
  };

  return (
    <>
      {failed && <p role="alert">{t("judgment.failed")}</p>}
      {phones?.map((phone) => (
        <SettingsRow
          key={phone.deviceId}
          label={t("judgment.phoneShare")}
          note={`${phone.name} · ${t("judgment.phoneShareNote")}`}
        >
          <Switch
            label={`${t("judgment.phoneShare")} · ${phone.name}`}
            checked={phone.shared}
            disabled={disabled || busy || !peer}
            onCheckedChange={(checked) => void share(phone.deviceId, checked)}
          />
        </SettingsRow>
      ))}
      {phones?.length === 0 && (
        <SettingsRow label={t("judgment.phoneShare")} note={t("judgment.phoneShareEmpty")} />
      )}
    </>
  );
}
