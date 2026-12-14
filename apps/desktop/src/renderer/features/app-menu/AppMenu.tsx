import { useRpc, useSettings } from "@pibot/renderer-kit";
import {
  Button,
  type IconName,
  IconTile,
  OneLineText,
  SegmentedControl,
  type Tone,
} from "@pibot/ui";
import { useState } from "react";
import { displaySizes, useDisplaySize } from "../../app/display-size.tsx";
import { languageSegmentControl } from "../settings/language-options.ts";
import { AboutYouMenuItem } from "./AboutYouMenuItem.tsx";
import { AppDialog } from "./AppDialog.tsx";
import { AboutPanel, FeedbackPanel, openWebsite } from "./AppPanels.tsx";
import { AvatarUpload } from "./AvatarUpload.tsx";
import styles from "./app-menu.module.css";
import { MenuPopover } from "./MenuPopover.tsx";
import {
  ReleaseNotesPanel,
  ReleaseNotesVersionSelect,
  useReleaseNotesCatalog,
} from "./ReleaseNotesPanel.tsx";
import { UpdatesPanel } from "./UpdatesPanel.tsx";
import { UserAvatar } from "./UserAvatar.tsx";
import { useOptionalUpdates } from "./updates.tsx";

type Panel = "profile" | "about" | "feedback" | "updates" | "notes";
/** One colour per destination, shared by the menu tile and its dialog's mark. */
const marks: Record<Panel, { icon: IconName; tone: Exclude<Tone, "neutral" | "red"> }> = {
  profile: { icon: "user", tone: "violet" },
  about: { icon: "info", tone: "violet" },
  feedback: { icon: "message", tone: "orange" },
  updates: { icon: "refresh", tone: "green" },
  notes: { icon: "star", tone: "violet" },
};

function ReleaseNotesDialog({ initialVersion, close }: { initialVersion?: string; close(): void }) {
  const { t } = useSettings();
  const catalog = useReleaseNotesCatalog(initialVersion);
  return (
    <AppDialog
      kind="release-notes"
      title={t("appMenu.releaseNotes")}
      mark={marks.notes}
      headingAction={
        <ReleaseNotesVersionSelect
          versions={catalog.entries.map((entry) => entry.version)}
          value={catalog.activeVersion}
          onChange={catalog.setSelected}
        />
      }
      close={close}
    >
      <ReleaseNotesPanel catalog={catalog} onClose={close} />
    </AppDialog>
  );
}

