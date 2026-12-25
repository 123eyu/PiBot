import { ComputerUseSettings } from "@pibot/computer-use/ui";
import type { TranslationKey } from "@pibot/i18n";
import { JudgmentSettingsPage } from "@pibot/judgment/ui";
import { ModelsSettings } from "@pibot/models/ui";
import {
  hostPlatform,
  type SettingsSectionId,
  type SettingsTarget,
  useNavigation,
  useRpc,
  useRpcEvent,
  useSettingsDialog,
  useT,
} from "@pibot/renderer-kit";
import {
  ActionCard,
  Button,
  Chip,
  formatShortcut,
  Icon,
  type IconName,
  IconTile,
  OneLineText,
  type Tone,
} from "@pibot/ui";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { MicrophonePermission } from "../voice/MicrophonePermission.tsx";
import { BrowserSettings } from "./browser.tsx";
import dialogStyles from "./dialog.module.css";
import { DataNetworkSettings, GeneralSettings } from "./general.tsx";
import { PermissionsSettings } from "./permissions/permissions.tsx";
import { RemoteAccessSettings } from "./RemoteAccessSettings.tsx";
import { ScheduleSettings } from "./ScheduleSettings.tsx";
import { SettingsSearch, type SettingsSearchResult } from "./SettingsSearch.tsx";
import { SearchSettings, SearchSettingsEntry } from "./search-settings.tsx";
import { VoiceSettings } from "./VoiceSettings.tsx";

const LEADS = {
  general: "settings.lead.general",
  models: "settings.lead.models",
  computer: "settings.lead.computer",
  routines: "settings.lead.routines",
  dataNetwork: "settings.lead.dataNetwork",
  voice: "settings.lead.voice",
  browser: "settings.lead.browser",
  remote: "settings.lead.remote",
  permissions: "permissions.note",
} satisfies Partial<Record<SettingsSectionId, TranslationKey>>;

const LOOK: Record<SettingsSectionId, [IconName, Tone]> = {
  general: ["settings", "blue"],
  models: ["key", "violet"],
  judgment: ["shield", "violet"],
  permissions: ["shield", "orange"],
  computer: ["hand", "pink"],
  routines: ["clock", "amber"],
  remote: ["phone", "teal"],
  browser: ["globe", "blue"],
  voice: ["mic", "teal"],
  dataNetwork: ["box", "neutral"],
};

const GROUPS: readonly (readonly [TranslationKey | undefined, readonly SettingsSectionId[]])[] = [
  [undefined, ["general", "models", "voice"]],
  ["settings.group.security", ["permissions", "judgment", "computer", "browser"]],
  ["settings.group.automation", ["routines", "remote"]],
  ["settings.group.device", ["dataNetwork"]],
];

const pageStyle = (id: SettingsSectionId) => {
  const tone = LOOK[id][1];
  return {
    "--page-c": tone === "neutral" ? "var(--text2)" : `var(--avatar-${tone})`,
    "--accent-fill": "var(--ok)",
    "--accent-knob": "var(--on-tone)",
    "--accent-ink": tone === "neutral" ? "var(--text)" : `var(--ink-${tone})`,
  } as CSSProperties;
};

/** Background events (a routine run, a phone connecting) use the same channels as a saved setting. */
const SAVE_WINDOW_MS = 10_000;
const CONTENT_FOCUS =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

