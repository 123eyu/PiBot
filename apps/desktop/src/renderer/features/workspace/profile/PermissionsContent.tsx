import { type Category, type Level, PI_MANAGER_CATEGORIES } from "@pibot/protocol";
import {
  PermissionRow,
  botPanelStyles as styles,
  useNavigation,
  useSettings,
  useT,
} from "@pibot/renderer-kit";
import { Button, Icon, IconTile, type IconTileProps, Switch } from "@pibot/ui";
import { type ReactNode, useState } from "react";
import { CATEGORY_LOOK } from "../../settings/permissions/permission-operations.tsx";
import permissionStyles from "../../settings/permissions/permissions.module.css";
import type { usePermissions } from "../../settings/permissions/use-permissions.ts";
import { ProfileNetwork } from "./ProfileNetwork.tsx";

type PermissionState = ReturnType<typeof usePermissions>;
const levels: Level[] = ["never", "ask", "always"];
const operations: Category[] = ["run_command", "read_file", "list_dir", "write_file"];
const connections: Category[] = [
  "connector",
  "send_out",
  "read_ai_config",
  "read_messages",
  "agent_delegation",
  "bot_contact",
];
const device: Category[] = ["computer", "phone_control"];

function effectiveLevel(state: PermissionState, category: Category) {
  return (
    state.data?.effective?.levels[category] ??
    state.data?.overrides?.[category] ??
    state.global?.levels[category] ??
    "never"
  );
}

export function PermissionCategoryRow({
  state,
  category,
  soon = false,
  options = levels,
  note,
}: {
  state: PermissionState;
  category: Category;
  soon?: boolean;
  options?: readonly Level[];
  note?: string;
}) {
  const t = useT();
  const override = state.data?.overrides?.[category];
  return (
    <PermissionRow<Level>
      icon={{ name: CATEGORY_LOOK[category][0], tone: CATEGORY_LOOK[category][1] }}
      label={t(`permissions.category.${category}`)}
      value={effectiveLevel(state, category)}
      overridden={override !== undefined}
      disabled={state.busy || state.refreshing || !state.connected || state.error || soon}
      note={soon ? t("common.comingSoon") : note}
      options={options.map((value) => ({ value, label: t(`permissions.level.${value}`) }))}
      change={(value) => void state.save({ levels: { [category]: value } })}
      restore={() => void state.save({ levels: { [category]: null } })}
    />
  );
}

