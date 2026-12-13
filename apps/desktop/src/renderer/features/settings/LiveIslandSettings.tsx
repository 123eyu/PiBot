import {
  DEFAULT_LIVE_ISLAND_OPACITY,
  LIVE_ISLAND_KINDS,
  LiveIslandContentSchema,
  type LiveIslandKind,
  MAX_LIVE_ISLAND_OPACITY,
  MIN_LIVE_ISLAND_OPACITY,
  type Settings,
} from "@pibot/protocol";
import {
  SettingsLine,
  SettingsLinkRow,
  SettingsRow,
  SettingsSection,
  setupStyles,
  useSettings,
} from "@pibot/renderer-kit";
import { Avatar, Button, OneLineText, SegmentedControl, Switch } from "@pibot/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import styles from "./general.module.css";

function islandSupported() {
  return typeof window === "undefined" || (window.pibot?.liveIsland ?? "supported") === "supported";
}

export function LiveIslandOverview({
  disabled,
  change,
  open,
  feedback,
}: {
  disabled: boolean;
  change(patch: Partial<Settings>): void;
  open(): void;
  feedback: ReactNode;
}) {
  const { t, settings } = useSettings();
  const supported = islandSupported();
  const on = supported && (settings?.liveIsland ?? true);
  const content = settings?.liveIslandContent ?? "full";
  const summary = on
    ? t("settings.island.summary", {
        content: t(`liveIsland.content.${content}`),
        opacity: settings?.liveIslandOpacity ?? DEFAULT_LIVE_ISLAND_OPACITY,
        kinds: (settings?.liveIslandKinds ?? LIVE_ISLAND_KINDS)
          .map((kind) => t(`liveIsland.kind.${kind}`))
          .join(" · "),
      })
    : t(supported ? "settings.island.hidden" : "liveIsland.unsupported");
  return (
    <SettingsSection title={t("liveIsland.title")}>
      <SettingsRow icon="island" tone="violet" label={t("liveIsland.title")} note={summary}>
        {feedback}
        <Switch
          label={t("liveIsland.title")}
          checked={on}
          disabled={disabled || !supported}
          onCheckedChange={(liveIsland) => change({ liveIsland })}
        />
      </SettingsRow>
      <SettingsLinkRow label={t("settings.island.details")} onClick={open} />
    </SettingsSection>
  );
}

const OPACITY_COMMIT_MS = 80;

/**
 * Settings › General, first section: the always-on-top pill with the busy Bots. Desktop only;
 * where the session cannot keep a window on top (Wayland) the controls stay off and say why.
 */
