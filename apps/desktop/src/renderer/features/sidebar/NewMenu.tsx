import type { TranslationKey } from "@pibot/i18n";
import { hostPlatform, useT } from "@pibot/renderer-kit";
import {
  Button,
  formatShortcut,
  type IconName,
  IconTile,
  OneLineText,
  shortcutAriaKeys,
  type Tone,
} from "@pibot/ui";
import { useRef } from "react";
import { menuKeys, useMenuPopover } from "../workspace/profile/use-menu-popover.ts";
import styles from "./sidebar.module.css";

export type NewMenuAction = "bot" | "group" | "import" | "conversation-import" | "section";

/** Maintainers 2026-11-13 (batch1 `plus`): what the sidebar ＋ can make, one colour per kind. */
const ROWS: readonly {
  id: NewMenuAction;
  icon: IconName;
  tone: Tone;
  title: TranslationKey;
  note: TranslationKey;
  shortcut?: number;
}[] = [
  {
    id: "bot",
    icon: "bot",
    tone: "violet",
    title: "workspace.newBot",
    note: "workspace.createNote",
    shortcut: 1,
  },
  {
    id: "group",
    icon: "users",
    tone: "teal",
    title: "workspace.newGroup",
    note: "workspace.groupNote",
    shortcut: 2,
  },
  {
    id: "import",
    icon: "download",
    tone: "blue",
    title: "builtin.custom.import",
    note: "workspace.newImportNote",
    shortcut: 3,
  },
  {
    id: "conversation-import",
    icon: "message",
    tone: "blue",
    title: "conversationImport.title",
    note: "workspace.importConversationsHint",
  },
  {
    id: "section",
    icon: "folder",
    tone: "amber",
    title: "workspace.newSectionItem",
    note: "workspace.newSectionNote",
    shortcut: 4,
  },
];

/**
 * Anchored under the ＋; ↑↓ / Home / End move, Enter picks, Esc or a click outside closes.
 * ⌘1–4 (Ctrl+1–4) pick a row directly, taking over the old new-chat page's quick picks.
 */
export function NewMenu({
  opener,
  x,
  y,
  close,
  choose,
}: {
  opener: HTMLElement;
  x: number;
  y: number;
  close(): void;
  choose(action: NewMenuAction): void;
}) {
  const t = useT();
  const menu = useRef<HTMLDivElement>(null);
  useMenuPopover(menu, opener, x, y, close);
  const platform = hostPlatform();
  const pick = (action: NewMenuAction) => {
    close();
    choose(action);
  };
  return (
    <div
      ref={menu}
      id="sidebar-new-menu"
      popover="manual"
      role="menu"
      aria-label={t("workspace.new")}
      className={`${styles.menu} ${styles.newMenu}`}
      onKeyDown={(event) => {
        const row =
          (event.metaKey || event.ctrlKey) && /^[1-4]$/.test(event.key)
            ? ROWS.find((item) => item.shortcut === Number(event.key))
            : undefined;
        if (row) {
          event.preventDefault();
          pick(row.id);
          return;
        }
        menuKeys(event, close);
      }}
    >
      {ROWS.map((row) => {
        const shortcut = row.shortcut ? { mod: true, key: String(row.shortcut) } : undefined;
        return (
          <div key={row.id} className={styles.newMenuItem}>
            {row.id === "import" && (
              <p className={styles.newMenuGroup}>{t("workspace.newImportGroup")}</p>
            )}
            {row.id === "section" && <div className={styles.newMenuDivider} />}
            <Button
              variant="ghost"
              role="menuitem"
              data-new-menu={row.id}
              aria-keyshortcuts={shortcut ? shortcutAriaKeys(shortcut, platform) : undefined}
              onClick={() => pick(row.id)}
            >
              <IconTile icon={row.icon} tone={row.tone} size="lg" />
              <span className={styles.newMenuText}>
                <OneLineText className={styles.newMenuTitle}>{t(row.title)}</OneLineText>
                <OneLineText className={styles.newMenuNote}>{t(row.note)}</OneLineText>
              </span>
              {shortcut && (
                <kbd className={styles.newMenuKey}>{formatShortcut(shortcut, platform)}</kbd>
              )}
            </Button>
          </div>
        );
      })}
    </div>
  );
}