export function AppMenu({ needsAttention = false }: { needsAttention?: boolean }) {
  const { t, language, settings, update, availableLanguagePacks = [] } = useSettings(),
    { peer } = useRpc();
  const display = useDisplaySize();
  const release = useOptionalUpdates()?.state;
  const updateAvailable =
    !!release?.version && ["available", "downloading", "downloaded"].includes(release.phase);
  const languageControl = languageSegmentControl({
    setting: settings?.language,
    resolvedLanguage: language,
    packs: availableLanguagePacks,
    systemLabel: t("language.system"),
    zhLabel: t("language.zh"),
    enLabel: t("language.en"),
  });
  const [menu, setMenu] = useState<{
      opener: HTMLElement;
      x: number;
      y: number;
      focusVisible: boolean;
    }>(),
    [panel, setPanel] = useState<Panel>(),
    [notesVersion, setNotesVersion] = useState<string>(),
    [failed, setFailed] = useState(false);
  const show = (next: Panel, version?: string) => {
    setMenu(undefined);
    setNotesVersion(version);
    setPanel(next);
  };
  return (
    <>
      <button
        type="button"
        className={styles.trigger}
        aria-label={t("appMenu.title")}
        aria-description={
          updateAvailable
            ? t("appMenu.update.noticeTitle", { version: release?.version ?? "" })
            : undefined
        }
        data-app-menu-trigger
        title={t("appMenu.title")}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setFailed(false);
          setMenu(
            menu
              ? undefined
              : {
                  opener: event.currentTarget,
                  x: rect.left,
                  y: rect.top,
                  focusVisible: event.detail === 0,
                },
          );
        }}
      >
        <UserAvatar size={36} image={settings?.userAvatar} color={settings?.userAvatarColor} />
        {(needsAttention || updateAvailable) && (
          <span
            className={styles.avatarDot}
            aria-hidden="true"
            data-update-dot={updateAvailable || undefined}
          />
        )}
      </button>
      {menu && (
        <MenuPopover
          {...menu}
          placement="above"
          tabThrough
          label={t("appMenu.title")}
          close={() => setMenu(undefined)}
        >
          <Button
            variant="ghost"
            role="menuitem"
            className={styles.profile}
            onClick={() => show("profile")}
          >
            <UserAvatar size={38} image={settings?.userAvatar} color={settings?.userAvatarColor} />
            <span>
              {t("appMenu.profile")}
              <small>{t("appMenu.editAvatar")}</small>
            </span>
          </Button>
          <AboutYouMenuItem close={() => setMenu(undefined)} />
          <div className={styles.separator} />
          <div className={styles.prefs}>
            <div className={styles.pref}>
              <span className={styles.prefLabel}>
                <IconTile icon="moon" tone="amber" size="sm" />
                <span>{t("theme.label")}</span>
              </span>
              <SegmentedControl
                label={t("theme.label")}
                disabled={!peer}
                value={settings?.theme ?? "system"}
                options={(["system", "light", "dark"] as const).map((value) => ({
                  value,
                  label: t(`theme.${value}`),
                }))}
                onValueChange={(theme) => void update({ theme })}
              />
            </div>
            <div className={styles.pref}>
              <span className={styles.prefLabel}>
                <IconTile icon="globe" tone="blue" size="sm" />
                <span>{t("language.label")}</span>
              </span>
              <SegmentedControl
                label={t("language.label")}
                disabled={!peer}
                value={languageControl.value}
                options={languageControl.options}
                onValueChange={(next) => void update({ language: next })}
              />
            </div>
            <div className={styles.pref}>
              <span className={styles.prefLabel}>
                <IconTile icon="message" tone="violet" size="sm" />
                <span>{t("chatFont.label")}</span>
              </span>
              <SegmentedControl
                label={t("chatFont.label")}
                value={display.size}
                options={displaySizes.map((value) => ({ value, label: t(`chatFont.${value}`) }))}
                onValueChange={display.change}
              />
            </div>
          </div>
          <div className={styles.separator} />
          <Button variant="ghost" role="menuitem" disabled={!peer} onClick={() => show("updates")}>
            <IconTile icon="refresh" tone="green" size="sm" />
            <OneLineText>{t("appMenu.updates")}</OneLineText>
            {updateAvailable && (
              <span className={styles.menuVersion}>
                {release?.phase === "downloaded"
                  ? t("appMenu.update.readyVersion", { version: release.version ?? "" })
                  : release?.version}
              </span>
            )}
          </Button>
          <Button variant="ghost" role="menuitem" onClick={() => show("feedback")}>
            <IconTile icon="message" tone="orange" size="sm" />
            <OneLineText>{t("appMenu.feedback")}</OneLineText>
          </Button>
          <Button
            variant="ghost"
            role="menuitem"
            disabled={!peer}
            onClick={() =>
              void openWebsite(peer).then(
                () => setMenu(undefined),
                () => setFailed(true),
              )
            }
          >
            <IconTile icon="external" tone="teal" size="sm" />
            <OneLineText>{t("appMenu.website")}</OneLineText>
          </Button>
          <Button variant="ghost" role="menuitem" onClick={() => show("about")}>
            <IconTile icon="info" tone="violet" size="sm" />
            <OneLineText>{t("appMenu.about")}</OneLineText>
            {release?.currentVersion && (
              <span className={styles.menuVersion}>{release.currentVersion}</span>
            )}
          </Button>
          {failed && (
            <p role="alert" className={styles.error}>
              {t("workspace.failed")}
            </p>
          )}
        </MenuPopover>
      )}
      {panel === "notes" && (
        <ReleaseNotesDialog initialVersion={notesVersion} close={() => setPanel(undefined)} />
      )}
      {panel && panel !== "notes" && (
        <AppDialog
          title={t(`appMenu.${panel}`)}
          kind={
            panel === "about"
              ? "about"
              : panel === "updates"
                ? "updates"
                : panel === "profile"
                  ? "avatar"
                  : undefined
          }
          frameless={panel === "about"}
          mark={panel === "profile" || panel === "about" ? undefined : marks[panel]}
          close={() => setPanel(undefined)}
        >
          {panel === "about" && (
            <AboutPanel
              openUpdates={() => show("updates")}
              openReleaseNotes={(version) => show("notes", version)}
            />
          )}
          {panel === "feedback" && <FeedbackPanel />}
          {panel === "updates" && (
            <UpdatesPanel openReleaseNotes={(version) => show("notes", version)} />
          )}
          {panel === "profile" && (
            <AvatarUpload
              image={settings?.userAvatar}
              color={settings?.userAvatarColor}
              changeColor={(userAvatarColor) => update({ userAvatarColor })}
              disabled={!peer}
              change={async (userAvatar) => {
                await update({ userAvatar });
                return true;
              }}
            />
          )}
        </AppDialog>
      )}
    </>
  );
}
