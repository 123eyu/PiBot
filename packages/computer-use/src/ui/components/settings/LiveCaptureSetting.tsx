import { SettingsLine, SettingsRow, SettingsSection, useRpc, useT } from "@pibot/renderer-kit";
import { Button, Switch } from "@pibot/ui";
import { useEffect, useState } from "react";
import { computerErrorKey } from "../presentation.ts";

/**
 * Experimental and off by default (ADR-0092): macOS shows its recording icon for as long as the
 * capture runs, so the person chooses it. Rendered only where the build can capture live.
 */
export function LiveCaptureSetting() {
  const t = useT();
  const { peer } = useRpc();
  const [on, setOn] = useState<boolean>();
  const [error, setError] = useState<ReturnType<typeof computerErrorKey>>();
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision is the explicit retry trigger
  useEffect(() => {
    if (!peer) return;
    let active = true;
    peer.call("computer.settings.get", undefined).then(
      (result) => {
        if (active) setOn(result.liveCapture === true);
      },
      (e: unknown) => {
        if (active) setError(computerErrorKey(e));
      },
    );
    return () => {
      active = false;
    };
  }, [peer, revision]);
  const reload = () => {
    setError(undefined);
    setRevision((n) => n + 1);
  };
  const save = async (enabled: boolean) => {
    if (!peer || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await peer.call("computer.settings.liveCapture", { enabled });
      setOn(result.liveCapture === true);
    } catch (e) {
      setError(computerErrorKey(e));
      // The choice may be stored although the host did not confirm it: show what is stored.
      setRevision((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsSection title={t("computerUse.liveCapture.title")}>
      <SettingsRow
        id="settings-live-capture"
        icon="camera"
        tone="violet"
        label={t("computerUse.liveCapture.label")}
        note={t("computerUse.liveCapture.note")}
      >
        <Switch
          label={t("computerUse.liveCapture.label")}
          checked={on === true}
          disabled={on === undefined || busy || !peer}
          onCheckedChange={(enabled) => void save(enabled)}
        />
      </SettingsRow>
      {error && (
        <SettingsLine
          role="alert"
          tone="danger"
          action={
            <Button variant="ghost" onClick={reload}>
              {t("common.retry")}
            </Button>
          }
        >
          {t(error)}
        </SettingsLine>
      )}
    </SettingsSection>
  );
}
