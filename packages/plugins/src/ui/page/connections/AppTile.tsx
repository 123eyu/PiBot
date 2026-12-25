import type { ConnectorCatalogCategory, ConnectorCatalogEntry } from "@pibot/plugins-contract/full";
import { Icon, type IconName } from "@pibot/ui";
import styles from "./connections.module.css";

type AppTone = "blue" | "teal" | "orange" | "violet" | "green" | "pink" | "amber";
interface Mark {
  icon: IconName;
  tone: AppTone;
}

/** Apps that ship with Pi Bot, by id. */
const BUILT_IN: Readonly<Record<string, Mark>> = {
  calendar: { icon: "calendar", tone: "orange" },
  contacts: { icon: "users", tone: "teal" },
  reminders: { icon: "check", tone: "violet" },
  notes: { icon: "edit", tone: "amber" },
  "system-settings": { icon: "settings", tone: "blue" },
  douyin: { icon: "play", tone: "pink" },
  "image-inspiration": { icon: "image", tone: "violet" },
};
const GLYPH: Record<NonNullable<NonNullable<ConnectorCatalogEntry["guide"]>["icon"]>, Mark> = {
  code: { icon: "terminal", tone: "violet" },
  mail: { icon: "inbox", tone: "blue" },
  document: { icon: "file", tone: "teal" },
  weather: { icon: "sun", tone: "amber" },
  map: { icon: "globe", tone: "green" },
  package: { icon: "box", tone: "orange" },
  chat: { icon: "message", tone: "pink" },
  web: { icon: "search", tone: "blue" },
};
const CATEGORY: Record<ConnectorCatalogCategory, Mark> = {
  development: GLYPH.code,
  documents: GLYPH.document,
  communication: GLYPH.chat,
  productivity: { icon: "briefcase", tone: "teal" },
  lifestyle: { icon: "home", tone: "amber" },
  local: { icon: "laptop", tone: "blue" },
};

/**
 * An app's square. Neutral glyphs by what the app is for: provider logos are their owners' marks
 * and are not shown for apps Pi Bot publishes itself.
 */
export function AppTile({
  builtin,
  entry,
  category,
}: {
  builtin?: string;
  entry?: Pick<ConnectorCatalogEntry, "guide" | "category">;
  category?: ConnectorCatalogCategory;
}) {
  const kind = entry?.category ?? category;
  const mark = (builtin === undefined ? undefined : BUILT_IN[builtin]) ??
    (entry?.guide?.icon && GLYPH[entry.guide.icon]) ??
    (kind && CATEGORY[kind]) ?? { icon: "puzzle" as const, tone: "blue" as const };
  return (
    <span className={styles.icon} data-tone={mark.tone} aria-hidden="true">
      <Icon name={mark.icon} size={19} strokeWidth={2} />
    </span>
  );
}
