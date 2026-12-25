import type { TranslationKey } from "@pibot/i18n";
import {
  hostPlatform,
  type SettingsSectionId,
  type SettingsTarget,
  useT,
} from "@pibot/renderer-kit";
import { formatShortcut, Icon, OneLineText, shortcutAriaKeys } from "@pibot/ui";
import { type RefObject, useId, useState } from "react";
import styles from "./dialog.module.css";

export type SettingsSearchResult = readonly [
  section: SettingsSectionId,
  label: TranslationKey,
  description?: TranslationKey,
  target?: SettingsTarget,
  row?: string,
];

const rows: SettingsSearchResult[] = [
  ["general", "theme.label", "settings.themeNote", undefined, "settings-theme"],
  ["general", "language.label", "language.note", undefined, "settings-language"],
  ["general", "chatFont.label", "settings.chatFontNote", undefined, "settings-text-size"],
  [
    "general",
    "settings.runReceipts",
    "settings.runReceiptsNote",
    undefined,
    "settings-run-receipts",
  ],
  ["general", "settings.languageMore", "languagePacks.note", "language-packs"],
  [
    "general",
    "startup.loginStart",
    "startup.loginStart.backgroundNote",
    undefined,
    "settings-login",
  ],
  ["general", "settings.tray.mac", "settings.tray.note.mac", undefined, "settings-tray"],
  ["general", "settings.tray.other", "settings.tray.note.other", undefined, "settings-tray"],
  ["general", "liveIsland.title", "liveIsland.positionNote", "live-island"],
  ["models", "models.defaultModel", "models.defaultNote", "pi-model", "settings-default-model"],
  ["models", "models.thinking", undefined, "pi-model", "settings-thinking"],
  ["models", "models.auxiliaryModel", undefined, undefined, "settings-auxiliary"],
  ["models", "settings.modelCatalog", "models.search", "provider-add"],
  ["models", "search.title", "search.noteChoice", "web-search"],
  ["permissions", "settings.permissions.local", "permissions.short.read_file", "permissions-local"],
  ["permissions", "permissions.network", "permissions.domainsNote", "permissions-network"],
  ["permissions", "permissions.domains", "permissions.domainsNote", "permissions-sites"],
  [
    "permissions",
    "permissions.category.computer",
    "permissions.short.computer",
    "permissions-computer",
  ],
  [
    "permissions",
    "permissions.connectionsAndSending",
    "permissions.short.send_out",
    "permissions-connections",
  ],
  ["permissions", "settings.permissions.bots", undefined, "permissions-bots"],
  ["permissions", "credentials.title", "credentials.summary", "passwords"],
  ["permissions", "settings.permissions.sandboxRemembered", undefined, "permissions-remembered"],
  ["permissions", "permissions.advanced", "permissions.advancedSandbox", "permissions-advanced"],
  [
    "permissions",
    "permissions.sandboxOutsideCommands",
    "permissions.short.strictSandbox",
    "direct-runs",
  ],
  ["permissions", "ssh.title", "permissions.short.docker", "permissions-ssh"],
  [
    "computer",
    "computerUse.shortcut.title",
    "computerUse.shortcut.note",
    undefined,
    "settings-stop-shortcut",
  ],
  [
    "computer",
    "computerUse.blocklist.add",
    "computerUse.blocklist.alwaysNote",
    undefined,
    "settings-blocklist",
  ],
  [
    "browser",
    "settings.browserExtension",
    "settings.browser.fallback",
    undefined,
    "settings-browser-extension",
  ],
  [
    "browser",
    "settings.browserPreference",
    "settings.browser.fallback",
    undefined,
    "settings-browser-mode",
  ],
  [
    "computer",
    "computerUse.retention.title",
    "computerUse.retention.note",
    undefined,
    "settings-screenshot-retention",
  ],
  ["routines", "computer.title", "settings.routines.none", undefined, "settings-routine-service"],
  ["routines", "routines.missed", "routines.missedCard"],
  ["routines", "routines.keepAwake", "routines.lid.darwin"],
  ["routines", "routines.awayRule", "routines.awayTab"],
  ["remote", "remote.enabled", "remote.disclosure"],
  ["remote", "remote.keepAwake", "remote.keepAwakeNote", "remote-advanced"],
  ["remote", "remote.lanDiscovery", "remote.lanDiscoveryNote", "remote-advanced"],
  ["remote", "remote.relay", "remote.advancedSummary", "remote-advanced"],
  ["remote", "channels.tab.messaging", undefined, "messaging"],
  ["remote", "settings.remotePrivacy", undefined, "remote-privacy"],
  ["remote", "settings.remoteAdvanced", undefined, "remote-advanced"],
  ["voice", "voice.enable", "voice.searchDictation", undefined, "settings-voice-input"],
  ["voice", "voice.recognition", "voice.modelsNote", undefined, "settings-voice-input"],
  [
    "voice",
    "voice.conversation.title",
    "voice.searchConversation",
    undefined,
    "settings-voice-input",
  ],
  ["dataNetwork", "network.title", "network.short", "network-proxy", "network-proxy-settings"],
  ["dataNetwork", "settings.data", "settings.dataLocationNote", undefined, "settings-storage"],
  [
    "dataNetwork",
    "settings.backgroundLimit",
    "settings.backgroundLimitNote",
    undefined,
    "settings-background-limit",
  ],
  ["dataNetwork", "startup.clear", "startup.clearNote", undefined, "settings-clear-preview"],
];

