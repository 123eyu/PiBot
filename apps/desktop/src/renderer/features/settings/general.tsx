import type { Settings } from "@pibot/protocol";
import {
  hostPlatform,
  layoutStyles,
  SettingsBack,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  type SettingsTarget,
  TaskStatus,
  useNavigation,
  useRpc,
  useSettings,
  useTask,
} from "@pibot/renderer-kit";
import { ActionCard, formatShortcut, IconTile, SegmentedControl, Switch } from "@pibot/ui";
import { useEffect, useState } from "react";
import type { QuickAskShortcutStatus } from "../../../shared/quick-ask.ts";
import { displaySizes, useDisplaySize } from "../../app/display-size.tsx";
import { LoginStartRow } from "../background/LoginStartRow.tsx";
import { BackgroundLimit } from "./BackgroundLimit.tsx";
import { DataStorageSection } from "./DataStorageSection.tsx";
import styles from "./general.module.css";
import { LanguagePacksSection, LanguagePacksSettings } from "./LanguagePacksSection.tsx";
import { LiveIslandOverview, LiveIslandSettings } from "./LiveIslandSettings.tsx";
import { languageSegmentControl } from "./language-options.ts";
import { NetworkProxySettings } from "./network-proxy.tsx";
import { requirePeer } from "./operations.ts";

const THEMES = ["system", "light", "dark"] as const;
const relocationKey = "pibot.settings.data-network-tip";

function relocationSeen() {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(relocationKey) === "seen";
  } catch {
    // A browser with unavailable local storage can still dismiss this for the current window.
    return false;
  }
}

