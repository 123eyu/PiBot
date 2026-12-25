import { pickLocalized } from "@pibot/i18n";
import type { ConnectorCatalogCategory, ConnectorCatalogEntry } from "@pibot/plugins-contract/full";
import { useRpc, useSettings } from "@pibot/renderer-kit";
import { Button, Icon, TextField } from "@pibot/ui";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppTile } from "./AppTile.tsx";
import { appLine, secretFields } from "./app-words.ts";
import styles from "./connections.module.css";
import { type Family, families, familyAbilities } from "./families.ts";
import library from "./library.module.css";
import type { Library } from "./use-library.ts";

const CATEGORIES: readonly ConnectorCatalogCategory[] = [
  "communication",
  "productivity",
  "documents",
  "development",
  "lifestyle",
  "local",
];

/** With fewer platforms than this the library says that more are on the way. */
const FEW = 5;

/**
 * Pi Bot's signed connector library, opened from the Apps tab: search or browse by category, one
 * row per platform. Choosing one hands over to the install sheet, or first to its ways to connect.
 */
export function LibraryView({
  library: source,
  initialQuery = "",
  included,
  back,
  choose,
  chooseWay,
  openInstallation,
}: {
  library: Library;
  initialQuery?: string;
  /** Rows of apps that ship with Pi Bot and match the search, listed before the results. */
  included(needle: string): ReactNode[];
  back(): void;
  /** Install, update or finish setting up this entry. */
  choose(entry: ConnectorCatalogEntry): void;
  /** A platform with several ways to connect: ask which one. */
  chooseWay(family: Family): void;
  openInstallation(installationId: string): void;
}) {
  const { t, language } = useSettings();
  const { peer } = useRpc();
  const { state, checking, check } = source;
  const [query, setQuery] = useState(initialQuery);
  const [category, setCategory] = useState<ConnectorCatalogCategory | "all">("all");
  const checked = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const local = (value: { zh: string; en: string }) => pickLocalized(value, language);
  const status = state?.status;
  useEffect(() => {
    // Opening the library is the request to look: the first visit fetches it once.
    if (status !== "never" || checked.current) return;
    checked.current = true;
    void check();
  }, [status, check]);
  // The row that opened this view read as a search field, so typing starts at once.
  useLayoutEffect(() => search.current?.focus({ preventScroll: true }), []);

  const entries = state?.entries ?? [];
  const needle = query.trim().toLowerCase();
  const found = (entry: ConnectorCatalogEntry) =>
    !needle ||
    [
      entry.id,
      ...Object.values(entry.name),
      ...Object.values(entry.description),
      ...Object.values(entry.guide?.sees ?? {}),
      ...Object.values(entry.family?.name ?? {}),
      ...Object.values(entry.family?.way.name ?? {}),
      ...(entry.family?.abilities ?? []).flatMap((ability) => Object.values(ability.name)),
      t(`connections.library.category.${entry.category}`),
    ]
      .join(" ")
      .toLowerCase()
      .includes(needle);
  // A platform is found by any of its ways, and always shows all of them.
  const matches = families(entries).filter((family) => family.entries.some(found));
  const present = CATEGORIES.filter((item) => entries.some((entry) => entry.category === item));
  const groups = CATEGORIES.filter((item) => category === "all" || category === item)
    .map((item) => ({ item, rows: matches.filter((family) => family.category === item) }))
    .filter((group) => group.rows.length > 0);
  const extra = included(needle);
  const severalRow = (family: Family) => {
    const has = (state: ConnectorCatalogEntry["state"]) =>
      family.entries.some((entry) => entry.state === state);
    const state = (["revoked", "update", "installed"] as const).find(has);
    return (
      <div key={family.id} className={styles.row} data-library-family={family.id}>
        <button type="button" className={styles.rowOpen} onClick={() => chooseWay(family)}>
          <AppTile entry={family.entries[0]} />
          <span className={`${styles.rowText} ${library.line}`}>
            <b>{local(family.name)}</b>
            <div>
              {[
                new Intl.ListFormat(language, { type: "conjunction", style: "narrow" }).format(
                  familyAbilities(family).map(({ ability }) => local(ability.name)),
                ),
                t("connections.library.ways.count", { count: family.entries.length }),
              ].join(" · ")}
            </div>
          </span>
        </button>
        {state ? (
          <span className={library.state} data-revoked={state === "revoked" || undefined}>
            {t(`connections.library.state.${state}`)}
          </span>
        ) : (
          <Button className={styles.addButton} onClick={() => chooseWay(family)}>
            {t("connections.library.action.choose")}
          </Button>
        )}
      </div>
    );
  };
  const row = (family: Family) => {
    const [entry, ...others] = family.entries;
    if (!entry || others.length) return severalRow(family);
    const [secret, ...more] = secretFields(entry);
    const installed = entry.state === "installed" || entry.state === "revoked";
    const note =
      entry.state === "app_too_old" || entry.state === "unsupported"
        ? t(`connections.library.state.${entry.state}`)
        : entry.state !== "available"
          ? undefined
          : !secret
            ? t("connections.library.needs.nothing")
            : t("connections.library.needs.key", {
                key: more.length ? t("connections.library.key.generic") : local(secret.title),
              });
    return (
      <div key={entry.id} className={styles.row} data-library-entry={entry.id}>
        <button
          type="button"
          className={styles.rowOpen}
          onClick={() =>
            installed && entry.installationId
              ? openInstallation(entry.installationId)
              : choose(entry)
          }
          disabled={!installed && entry.state !== "available" && entry.state !== "update"}
        >
          <AppTile entry={entry} />
          <span className={`${styles.rowText} ${library.line}`}>
            <b>{local(family.name)}</b>
            <div>
              {note
                ? `${appLine(entry, language, t).replace(/[。.]$/u, "")} · ${note}`
                : appLine(entry, language, t)}
            </div>
          </span>
        </button>
        {entry.state === "available" || entry.state === "update" || entry.fix ? (
          <Button className={styles.addButton} onClick={() => choose(entry)}>
            {entry.fix
              ? t("connections.library.action.fix", { version: entry.version })
              : t(
                  entry.state === "update"
                    ? "connections.library.action.update"
                    : "connections.library.action.install",
                )}
          </Button>
        ) : (
          installed && (
            <span className={library.state} data-revoked={entry.state === "revoked" || undefined}>
              {t(
                entry.state === "revoked"
                  ? "connections.library.state.revoked"
                  : "connections.library.state.installed",
              )}
            </span>
          )
        )}
      </div>
    );
  };
  return (
    <div className={library.view}>
      <div className={library.head}>
        <Button variant="secondary" onClick={back}>
          <Icon name="back" size={14} />
          {t("connections.tab.apps")}
        </Button>
        <TextField
          ref={search}
          label={t("connections.library.search")}
          hideLabel
          type="search"
          placeholder={t("connections.library.search")}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          containerClassName={library.search}
        />
        <Button
          variant="circle"
          aria-label={t("connections.library.check")}
          title={[
            t(checking ? "connections.library.checking" : "connections.library.check"),
            state?.checkedAt &&
              t("connections.library.checkedAt", {
                time: new Date(state.checkedAt).toLocaleString(language === "zh" ? "zh-CN" : "en"),
              }),
          ]
            .filter(Boolean)
            .join(" · ")}
          disabled={!peer || checking}
          onClick={() => void check()}
        >
          <Icon name="refresh" size={16} />
        </Button>
      </div>
      <p className={library.trust} role="status">
        {t(
          checking && !entries.length
            ? "connections.library.checking"
            : "connections.library.intro",
        )}
      </p>
      {status === "never" && !checking && (
        <p className={styles.note}>{t("connections.library.never")}</p>
      )}
      {state?.error && (
        <div className={styles.reauthBanner} role="alert">
          <Icon name="warning" size={16} />
          <span>{t(`connections.library.error.${state.error}`)}</span>
        </div>
      )}
      {status === "ready" && !checking && families(entries).length < FEW && (
        <p className={styles.note}>{t("connections.library.soon")}</p>
      )}
      {present.length > 1 && (
        <div className={library.chips} role="toolbar" aria-label={t("connections.library.search")}>
          {(["all", ...present] as const).map((item) => (
            <button
              key={item}
              type="button"
              className={library.chip}
              aria-pressed={category === item}
              onClick={() => setCategory(item)}
            >
              {item === "all"
                ? t("connections.library.all")
                : t(`connections.library.category.${item}`)}
            </button>
          ))}
        </div>
      )}
      {!groups.length && !extra.length && (entries.length > 0 || needle) && (
        <p className={styles.note}>{t("connections.library.empty")}</p>
      )}
      {extra.length > 0 && (
        <section className={library.group}>
          <h2>{t("connections.library.included")}</h2>
          <div className={styles.rows}>{extra}</div>
        </section>
      )}
      {groups.map(({ item, rows }) => (
        <section key={item} className={library.group}>
          <h2>{t(`connections.library.category.${item}`)}</h2>
          <div className={styles.rows}>{rows.map(row)}</div>
        </section>
      ))}
    </div>
  );
}