export function SettingsScreen({
  section,
  target,
  onClose,
}: {
  section: SettingsSectionId;
  target?: SettingsTarget;
  onClose(): void;
}) {
  const t = useT();
  const { peer } = useRpc();
  const titleId = useId();
  const { openSettings } = useNavigation();
  const [source] = useState(() => Boolean(target));
  const { dialog, closing, close, trapFocus } = useSettingsDialog(
    onClose,
    true,
    source ? undefined : "[data-settings-trigger]",
  );
  const navigation = useRef<HTMLFieldSetElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const pageScroll = useRef<HTMLDivElement>(null);
  const [version, setVersion] = useState<string>();
  const [dirty, setDirty] = useState(false);
  const [activation, setActivation] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [saveToLeave, setSaveToLeave] = useState(false);
  const [searchResult, setSearchResult] = useState<{ result: SettingsSearchResult }>();
  const [modelsVisited, setModelsVisited] = useState(section === "models");
  const [issues, setIssues] = useState<Partial<Record<SettingsSectionId, number>>>({});
  const [savedToast, setSavedToast] = useState(false);
  const savedReady = useRef(false);
  const lastAction = useRef(Number.NEGATIVE_INFINITY);
  const noteAction = () => {
    lastAction.current = performance.now();
  };
  const savedTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    const arm = window.setTimeout(() => {
      savedReady.current = true;
    }, 300);
    return () => {
      window.clearTimeout(arm);
      window.clearTimeout(savedTimer.current);
    };
  }, []);
  const notifySaved = useCallback(() => {
    if (!savedReady.current || performance.now() - lastAction.current > SAVE_WINDOW_MS) return;
    setSavedToast(true);
    window.clearTimeout(savedTimer.current);
    savedTimer.current = window.setTimeout(() => setSavedToast(false), 2000);
  }, []);
  useRpcEvent("settings.changed", notifySaved);
  useRpcEvent("permissions.changed", notifySaved);
  useRpcEvent("permissions.wslIsolation.changed", notifySaved);
  useRpcEvent("network.changed", notifySaved);
  useRpcEvent("providers.changed", notifySaved);
  useRpcEvent("routines.changed", notifySaved);
  useRpcEvent("browserExtension.changed", notifySaved);
  useRpcEvent("channels.changed", notifySaved);
  useRpcEvent("devices.changed", notifySaved);
  useRpcEvent("remote.offline.changed", notifySaved);
  useRpcEvent("languagePacks.changed", notifySaved);
  useRpcEvent("autoCheck.changed", notifySaved);
  useRpcEvent("credentials.changed", notifySaved);
  useRpcEvent("secrets.changed", notifySaved);
  useEffect(() => {
    const onLocalSaved = () => notifySaved();
    window.addEventListener("pibot:settings-saved", onLocalSaved);
    return () => window.removeEventListener("pibot:settings-saved", onLocalSaved);
  }, [notifySaved]);
  const setModelIssues = useCallback(
    (count: number) => setIssues((old) => ({ ...old, models: count })),
    [],
  );
  const setPermissionsIssues = useCallback(
    (count: number) => setIssues((old) => ({ ...old, permissions: count })),
    [],
  );
  const setComputerIssues = useCallback(
    (count: number) => setIssues((old) => ({ ...old, computer: count })),
    [],
  );
  const setRoutineIssues = useCallback(
    (count: number) => setIssues((old) => ({ ...old, routines: count })),
    [],
  );
  const setBrowserIssues = useCallback(
    (count: number) => setIssues((old) => ({ ...old, browser: count })),
    [],
  );
  const platform = hostPlatform();
  const lead = LEADS[section as keyof typeof LEADS];
  useEffect(() => {
    if (!peer) return;
    const owner = new AbortController();
    void peer.call("app.getInfo", undefined, { signal: owner.signal, timeoutMs: 5_000 }).then(
      (info) => {
        if (!owner.signal.aborted) setVersion(info.version);
      },
      () => {
        /* The footer can omit the version while the brain is unavailable. */
      },
    );
    return () => owner.abort();
  }, [peer]);
  useLayoutEffect(() => {
    if (!section || !pageScroll.current) return;
    pageScroll.current.scrollTop = 0;
  }, [section]);
  useEffect(() => {
    if (!searchResult && !source) return;
    const directRow =
      target === "pi-model"
        ? "settings-default-model"
        : target === "network-proxy"
          ? "network-proxy-settings"
          : undefined;
    const [page, , , destination, row] = searchResult?.result ?? [
      section,
      undefined,
      undefined,
      target,
      directRow,
    ];
    if (page !== section || destination !== target) return;
    const scroller = pageScroll.current;
    if (!scroller) return;
    const focus = () => {
      const hit = row
        ? scroller.querySelector<HTMLElement>(`#${row}`)
        : [
            ...scroller.querySelectorAll<HTMLElement>(
              "[data-settings-subpage], [data-settings-heading]",
            ),
          ]
            .filter((element) => element.getClientRects().length && !element.closest("[hidden]"))
            .at(-1);
      if (!hit?.getClientRects().length || hit.closest("[hidden]")) return false;
      hit.scrollIntoView({ block: "nearest" });
      hit.removeAttribute("data-settings-highlight");
      requestAnimationFrame(() => {
        hit.setAttribute("data-settings-highlight", "");
        hit.focus({ preventScroll: true });
      });
      return true;
    };
    if (focus()) return;
    const observer = new MutationObserver(() => {
      if (focus()) observer.disconnect();
    });
    observer.observe(scroller, { subtree: true, childList: true });
    const timeout = window.setTimeout(() => observer.disconnect(), 5000);
    return () => {
      observer.disconnect();
      window.clearTimeout(timeout);
    };
  }, [searchResult, section, target, source]);
  const closeRequest = () => {
    if (dirty && !leaving) setLeaving(true);
    else close();
  };
  const closeFromMenu = useEffectEvent(closeRequest);
  useEffect(() => {
    const request = () => closeFromMenu();
    window.addEventListener("pibot:close-settings", request);
    return () => window.removeEventListener("pibot:close-settings", request);
  }, []);
  useEffect(() => {
    if (!dirty && saveToLeave) close();
  }, [close, dirty, saveToLeave]);

  const select = (page: SettingsSectionId, destination?: SettingsTarget) => {
    if (dirty) {
      setLeaving(true);
      return;
    }
    setActivation((current) => current + 1);
    if (page === "models") setModelsVisited(true);
    openSettings(page, destination);
  };
  const browserTitle = t(`settings.${section}`);

  return (
    <dialog
      ref={dialog}
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className={dialogStyles.dialog}
      data-closing={closing || undefined}
      data-settings-screen
      onKeyDown={(event) => {
        trapFocus(event);
        if (event.defaultPrevented || event.nativeEvent.isComposing) return;
        if (
          event.target instanceof Element &&
          event.target.closest("dialog") !== event.currentTarget
        )
          return;
        const mod = platform === "darwin" ? event.metaKey : event.ctrlKey;
        if (mod && !event.altKey && event.key.toLowerCase() === "f") {
          event.preventDefault();
          searchInput.current?.focus();
        }
        if (mod && !event.altKey && event.key === ",") {
          event.preventDefault();
          closeRequest();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        closeRequest();
      }}
    >
      <div className={dialogStyles.root}>
        <div className={dialogStyles.sidebar}>
          <Button variant="ghost" className={dialogStyles.return} onClick={closeRequest}>
            <Icon name="back" size={14} />
            <OneLineText>{t(source ? "settings.back.source" : "settings.back.chat")}</OneLineText>
            <kbd>{formatShortcut({ key: "Escape" }, platform)}</kbd>
          </Button>
          <SettingsSearch
            input={searchInput}
            select={(result) => {
              setSearchResult({ result });
              select(result[0], result[3]);
            }}
          />
          <nav aria-label={t("settings.title")} className={dialogStyles.nav}>
            <fieldset
              ref={navigation}
              className={dialogStyles.groups}
              onKeyDown={(event) => {
                const buttons = [
                  ...(navigation.current?.querySelectorAll<HTMLButtonElement>("button") ?? []),
                ];
                if (!(event.target instanceof HTMLButtonElement)) return;
                const index = buttons.indexOf(event.target);
                if (index < 0) return;
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const next =
                    buttons[
                      (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
                        buttons.length
                    ];
                  next?.click();
                  next?.focus();
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  buttons[index]?.click();
                  requestAnimationFrame(() => {
                    [...(pageScroll.current?.querySelectorAll<HTMLElement>(CONTENT_FOCUS) ?? [])]
                      .find((node) => node.getClientRects().length && !node.closest("[hidden]"))
                      ?.focus();
                  });
                }
              }}
            >
              {GROUPS.map(([title, items]) => (
                <div key={items[0]} className={dialogStyles.group}>
                  {title && <p>{t(title)}</p>}
                  {items.map((item) => (
                    <Button
                      key={item}
                      variant="ghost"
                      className={dialogStyles.navItem}
                      data-settings-section={item}
                      data-dialog-initial-focus={section === item ? true : undefined}
                      aria-current={section === item ? "page" : undefined}
                      onClick={(event) => {
                        if (!dirty) event.currentTarget.focus({ preventScroll: true });
                        select(item);
                      }}
                    >
                      <IconTile icon={LOOK[item][0]} tone={LOOK[item][1]} />
                      <span>{t(`settings.${item}`)}</span>
                      {!!issues[item] && (
                        <Chip tone="warn">
                          <span
                            role="img"
                            aria-label={t("settings.problemCount", { count: issues[item] ?? 0 })}
                          >
                            {issues[item]}
                          </span>
                        </Chip>
                      )}
                    </Button>
                  ))}
                </div>
              ))}
            </fieldset>
          </nav>
          <footer className={dialogStyles.sidebarFooter}>
            {version ? t("settings.footer", { version }) : t("settings.instant")}
          </footer>
        </div>
        <main
          className={dialogStyles.main}
          style={pageStyle(section)}
          ref={pageScroll}
          data-settings-scroll
          onClickCapture={noteAction}
          onInputCapture={noteAction}
          onKeyDownCapture={noteAction}
        >
          {savedToast && (
            <div className={dialogStyles.savedToast} role="status" aria-live="polite">
              <Icon name="check" size={13} />
              <span>{t("settings.saved")}</span>
            </div>
          )}
          <div className={dialogStyles.content}>
            <header className={dialogStyles.header}>
              <h1 id={titleId} tabIndex={-1} data-settings-heading>
                {browserTitle}
              </h1>
              {lead && <p>{t(lead)}</p>}
            </header>
            <div key={`${section}-${activation}`} className={dialogStyles.page}>
              {section === "general" && <GeneralSettings target={target} />}
              {section === "voice" && <VoiceSettings />}
              {section === "dataNetwork" && (
                <DataNetworkSettings showNetworkProxy={target === "network-proxy"} />
              )}
              {section === "computer" && (
                <ComputerUseSettings
                  onIssuesChange={setComputerIssues}
                  otherPermissions={<MicrophonePermission />}
                />
              )}
              {section === "judgment" && <JudgmentSettingsPage />}
              {section === "routines" && <ScheduleSettings onIssuesChange={setRoutineIssues} />}
              {section === "remote" && (
                <RemoteAccessSettings
                  initialTab={target === "messaging" ? "messaging" : "devices"}
                  target={target}
                />
              )}
              {section === "browser" && <BrowserSettings onIssuesChange={setBrowserIssues} />}
              {section === "permissions" && (
                <PermissionsSettings
                  key={target}
                  target={target}
                  onIssuesChange={setPermissionsIssues}
                />
              )}
            </div>
            {(modelsVisited || section === "models") && (
              <div hidden={section !== "models"} className={dialogStyles.page}>
                <ModelsSettings
                  active={section === "models"}
                  activation={activation}
                  searchEntry={(open) => <SearchSettingsEntry onOpen={open} />}
                  searchSettings={<SearchSettings embedded />}
                  target={section === "models" ? target : undefined}
                  onDirtyChange={setDirty}
                  onIssuesChange={setModelIssues}
                />
              </div>
            )}
          </div>
        </main>
      </div>
      {dirty && leaving && (
        <ActionCard
          className={dialogStyles.unsaved}
          variant="panel"
          tone="decision"
          title={t("settings.unsaved.title")}
          description={t("settings.unsaved.note")}
          dismiss={{ label: t("settings.unsaved.discard"), onClick: close }}
          primary={{
            label: t("common.save"),
            onClick: () => {
              const button = dialog.current?.querySelector<HTMLButtonElement>(
                "[data-settings-save-draft]:enabled",
              );
              if (!button || button.disabled) return;
              button.click();
              setSaveToLeave(true);
            },
          }}
        />
      )}
    </dialog>
  );
}