export function LiveIslandSettings({
  disabled,
  change,
}: {
  disabled: boolean;
  change(patch: Partial<Settings>): void;
}) {
  const { t, settings } = useSettings();
  const unsupported = !islandSupported();
  const on = !unsupported && (settings?.liveIsland ?? true);
  const off = disabled || !on;
  const kinds = new Set<LiveIslandKind>(settings?.liveIslandKinds ?? LIVE_ISLAND_KINDS);
  const savedOpacity = settings?.liveIslandOpacity ?? DEFAULT_LIVE_ISLAND_OPACITY;
  const [opacity, setOpacity] = useState(savedOpacity);
  const [resetting, setResetting] = useState(false);
  const [resetDone, setResetDone] = useState(false);
  const pendingOpacity = useRef<number | undefined>(undefined);
  const commitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (pendingOpacity.current === undefined) setOpacity(savedOpacity);
  }, [savedOpacity]);

  useEffect(
    () => () => {
      if (commitTimer.current !== undefined) clearTimeout(commitTimer.current);
      if (resetTimer.current !== undefined) clearTimeout(resetTimer.current);
    },
    [],
  );

  const flushOpacity = () => {
    if (commitTimer.current !== undefined) {
      clearTimeout(commitTimer.current);
      commitTimer.current = undefined;
    }
    if (pendingOpacity.current === undefined) return;
    const next = pendingOpacity.current;
    pendingOpacity.current = undefined;
    if (next !== savedOpacity) change({ liveIslandOpacity: next });
  };

  const onOpacityInput = (next: number) => {
    setOpacity(next);
    pendingOpacity.current = next;
    if (commitTimer.current !== undefined) clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(flushOpacity, OPACITY_COMMIT_MS);
  };

  const resetPosition = () => {
    const action =
      typeof window === "undefined" ? undefined : window.pibot?.resetLiveIslandPosition;
    if (!action || resetting) return;
    setResetting(true);
    void action()
      .then(() => {
        setResetDone(true);
        if (resetTimer.current !== undefined) clearTimeout(resetTimer.current);
        resetTimer.current = setTimeout(() => {
          setResetDone(false);
          resetTimer.current = undefined;
        }, 2000);
      })
      .catch(() => {
        // Bridge unavailable (e.g. embedded mode); leave button ready to retry.
      })
      .finally(() => {
        setResetting(false);
      });
  };

  const toggle = (kind: LiveIslandKind, checked: boolean) => {
    const next = new Set(kinds);
    if (checked) next.add(kind);
    else next.delete(kind);
    // Keep the fixed order, so the stored list does not depend on the click order.
    change({ liveIslandKinds: LIVE_ISLAND_KINDS.filter((value) => next.has(value)) });
  };
  return (
    <>
      <figure className={styles.preview} aria-label={t("settings.island.preview")}>
        {on ? (
          <div className={styles.pill} style={{ opacity: opacity / 100 }}>
            <Avatar size={26} label={t("app.name")} state="working" />
            {(settings?.liveIslandContent ?? "full") === "full" && (
              <OneLineText>{t("settings.island.activity")}</OneLineText>
            )}
          </div>
        ) : (
          t("settings.island.hidden")
        )}
      </figure>
      <SettingsSection>
        <SettingsRow
          icon="island"
          tone="blue"
          label={t("liveIsland.show")}
          note={t("liveIsland.showNote")}
        >
          <Switch
            label={t("liveIsland.show")}
            checked={on}
            disabled={disabled || unsupported}
            onCheckedChange={(liveIsland) => change({ liveIsland })}
          />
        </SettingsRow>
        {unsupported && (
          <SettingsLine role="status" tone="warn" dot="warn">
            {t("liveIsland.unsupported")}
          </SettingsLine>
        )}
        <SettingsRow
          icon="eye"
          tone="teal"
          label={t("liveIsland.content")}
          note={t("liveIsland.contentNote")}
        >
          <SegmentedControl
            label={t("liveIsland.content")}
            disabled={off}
            value={settings?.liveIslandContent ?? "full"}
            options={LiveIslandContentSchema.options.map((value) => ({
              value,
              label: t(`liveIsland.content.${value}`),
            }))}
            onValueChange={(liveIslandContent) => change({ liveIslandContent })}
          />
        </SettingsRow>
        <SettingsRow
          icon="check"
          tone="green"
          label={t("liveIsland.kinds")}
          note={t("liveIsland.kindsNote")}
        >
          <fieldset
            aria-label={t("liveIsland.kinds")}
            disabled={off}
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "flex-end",
              gap: "8px 18px",
              margin: 0,
              padding: 0,
              border: 0,
              minWidth: 0,
            }}
          >
            {LIVE_ISLAND_KINDS.map((kind) => (
              <label key={kind} className={setupStyles.check}>
                <input
                  type="checkbox"
                  checked={kinds.has(kind)}
                  onChange={(event) => toggle(kind, event.currentTarget.checked)}
                />
                {t(`liveIsland.kind.${kind}`)}
              </label>
            ))}
          </fieldset>
        </SettingsRow>
        {on && kinds.size === 0 && (
          <SettingsLine role="status" tone="warn" dot="warn">
            {t("liveIsland.kindsEmpty")}
          </SettingsLine>
        )}
        <SettingsRow
          icon="palette"
          tone="pink"
          label={t("liveIsland.opacity")}
          note={t("liveIsland.opacityNote")}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              minWidth: 160,
            }}
          >
            <input
              type="range"
              min={MIN_LIVE_ISLAND_OPACITY}
              max={MAX_LIVE_ISLAND_OPACITY}
              step={5}
              value={opacity}
              disabled={off}
              aria-label={t("liveIsland.opacity")}
              aria-valuetext={`${opacity}%`}
              onChange={(event) => onOpacityInput(Number(event.currentTarget.value))}
              onPointerUp={flushOpacity}
              onKeyUp={flushOpacity}
              onBlur={flushOpacity}
              style={{
                width: 120,
                accentColor: "var(--brand)",
                cursor: off ? "not-allowed" : "pointer",
              }}
            />
            <span
              style={{
                fontVariantNumeric: "tabular-nums",
                minWidth: "3.2em",
                textAlign: "right",
                fontSize: 13,
                color: "var(--text2)",
              }}
            >
              {opacity}%
            </span>
          </div>
        </SettingsRow>
        <SettingsRow
          icon="pin"
          tone="orange"
          label={t("liveIsland.position")}
          note={t("liveIsland.positionNote")}
        >
          <Button variant="secondary" disabled={off || resetting} onClick={resetPosition}>
            {resetDone ? t("liveIsland.positionReset") : t("liveIsland.resetPosition")}
          </Button>
        </SettingsRow>
      </SettingsSection>
      <p className={styles.previewHelp}>{t("settings.island.off")}</p>
    </>
  );
}