/** Shared presentation; the caller owns the Bot or group scope and every persistence action. */
export function PermissionsContent({
  state,
  description,
  imageOnly = false,
  computer,
  grants,
  local,
  browser,
  activity,
  piManager = false,
}: {
  state: PermissionState;
  description: ReactNode;
  imageOnly?: boolean;
  /** The default Pi's own page: its management and dispatch levels lead the list. */
  piManager?: boolean;
  computer?: ReactNode;
  grants?: ReactNode;
  local?: ReactNode;
  browser?: ReactNode;
  activity?: ReactNode;
}) {
  const { t, language } = useSettings();
  const [overridesOnly, setOverridesOnly] = useState(false);
  const overrides = state.data?.overrides;
  const changed = (category: Category) => overrides?.[category] !== undefined;
  const categories = imageOnly
    ? (["read_messages"] as const)
    : [
        ...operations,
        "web" as const,
        ...device,
        ...connections,
        ...(piManager ? PI_MANAGER_CATEGORIES : []),
      ];
  const overrideCount =
    categories.filter(changed).length +
    Number(!!overrides?.network) +
    Number(!!overrides?.sandboxCommandMode);
  const groupSummary = (items: readonly Category[]) =>
    levels
      .flatMap((level) => {
        const count = items.filter((item) => effectiveLevel(state, item) === level).length;
        return count ? [`${t(`panel.permissionSummary.${level}`)} ${count}`] : [];
      })
      .join(" · ");
  const rows = (items: readonly Category[]) =>
    items
      .filter((category) => !overridesOnly || changed(category))
      .map((category) => (
        <PermissionCategoryRow
          key={category}
          state={state}
          category={category}
          note={
            PI_MANAGER_CATEGORIES.find((entry) => entry === category) &&
            t(`permissions.note.${category as (typeof PI_MANAGER_CATEGORIES)[number]}`)
          }
          options={
            category === "send_out" ||
            category === "read_ai_config" ||
            category === "bot_contact" ||
            (category === "phone_control" && effectiveLevel(state, category) !== "always")
              ? ["never", "ask"]
              : levels
          }
        />
      ));
  const category = (
    label: string,
    items: readonly Category[],
    children?: ReactNode,
    extraOverride = false,
    look?: Pick<IconTileProps, "icon" | "tone">,
  ) => {
    const modified = items.some(changed) || extraOverride;
    if (overridesOnly && !modified) return null;
    return (
      <details className={styles.permissionCategory} data-permission-category>
        <summary>
          {look && <IconTile {...look} size="lg" />}
          <span className={styles.rowText}>
            <strong>{label}</strong>
            {items.length > 0 && <small>{groupSummary(items)}</small>}
          </span>
          {modified && (
            <span
              role="img"
              className={styles.permissionChanged}
              aria-label={t("panel.overridden")}
            />
          )}
          <Icon name="chevronRight" size={14} className={styles.foldChevron} />
        </summary>
        {children}
      </details>
    );
  };
  const disabled = state.busy || state.refreshing || !state.connected || state.error;
  const externalLanguagePackActive = language !== "zh" && language !== "en";
  return (
    <div className={styles.stack}>
      {externalLanguagePackActive && (
        <p role="note" className={permissionStyles.languageLockNotice}>
          <Icon name="shield" size={14} />
          <span>{t("languagePacks.lockNotice")}</span>
        </p>
      )}
      <p className={styles.note}>{description}</p>
      {state.error && (
        <p role="alert" className={styles.error}>
          {t("workspace.failed")}{" "}
          <Button variant="pill" onClick={() => void state.refresh()}>
            {t("common.retry")}
          </Button>
        </p>
      )}
      {!state.data && !state.error && (
        <p role="status" className={styles.note}>
          {t("common.loading")}
        </p>
      )}
      {state.data && state.global && (
        <>
          <section className={styles.permissionOverview} data-permission-overview>
            <strong>{t("panel.permissionOverview")}</strong>
            <span>{t("panel.permissionOverrides", { count: overrideCount })}</span>
            <p>{t("panel.permissionLimits")}</p>
            {(["always", "ask", "never"] as const).map((level) => {
              const matching = categories.filter(
                (category) => effectiveLevel(state, category) === level,
              );
              return (
                <section key={level} className={styles.permissionLevel} data-level={level}>
                  <strong>{t(`panel.permissionSummary.${level}`)}</strong>
                  <ul className={styles.permissionCounts}>
                    {matching.length ? (
                      matching.map((category) => (
                        <li className={styles.permissionCount} key={category}>
                          {t(`permissions.category.${category}`)}
                        </li>
                      ))
                    ) : (
                      <li className={styles.permissionCount}>{t("panel.permissionNone")}</li>
                    )}
                  </ul>
                </section>
              );
            })}
          </section>
          <div className={styles.permissionFilter}>
            <span>{t("panel.permissionsByCategory")}</span>
            <span className={styles.permissionFilter}>
              {t("panel.permissionsChangedOnly")}
              <Switch
                label={t("panel.permissionsChangedOnly")}
                checked={overridesOnly}
                onCheckedChange={setOverridesOnly}
              />
            </span>
          </div>
          {imageOnly ? (
            <>
              {category(t("panel.chatHistory"), categories, rows(categories))}
              {grants}
            </>
          ) : (
            <>
              {category(
                t("permissions.operations"),
                operations,
                <>
                  {rows(operations)}
                  {local}
                </>,
                !!overrides?.sandboxCommandMode,
                { icon: "terminal", tone: "amber" },
              )}
              {category(
                t("permissions.network"),
                ["web"],
                <>
                  {rows(["web"])}
                  {(!overridesOnly || overrides?.network) && (
                    <ProfileNetwork
                      network={state.data.effective?.network ?? state.data.network}
                      inherited={!overrides?.network}
                      disabled={disabled}
                      save={state.save}
                    />
                  )}
                </>,
                !!overrides?.network,
                { icon: "network", tone: "green" },
              )}
              {category(
                t("permissions.category.computer"),
                device,
                <>
                  {(!overridesOnly || changed("computer")) && computer}
                  {rows(["phone_control"])}
                </>,
                false,
                { icon: "hand", tone: "pink" },
              )}
              {category(
                t("permissions.connectionsAndSending"),
                connections,
                <>
                  {rows(connections)}
                  {overrides?.confirmEverySend && (
                    <p className={styles.note}>{t("permissions.confirmEverySend")}</p>
                  )}
                  {grants}
                </>,
                !!overrides?.confirmEverySend,
                { icon: "send", tone: "violet" },
              )}
              {browser &&
                category(t("panel.browser"), [], browser, false, { icon: "globe", tone: "blue" })}
              {piManager &&
                category(
                  t("permissions.piSection"),
                  PI_MANAGER_CATEGORIES,
                  <>
                    {rows(PI_MANAGER_CATEGORIES)}
                    <p className={styles.note}>{t("permissions.piNote")}</p>
                  </>,
                  false,
                  { icon: "users", tone: "violet" },
                )}
            </>
          )}
        </>
      )}
      {activity}
    </div>
  );
}

export function PermissionActivity({ botId, groupId }: { botId?: string; groupId?: string }) {
  const t = useT(),
    { openAudit } = useNavigation();
  return (
    <div className={styles.card}>
      <button
        type="button"
        className={`${styles.cardRow} ${styles.rowButton}`}
        onClick={() => openAudit(botId, groupId)}
      >
        <IconTile icon="audit" tone="teal" size="lg" />
        <span className={styles.rowText}>
          <strong>{t("panel.activity")}</strong>
        </span>
        <Icon name="chevronRight" size={16} />
      </button>
    </div>
  );
}
