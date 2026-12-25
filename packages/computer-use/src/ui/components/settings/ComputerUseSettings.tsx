import { type Bot, ComputerStopKeySchema } from "@pibot/computer-use-contract/full";
import {
  hostPlatform,
  SettingsHero,
  SettingsLine,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  useRpc,
  useT,
} from "@pibot/renderer-kit";
import { Button, formatShortcut } from "@pibot/ui";
import { type KeyboardEvent, type ReactNode, useEffect, useState } from "react";
import styles from "../computer.module.css";
import { activeComputerState, computerErrorKey, computerStateText } from "../presentation.ts";
import { useComputerStates } from "../state-store.ts";
import { BlocklistSettings, ScreenshotRetention } from "./BlocklistSettings.tsx";
import { LiveCaptureSetting } from "./LiveCaptureSetting.tsx";
import { SystemPermissionRows } from "./SystemPermissions.tsx";

export const STOP_SHORTCUT = {
  darwin: "⌃⌥⌘.",
  other: "Ctrl+Alt+Shift+.",
} as const;
export function stopShortcut(platform: string, key = ".") {
  const mac = platform === "darwin";
  return formatShortcut({ key, control: true, alt: true, mod: mac, shift: !mac }, platform);
}

/** Names for the "who is using it" rows; a failed read falls back to a generic label. */
function useBotNames() {
  const { peer } = useRpc();
  const [bots, setBots] = useState<Bot[]>([]);
  useEffect(() => {
    if (!peer) return;
    let active = true;
    peer
      .call("bots.list", undefined)
      .then((result) => {
        if (active) setBots(result);
      })
      .catch(() => {
        // Advisory only: rows still show "a Bot" and the stop button works by id.
      });
    return () => {
      active = false;
    };
  }, [peer]);
  return new Map(bots.map((bot) => [bot.id, bot.name]));
}

function InUse({ children }: { children: ReactNode }) {
  const t = useT();
  const { peer } = useRpc();
  const states = useComputerStates();
  const names = useBotNames();
  const [stopping, setStopping] = useState<string>();
  const [error, setError] = useState<ReturnType<typeof computerErrorKey>>();
  const active = [...states.values()].filter((state) => activeComputerState(state));
  const stop = async (botId: string) => {
    if (!peer || stopping) return;
    setStopping(botId);
    setError(undefined);
    try {
      await peer.call("computer.stop", { botId });
    } catch (e) {
      setError(computerErrorKey(e));
    } finally {
      setStopping(undefined);
    }
  };
  // Who is operating the computer is the page's hero card.
  return (
    <SettingsSection title={t("computerUse.settings.inUse")} bare>
      {active.map((state) => (
        <SettingsHero
          key={state.botId}
          icon="hand"
          title={t("computerUse.settings.botState", {
            name: names.get(state.botId) ?? t("computerUse.settings.someBot"),
            state: computerStateText(state, t),
          })}
          note={t("computerUse.settings.steps", { count: state.stepCount })}
        >
          <Button
            className={styles.stopButton}
            loading={stopping === state.botId}
            disabled={!peer || !!stopping}
            onClick={() => void stop(state.botId)}
          >
            {t("computerUse.settings.stop")}
          </Button>
        </SettingsHero>
      ))}
      {!active.length && <SettingsHero icon="hand" title={t("computerUse.settings.idle")} />}
      {children}
      {error && (
        <SettingsLine role="alert" tone="danger">
          {t(error)}
        </SettingsLine>
      )}
    </SettingsSection>
  );
}

function StopShortcut() {
  const t = useT();
  const { peer } = useRpc();
  const platform = hostPlatform() ?? "unknown";
  const [key, setKey] = useState(".");
  const [loaded, setLoaded] = useState(false);
  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry refreshes the stored shortcut.
  useEffect(() => {
    if (!peer) return;
    const owner = new AbortController();
    const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(5000)]);
    setError(false);
    setLoaded(false);
    void peer.call("computer.settings.get", undefined, { signal }).then(
      (settings) => {
        if (owner.signal.aborted) return;
        setKey(settings.stopKey ?? ".");
        setLoaded(true);
      },
      () => {
        if (!owner.signal.aborted) setError(true);
      },
    );
    return () => owner.abort();
  }, [peer, retry]);
  const record = async (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording || !peer || saving || event.repeat || event.key === "Tab") return;
    if (event.key === "Enter" || event.key === " ") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      setRecording(false);
      return;
    }
    const candidate = ComputerStopKeySchema.safeParse(
      event.code.startsWith("Key")
        ? event.code.slice(3)
        : event.code.startsWith("Digit")
          ? event.code.slice(5)
          : event.code === "Period"
            ? "."
            : event.key.toUpperCase(),
    );
    if (!candidate.success) return;
    setRecording(false);
    setSaving(true);
    setError(false);
    try {
      const result = await peer.call(
        "computer.settings.stopKey",
        { key: candidate.data },
        { timeoutMs: 6000 },
      );
      if (result.saved) setKey(candidate.data);
      else setError(true);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsSection title={t("computerUse.shortcut.title")}>
      <SettingsRow
        id="settings-stop-shortcut"
        icon="bolt"
        tone="pink"
        label={t("computerUse.shortcut.label")}
        note={t("computerUse.shortcut.note")}
      >
        <kbd className={styles.kbd}>{stopShortcut(platform, key)}</kbd>
        <Button
          variant="secondary"
          disabled={!loaded}
          loading={saving}
          aria-pressed={recording}
          onClick={() => setRecording((value) => !value)}
          onBlur={() => setRecording(false)}
          onKeyDown={(event) => void record(event)}
        >
          {t(recording ? "computerUse.shortcut.record" : "computerUse.shortcut.change")}
        </Button>
      </SettingsRow>
      {error && (
        <SettingsLine
          tone="warn"
          role="alert"
          action={
            !loaded ? (
              <Button variant="ghost" onClick={() => setRetry((value) => value + 1)}>
                {t("common.retry")}
              </Button>
            ) : undefined
          }
        >
          {t(loaded ? "computerUse.shortcut.unavailable" : "setup.failed")}
        </SettingsLine>
      )}
    </SettingsSection>
  );
}

/** Computer operation, emergency stop, application exclusions and screenshot retention. */
export function ComputerUseSettings({
  onIssuesChange,
  otherPermissions,
}: {
  onIssuesChange?(count: number): void;
  /** Rows for system permissions other features need (the desktop app's microphone). */
  otherPermissions?: ReactNode;
} = {}) {
  const [liveCapture, setLiveCapture] = useState(false);
  return (
    <SettingsPage>
      <InUse>
        <SystemPermissionRows
          onIssuesChange={onIssuesChange}
          onLiveCaptureSupported={setLiveCapture}
          otherRows={otherPermissions}
        />
      </InUse>
      <StopShortcut />
      <BlocklistSettings />
      <ScreenshotRetention />
      {liveCapture && <LiveCaptureSetting />}
    </SettingsPage>
  );
}