const SHORTCUT = { key: "f", mod: true };

export function SettingsSearch({
  input,
  select,
}: {
  input: RefObject<HTMLInputElement | null>;
  select(result: SettingsSearchResult): void;
}) {
  const t = useT();
  const list = useId();
  const platform = hostPlatform();
  const [query, setQuery] = useState("");
  const [choice, setChoice] = useState(0);
  const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const results = terms.length
    ? rows.filter(([section, label, detail]) => {
        const content = [t(label), detail ? t(detail) : "", t(`settings.${section}`)]
          .join(" ")
          .toLocaleLowerCase();
        return terms.every((term) => content.includes(term));
      })
    : [];
  const activate = (result: SettingsSearchResult) => {
    setQuery("");
    setChoice(0);
    select(result);
  };

  return (
    <div className={styles.search}>
      <label className={styles.searchInput}>
        <Icon name="search" size={16} />
        <input
          ref={input}
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-controls={terms.length ? list : undefined}
          aria-expanded={terms.length > 0}
          aria-activedescendant={results[choice] ? `${list}-${choice}` : undefined}
          aria-keyshortcuts={shortcutAriaKeys(SHORTCUT, platform)}
          aria-label={t("settings.search.label")}
          placeholder={t("settings.search.placeholder")}
          value={query}
          data-settings-search
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setChoice(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query) {
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
              setChoice(0);
            } else if (event.key === "Enter" && results[choice]) {
              event.preventDefault();
              activate(results[choice]);
            } else if (results.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              const shift = event.key === "ArrowDown" ? 1 : -1;
              const next = (choice + shift + results.length) % results.length;
              setChoice(next);
              document.getElementById(`${list}-${next}`)?.scrollIntoView({ block: "nearest" });
            }
          }}
        />
        <kbd>{formatShortcut(SHORTCUT, platform)}</kbd>
      </label>
      {terms.length > 0 && (
        <div
          className={styles.results}
          id={list}
          role="listbox"
          aria-label={t("settings.search.results")}
        >
          {results.length === 0 && <p role="status">{t("settings.search.empty")}</p>}
          {results.map((result, index) => (
            <button
              type="button"
              tabIndex={-1}
              id={`${list}-${index}`}
              key={result[1]}
              role="option"
              aria-selected={index === choice}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => activate(result)}
            >
              <OneLineText>{t(result[1])}</OneLineText>
              <OneLineText>{t(`settings.${result[0]}`)}</OneLineText>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