export function GeneralSettings({ target }: { target?: SettingsTarget }) {
  const { peer } = useRpc();
  const { openSettings } = useNavigation();
  const { t, language, settings, update, availableLanguagePacks = [] } = useSettings();
  const task = useTask();
  const disabled = task.busy || !peer;
  const [saved, setSaved] = useState<{ row: string }>();
  const [seenTip, setSeenTip] = useState(relocationSeen);
  const display = useDisplaySize();
  const platform = hostPlatform();
  const mac = platform === "darwin";
  const trayLabel = t(mac ? "settings.tray.mac" : "settings.tray.other");
  const languageControl = languageSegmentControl({
    setting: settings?.language,
    resolvedLanguage: language,
    packs: availableLanguagePacks,
    systemLabel: t("language.system"),
    zhLabel: t("language.zh"),
    enLabel: t("language.en"),
  });
  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [saved]);
  const change = (row: string, patch: Partial<Settings>) =>
    void task.run(async () => {
      requirePeer(peer);
      await update(patch);
      setSaved({ row });
    });
  const feedback = (row: string) =>
    saved?.row === row ? (
      <span className={styles.saved} role="status">
        {t("settings.saved")}
      </span>
    ) : null;
  const close = () => openSettings("general");
  const dismissTip = () => {
    setSeenTip(true);
    try {
      window.localStorage.setItem(relocationKey, "seen");
    } catch {
      // The in-memory dismissed state still applies.
    }
  };
  const [badgeSupported, setBadgeSupported] = useState(platform !== "linux");
  const [quickAskStatus, setQuickAskStatus] = useState<QuickAskShortcutStatus | null>(null);
  const [quickAskBusy, setQuickAskBusy] = useState(false);
  useEffect(() => {
    const api = window.pibot?.quickAsk;
    if (!api) return;
    let active = true;
    void api.getShortcutStatus().then(
      (status) => {
        if (active) setQuickAskStatus(status);
      },
      () => {
        if (active) setQuickAskStatus(null);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (platform !== "linux") return;
    let current = true;
    void window.pibotBadgeSupported?.().then(
      (supported) => {
        if (current) setBadgeSupported(supported);
      },
      () => {
        if (current) setBadgeSupported(false);
      },
    );
    return () => {
      current = false;
    };
  }, [platform]);
  if (target === "language-packs") return <LanguagePacksSettings back={close} />;
  if (target === "live-island") {
    return (
      <section data-settings-subpage tabIndex={-1} className={layoutStyles.page}>
        <SettingsBack label={t("settings.general")} onClick={close} />
        <h2 className={layoutStyles.subTitle}>{t("liveIsland.title")}</h2>
        <TaskStatus task={task} />
        <LiveIslandSettings disabled={disabled} change={(patch) => change("island", patch)} />
        {feedback("island")}
      </section>
    );
  }
  return (
    <SettingsPage>
      <TaskStatus task={task} />
      <SettingsSection>
        <SettingsRow id="settings-theme" icon="moon" tone="amber" label={t("theme.label")}>
          {feedback("theme")}
          <SegmentedControl
            label={t("theme.label")}
            disabled={disabled}
            value={settings?.theme ?? "system"}
            options={THEMES.map((value) => ({ value, label: t(`theme.${value}`) }))}
            onValueChange={(theme) => change("theme", { theme })}
          />
        </SettingsRow>
        <SettingsRow
          id="settings-language"
          icon="globe"
          tone="blue"
          label={t("language.label")}
          note={t("language.note")}
        >
          {feedback("language")}
          <SegmentedControl
            label={t("language.label")}
            disabled={disabled}
            value={languageControl.value}
            options={languageControl.options}
            onValueChange={(next) => change("language", { language: next })}
          />
        </SettingsRow>
        <SettingsRow
          id="settings-text-size"
          icon="message"
          tone="violet"
          label={t("chatFont.label")}
          note={t("settings.textScale", {
            shortcuts: ["+", "-", "0"]
              .map((key) => formatShortcut({ key, mod: true }, platform))
              .join(" / "),
          })}
        >
          {feedback("display")}
          <SegmentedControl
            label={t("chatFont.label")}
            value={display.size}
            options={displaySizes.map((value) => ({ value, label: t(`chatFont.${value}`) }))}
            onValueChange={(value) => {
              display.change(value);
              setSaved({ row: "display" });
              window.dispatchEvent(new Event("pibot:settings-saved"));
            }}
          />
        </SettingsRow>
        <SettingsRow
          id="settings-run-receipts"
          icon="audit"
          tone="teal"
          label={t("settings.runReceipts")}
          note={t("settings.runReceiptsNote")}
        >
          {feedback("receipts")}
          <Switch
            label={t("settings.runReceipts")}
            checked={settings?.showRunReceipts !== false}
            disabled={disabled}
            onCheckedChange={(showRunReceipts) => change("receipts", { showRunReceipts })}
          />
        </SettingsRow>
        <SettingsRow
          icon="inbox"
          tone="amber"
          label={t("globalNotice.badge")}
          note={t(
            !badgeSupported
              ? "globalNotice.badgeUnsupported"
              : platform === "win32"
                ? "globalNotice.badgeWindows"
                : "globalNotice.badgeNote",
          )}
        >
          {feedback("badge")}
          {badgeSupported && (
            <Switch
              label={t("globalNotice.badge")}
              checked={settings?.showInboxBadge !== false}
              disabled={disabled}
              onCheckedChange={(showInboxBadge) => change("badge", { showInboxBadge })}
            />
          )}
        </SettingsRow>
        <LanguagePacksSection
          disabled={disabled}
          open={() => openSettings("general", "language-packs")}
        />
      </SettingsSection>
      <SettingsSection title={t("settings.startup")}>
        <div id="settings-login" tabIndex={-1}>
          <LoginStartRow disabled={disabled} />
        </div>
        <SettingsRow
          id="settings-tray"
          icon="pin"
          tone="neutral"
          label={trayLabel}
          note={t(
            mac
              ? "settings.tray.note.mac"
              : platform === "linux"
                ? "settings.tray.note.linux"
                : "settings.tray.note.other",
          )}
        >
          {feedback("tray")}
          <Switch
            label={trayLabel}
            checked={settings?.showTrayIcon ?? true}
            disabled={disabled}
            onCheckedChange={(showTrayIcon) => change("tray", { showTrayIcon })}
          />
        </SettingsRow>
        {quickAskStatus && (
          <SettingsRow
            id="settings-quick-ask"
            icon="bolt"
            tone="violet"
            label={t("settings.quickAsk.label")}
            note={t(
              quickAskStatus.enabled && !quickAskStatus.registered
                ? mac
                  ? "settings.quickAsk.conflict.mac"
                  : "settings.quickAsk.conflict.other"
                : mac
                  ? "settings.quickAsk.note.mac"
                  : "settings.quickAsk.note.other",
            )}
          >
            {feedback("quick-ask")}
            <Switch
              label={t("settings.quickAsk.label")}
              checked={quickAskStatus.enabled}
              disabled={quickAskBusy}
              onCheckedChange={(enabled) => {
                const api = window.pibot?.quickAsk;
                if (!api || quickAskBusy) return;
                setQuickAskBusy(true);
                void api
                  .setShortcutEnabled(enabled)
                  .then((next) => {
                    setQuickAskStatus(next);
                    setSaved({ row: "quick-ask" });
                    window.dispatchEvent(new Event("pibot:settings-saved"));
                  })
                  .finally(() => setQuickAskBusy(false));
              }}
            />
          </SettingsRow>
        )}
      </SettingsSection>
      <LiveIslandOverview
        disabled={disabled}
        change={(patch) => change("island", patch)}
        open={() => openSettings("general", "live-island")}
        feedback={feedback("island")}
      />
      {!seenTip && (
        <ActionCard
          title={t("settings.relocated.title")}
          description={t("settings.relocated.note")}
          icon={<IconTile icon="box" tone="neutral" />}
          variant="panel"
          dismiss={{ label: t("settings.relocated.dismiss"), onClick: dismissTip }}
          primary={{
            label: t("settings.relocated.open"),
            onClick: () => {
              dismissTip();
              openSettings("dataNetwork");
            },
          }}
          className={styles.relocation}
        />
      )}
    </SettingsPage>
  );
}

export function DataNetworkSettings({ showNetworkProxy }: { showNetworkProxy: boolean }) {
  const { peer } = useRpc();
  return (
    <SettingsPage>
      <DataStorageSection disabled={!peer} />
      <NetworkProxySettings focus={showNetworkProxy} />
      <BackgroundLimit />
    </SettingsPage>
  );
}
