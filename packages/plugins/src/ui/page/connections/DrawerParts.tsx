import { useSettings } from "@pibot/renderer-kit";
import { Icon, type IconName, IconTile, OneLineText, Tabs, type Tone } from "@pibot/ui";
import { type ReactNode, useState } from "react";
import styles from "./drawer.module.css";
import { letterTone, monogram } from "./Faces.tsx";

/** The connection's letter tile, matching its card colour. */
export function ConnectionTile({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  return (
    <span className={styles.tile} data-tone={letterTone(name)} data-size={size} aria-hidden="true">
      {monogram(name)}
    </span>
  );
}

/** Tile, name with its status, one line, chips, and optional actions. */
export function DrawerHero({
  name,
  note,
  status,
  chips,
  actions,
}: {
  name: string;
  note?: ReactNode;
  status?: ReactNode;
  chips?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className={styles.hero}>
      <ConnectionTile name={name} />
      <div className={styles.heroText}>
        <span className={styles.heroName}>
          {name}
          {status}
        </span>
        {note && <span className={styles.heroNote}>{note}</span>}
        {chips && <span className={styles.chips}>{chips}</span>}
      </div>
      {actions && <div className={styles.heroActions}>{actions}</div>}
    </div>
  );
}

export interface DrawerTab<T extends string> {
  value: T;
  label: string;
  count?: number | string;
}

/**
 * Sticky underline tab bar for connection details (Overview · Who can use · Tools · Advanced).
 * Keeps labels single-line with ellipsis fallback so longer English labels never break layout.
 */
export function DrawerUnderlineTabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
}: {
  label: string;
  tabs: readonly DrawerTab<T>[];
  value: T;
  onChange(value: T): void;
}) {
  return (
    <div className={styles.underlineTabs} role="tablist" aria-label={label}>
      {tabs.map((tab) => {
        const active = tab.value === value;
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            className={styles.underlineTab}
            data-active={active || undefined}
            onClick={() => onChange(tab.value)}
            onKeyDown={(event) => {
              const index = tabs.findIndex((item) => item.value === tab.value);
              if (index < 0) return;
              if (event.key === "ArrowRight") {
                event.preventDefault();
                const next = tabs[(index + 1) % tabs.length];
                if (next) onChange(next.value);
              } else if (event.key === "ArrowLeft") {
                event.preventDefault();
                const prev = tabs[(index - 1 + tabs.length) % tabs.length];
                if (prev) onChange(prev.value);
              }
            }}
          >
            <OneLineText>{tab.label}</OneLineText>
            {tab.count !== undefined && <span className={styles.tabCount}>{tab.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Legacy segmented tabs kept for compatibility if needed. */
export function DrawerTabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
}: {
  label: string;
  tabs: readonly DrawerTab<T>[];
  value: T;
  onChange(value: T): void;
}) {
  return (
    <Tabs
      className={styles.tabs}
      label={label}
      tabs={tabs}
      value={value}
      onValueChange={onChange}
    />
  );
}

export type NowCardTone = "ok" | "warn" | "danger" | "info" | "neutral";

const NOW_ICON_TONE: Record<NowCardTone, Tone> = {
  ok: "green",
  warn: "amber",
  danger: "red",
  info: "blue",
  neutral: "neutral",
};

/**
 * The single prioritized "Now" card below the panel header. Shows the single most urgent thing
 * (action needed > error > in progress > normal highlight) with one clear next action.
 */
export function NowCard({
  tone,
  icon,
  title,
  note,
  actions,
  link,
  glow = false,
  role,
  children,
}: {
  tone: NowCardTone;
  icon: IconName;
  title: string;
  note?: ReactNode;
  actions?: ReactNode;
  link?: ReactNode;
  glow?: boolean;
  role?: "status" | "alert" | "note";
  children?: ReactNode;
}) {
  return (
    <section
      className={styles.nowCard}
      data-tone={tone}
      data-glow={glow || undefined}
      role={role}
      aria-live={role === "alert" ? "assertive" : role === "status" ? "polite" : undefined}
    >
      <div className={styles.nowHead}>
        <IconTile icon={icon} tone={NOW_ICON_TONE[tone]} size="sm" />
        <div className={styles.nowText}>
          <strong className={styles.nowTitle}>{title}</strong>
          {note && <div className={styles.nowNote}>{note}</div>}
        </div>
      </div>
      {children && <div className={styles.nowBody}>{children}</div>}
      {actions && <div className={styles.nowActions}>{actions}</div>}
      {link && <div className={styles.nowLink}>{link}</div>}
    </section>
  );
}

/** Animated wrapper for tab panel transitions (fade-in using --dur-base). */
export function TabStage({ stageKey, children }: { stageKey: string; children: ReactNode }) {
  return (
    <div key={stageKey} role="tabpanel" className={styles.tabStage}>
      {children}
    </div>
  );
}

/** Animated wrapper for pushed sub-pages (slides in horizontally, fades under reduced motion). */
export function PushStage({ stageKey, children }: { stageKey: string; children: ReactNode }) {
  return (
    <div key={stageKey} className={styles.pushStage}>
      {children}
    </div>
  );
}

/**
 * One setting as a labelled input box. A secret is masked with a show toggle and carries the
 * key-store note; the value is never echoed anywhere else.
 */
export function DrawerField({
  id,
  label,
  required,
  secret,
  note,
  error,
  icon,
  children,
}: {
  id: string;
  label: string;
  required?: boolean;
  secret?: boolean;
  note?: ReactNode;
  error?: ReactNode;
  icon?: IconName;
  children: ReactNode;
}) {
  const { t } = useSettings();
  return (
    <div className={styles.field}>
      <label className={styles.fieldLabel} htmlFor={id}>
        {label}
        {required && <small>{t("connections.drawer.required")}</small>}
      </label>
      <div className={styles.inputBox}>
        {(icon || secret) && <Icon name={icon ?? "key"} size={16} />}
        {children}
      </div>
      {error && (
        <span role="alert" className={styles.fieldError}>
          {error}
        </span>
      )}
      {note && <span className={styles.fieldNote}>{note}</span>}
      {secret && <span className={styles.fieldNote}>{t("connections.drawer.secretNote")}</span>}
    </div>
  );
}

/** A password input with its eye toggle; showing never leaves this input. */
export function SecretInput({
  id,
  label,
  value,
  disabled,
  placeholder,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  disabled?: boolean;
  placeholder?: string;
  onChange(value: string): void;
}) {
  const { t } = useSettings();
  const [shown, setShown] = useState(false);
  return (
    <>
      <input
        id={id}
        type={shown ? "text" : "password"}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete="new-password"
        spellCheck={false}
        maxLength={16384}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      <button
        type="button"
        className={styles.eye}
        aria-pressed={shown}
        aria-label={t(shown ? "connections.drawer.hideSecret" : "connections.drawer.showSecret", {
          name: label,
        })}
        title={t(shown ? "connections.drawer.hideSecret" : "connections.drawer.showSecret", {
          name: label,
        })}
        onClick={() => setShown((value) => !value)}
      >
        <Icon name={shown ? "hide" : "eye"} size={16} />
      </button>
    </>
  );
}
