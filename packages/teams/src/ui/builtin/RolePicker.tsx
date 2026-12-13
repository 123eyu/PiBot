// Keep local and downloadable roles in the same approved selection flow.
import { BuiltinRoleCategorySchema, type BuiltinRoleView } from "@pibot/protocol";
import { useNavigation, useT } from "@pibot/renderer-kit";
import { Button, Icon, OneLineText } from "@pibot/ui";
import {
  forwardRef,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import styles from "./builtin.module.css";
import { CatalogCard, CatalogNotice, CatalogRefresh } from "./CloudCatalog.tsx";
import { catalogCandidates, catalogMatches, withInstalled } from "./catalog-model.ts";
import { useRoleCategoryExtensions } from "./role-extensions.tsx";
import { matchRolesByDescription } from "./role-match.ts";
import { RoleAvatar, roleTone, useBuiltinCatalog } from "./shared.tsx";
import { useRoleCatalog } from "./use-role-catalog.ts";

type RoleImportTarget = { kind: "role"; id: string; version: number };

type Category = (typeof BuiltinRoleCategorySchema.options)[number];

/** Name, Bot name or summary contains the query (case-insensitive); blank keeps every role. */
export function filterRoles(roles: readonly BuiltinRoleView[], query: string): BuiltinRoleView[] {
  const needle = query.trim().toLocaleLowerCase();
  return roles.filter(
    (role) =>
      !needle ||
      [role.name, role.defaultBotName, role.summary].some((text) =>
        text.toLocaleLowerCase().includes(needle),
      ),
  );
}

export function RoleSearch({
  query,
  change,
  trailing,
  disabled,
}: {
  query: string;
  change(value: string): void;
  disabled?: boolean;
  trailing?: ReactNode;
}) {
  const t = useT();
  return (
    <div className={styles.catalogSearch}>
      <label className={styles.searchField}>
        <Icon name="search" size={15} />
        <input
          className={styles.search}
          disabled={disabled}
          type="search"
          aria-label={t("builtin.role.search")}
          placeholder={t("builtin.role.search")}
          value={query}
          maxLength={100}
          onChange={(event) => change(event.currentTarget.value)}
        />
      </label>
      {trailing}
    </div>
  );
}

/** One soft role card in the role's colour: avatar, bold name, two-line clamped description. */
export const RoleCard = forwardRef<
  HTMLButtonElement,
  {
    role: BuiltinRoleView;
    pressed?: boolean;
    highlighted?: boolean;
    disabled?: boolean;
    onPick(role: BuiltinRoleView): void;
    onConfigureImage?(): void;
  }
>(({ role, pressed, highlighted, disabled, onPick, onConfigureImage }, ref) => {
  const t = useT();
  const unavailableImage = role.unavailable === "no_image_model";
  if (unavailableImage && onConfigureImage) {
    return (
      <div
        className={`${styles.choice} ${styles.unavailableCard}`}
        style={roleTone(role)}
        title={t("builtin.role.unavailable")}
      >
        <RoleAvatar role={role} size={32} />
        <span className={styles.choiceText}>
          <span className={styles.choiceName}>
            <OneLineText>{role.name}</OneLineText>
          </span>
          <button
            type="button"
            className={styles.configureLink}
            disabled={disabled}
            onClick={onConfigureImage}
          >
            <OneLineText>{`${t("builtin.role.configureImage")} ›`}</OneLineText>
          </button>
        </span>
      </div>
    );
  }
  const blurb = role.unavailable ? t("builtin.role.unavailable") : role.summary;
  return (
    <button
      type="button"
      className={styles.choice}
      style={roleTone(role)}
      aria-pressed={pressed}
      data-highlighted={highlighted || undefined}
      disabled={disabled || !!role.unavailable}
      title={blurb}
      ref={ref}
      onClick={() => onPick(role)}
    >
      <RoleAvatar role={role} size={32} />
      <span className={styles.choiceText}>
        <span className={styles.choiceName}>
          <OneLineText>{role.name}</OneLineText>
        </span>
        <span className={styles.choiceBlurb}>{blurb}</span>
      </span>
    </button>
  );
});
RoleCard.displayName = "RoleCard";

/**
 * Role browser shared by New Bot (with top description bar + highlighted closest matches)
 * and Welcome Step 3's "More roles" view (with plain search).
 */
export function RoleBrowser({
  roles,
  loaded,
  onPick,
  selected,
  disabled,
  trailing,
  onInstalled,
  target,
  describeMode = false,
  onCreateByDescription,
  onConfigureImage,
}: {
  roles: readonly BuiltinRoleView[];
  loaded: boolean;
  onPick(role: BuiltinRoleView): void;
  selected?: string;
  disabled?: boolean;
  trailing?: ReactNode;
  onInstalled?(): void;
  target?: RoleImportTarget;
  describeMode?: boolean;
  onCreateByDescription?(description: string, suggestedRole?: BuiltinRoleView): void;
  onConfigureImage?(): void;
}) {
  const t = useT();
  const cloud = useRoleCatalog(target);
  const availableRoles = withInstalled(roles, cloud.catalog?.roles);
  const candidates = catalogCandidates(cloud.state?.entries ?? [], "role");
  const local = new Map(availableRoles.map((role) => [role.id, role]));
  const remote = new Map(candidates.map((entry) => [entry.id, entry]));
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category | "all">("all");
  const extensions = useRoleCategoryExtensions();
  const [extension, setExtension] = useState<string>();
  const shown = extensions.find((item) => item.id === extension);
  const inputRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  // `/` focuses the top search / description input when not typing in another field.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const categories = BuiltinRoleCategorySchema.options.filter(
    (value) =>
      availableRoles.some((role) => role.category === value) ||
      candidates.some((entry) => entry.category === value),
  );

  // In describeMode, keep the catalog browsable and highlight closest matches for a sentence.
  const describedMatches = describeMode ? matchRolesByDescription(availableRoles, query) : [];
  const highlightedIds = new Set(describedMatches.map((role) => role.id));

  const matches = describeMode ? availableRoles : filterRoles(availableRoles, query);
  const matchedIds = new Set(matches.map((role) => role.id));
  const found = matches.filter(
    (role) => !remote.has(role.id) && (category === "all" || role.category === category),
  );
  const downloads = candidates.filter(
    (entry) =>
      (category === "all" || entry.category === category) &&
      (describeMode || catalogMatches(entry, cloud.language, query) || matchedIds.has(entry.id)),
  );
  const targetRole = target && availableRoles.find((role) => role.id === target.id);
  const targetReady = !!targetRole && targetRole.version >= target.version;
  const targetRef = useRef<HTMLButtonElement>(null);
  const targetDone = useRef(false);
  useLayoutEffect(() => {
    if (!targetReady || targetDone.current) return;
    targetDone.current = true;
    targetRef.current?.focus();
    targetRef.current?.scrollIntoView({ block: "center" });
    onPick(targetRole);
  }, [targetReady, targetRole, onPick]);

  async function download(entry: (typeof candidates)[number]) {
    const catalog = await cloud.install(entry);
    if (!catalog) return;
    onInstalled?.();
    const role = catalog.roles.find((value) => value.id === entry.id);
    if (role) onPick(role);
  }

  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const onGridKeyDown = (event: KeyboardEvent) => {
      if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(event.key)) return;
      const buttons = [...grid.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (index < 0) return;
      event.preventDefault();
      const cols = 3;
      const delta =
        event.key === "ArrowRight"
          ? 1
          : event.key === "ArrowLeft"
            ? -1
            : event.key === "ArrowDown"
              ? cols
              : -cols;
      const next = buttons[Math.max(0, Math.min(buttons.length - 1, index + delta))];
      next?.focus();
    };
    grid.addEventListener("keydown", onGridKeyDown);
    return () => grid.removeEventListener("keydown", onGridKeyDown);
  }, []);

  return (
    <>
      {describeMode && onCreateByDescription ? (
        <>
          <form
            className={styles.describeBar}
            onSubmit={(event) => {
              event.preventDefault();
              onCreateByDescription(query.trim(), describedMatches[0]);
            }}
          >
            <Icon name="edit" size={16} className={styles.describeIcon} />
            <input
              ref={inputRef}
              className={styles.describeInput}
              disabled={!!cloud.busy}
              aria-label={t("builtin.custom.describePlaceholder")}
              placeholder={t("builtin.custom.describePlaceholder")}
              value={query}
              maxLength={400}
              onChange={(event) => {
                setQuery(event.currentTarget.value);
                setExtension(undefined);
              }}
            />
            <Button type="submit" className={styles.describeSubmit} disabled={!!cloud.busy}>
              <OneLineText>{t("builtin.custom.createByDescription")}</OneLineText>
            </Button>
          </form>
          <p className={styles.note}>
            {t(describedMatches.length > 0 ? "builtin.role.hintMatched" : "builtin.role.hint")}
          </p>
        </>
      ) : (
        <RoleSearch
          query={query}
          disabled={!!cloud.busy}
          trailing={<CatalogRefresh cloud={cloud} />}
          change={(value) => {
            setQuery(value);
            setCategory("all");
            setExtension(undefined);
          }}
        />
      )}

      <CatalogNotice cloud={cloud} />
      {target && cloud.targetMissing && (
        <p role="status" className={styles.note}>
          {t("builtin.cloud.targetMissing")}
        </p>
      )}

      {(categories.length > 1 || extensions.length > 0 || describeMode) && (
        <div className={styles.catsRow}>
          <fieldset className={styles.cats} aria-label={t("builtin.category.label")}>
            {(["all", ...categories] as const).map((value) => (
              <button
                key={value}
                type="button"
                disabled={!!cloud.busy}
                aria-pressed={!shown && category === value}
                onClick={() => {
                  setCategory(value);
                  setExtension(undefined);
                }}
              >
                <OneLineText>{t(`builtin.category.${value}`)}</OneLineText>
              </button>
            ))}
            {extensions.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={!!cloud.busy}
                aria-pressed={shown?.id === item.id}
                onClick={() => setExtension(item.id)}
              >
                <OneLineText>{item.label}</OneLineText>
              </button>
            ))}
          </fieldset>
          {describeMode && <CatalogRefresh cloud={cloud} />}
        </div>
      )}

      {shown?.render()}
      {!shown && !describeMode && loaded && !found.length && !downloads.length && query.trim() && (
        <p role="status" className={styles.note}>
          {t("builtin.role.none", { name: query.trim() })}
        </p>
      )}

      {!shown && (
        <div ref={gridRef} className={styles.roles}>
          {found.map((role) => (
            <RoleCard
              key={role.id}
              role={role}
              pressed={selected === undefined ? undefined : selected === role.id}
              highlighted={highlightedIds.has(role.id)}
              disabled={disabled || !!cloud.busy}
              onPick={onPick}
              onConfigureImage={onConfigureImage}
              ref={role.id === target?.id ? targetRef : undefined}
            />
          ))}
          {downloads.map((entry) => (
            <CatalogCard
              key={entry.id}
              entry={entry}
              cloud={cloud}
              role={local.get(entry.id)}
              pressed={selected === undefined ? undefined : selected === entry.id}
              disabled={disabled}
              onInstalled={() => void download(entry)}
            />
          ))}
          {trailing}
        </div>
      )}
    </>
  );
}

/**
 * First page of "New Bot": describe what the Bot should do at the top (creating directly from
 * description or highlighting closest roles below), or pick any built-in / external role.
 */
export function RolePicker({
  onCustom,
  onPick,
  onConfigureImage,
  hideTitle = false,
  target,
}: {
  onCustom(description?: string, suggestedRole?: BuiltinRoleView): void;
  onPick(role: BuiltinRoleView): void;
  onConfigureImage?(): void;
  hideTitle?: boolean;
  target?: RoleImportTarget;
}) {
  const t = useT();
  const { openWorkspace, openSettings } = useNavigation();
  const id = useId();
  const { catalog, error, reload } = useBuiltinCatalog();
  return (
    <section
      className={styles.stack}
      {...(hideTitle
        ? { "aria-label": t("builtin.role.title") }
        : { "aria-labelledby": `${id}-title` })}
    >
      {!hideTitle && (
        <h1 id={`${id}-title`} className={styles.heading}>
          {t("builtin.role.title")}
        </h1>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {t("builtin.role.loadFailed")}
        </p>
      )}
      {!catalog && !error && (
        <p role="status" className={styles.note}>
          {t("common.loading")}
        </p>
      )}
      <RoleBrowser
        roles={catalog?.roles ?? []}
        loaded={!!catalog}
        onInstalled={reload}
        onPick={onPick}
        target={target}
        describeMode
        onCreateByDescription={(description, suggestedRole) => onCustom(description, suggestedRole)}
        onConfigureImage={onConfigureImage ?? (() => openSettings("models"))}
      />
      <p className={styles.importInline}>
        <span>{t("builtin.custom.importLead")} </span>
        <button
          type="button"
          className={styles.inlineLink}
          onClick={() => openWorkspace({ name: "team" })}
        >
          {t("builtin.custom.importLink")}
        </button>
      </p>
    </section>
  );
}
