import { pickLocalized } from "@pibot/i18n";
import type { ConnectorCatalogEntry } from "@pibot/plugins-contract/full";
import { useSettings } from "@pibot/renderer-kit";
import { Button, OneLineText } from "@pibot/ui";
import { ConnectorPanel } from "../ConnectorPanel.tsx";
import { AppTile } from "./AppTile.tsx";
import styles from "./connections.module.css";
import { type Family, familyAbilities } from "./families.ts";
import library from "./library.module.css";

/**
 * One platform with more than one way to connect it: what it can do, then the ways, each saying
 * plainly what it gives and what it does not. Ways that need an app of one's own are folded away
 * unless there is no other.
 */
export function FamilySheet({
  family,
  choose,
  openInstallation,
  close,
}: {
  family: Family;
  /** Install, update or finish setting up this way. */
  choose(entry: ConnectorCatalogEntry): void;
  openInstallation(installationId: string): void;
  close(): void;
}) {
  const { t, language } = useSettings();
  const local = (value: { zh: string; en: string }) => pickLocalized(value, language);
  const wayName = (entry: ConnectorCatalogEntry) => local(entry.family?.way.name ?? entry.name);
  const [first] = family.entries;
  const easy = family.entries.filter((entry) => !entry.family?.way.advanced);
  const shown = easy.length ? easy : family.entries;
  const folded = family.entries.filter((entry) => !shown.includes(entry));

  const way = (entry: ConnectorCatalogEntry) => {
    const blocked = entry.state === "app_too_old" || entry.state === "unsupported";
    const installed = entry.state === "installed" || (entry.state === "revoked" && !entry.fix);
    return (
      <div key={entry.id} className={library.way} data-library-entry={entry.id}>
        <div>
          <b>{wayName(entry)}</b>
          {entry.family && <p>{local(entry.family.way.can)}</p>}
          {entry.family?.way.cannot && (
            <p className={library.muted}>{local(entry.family.way.cannot)}</p>
          )}
          {entry.state !== "available" && (
            <span className={library.state} data-revoked={entry.state === "revoked" || undefined}>
              {t(`connections.library.state.${entry.state}`)}
            </span>
          )}
        </div>
        <Button
          variant={installed ? "secondary" : undefined}
          className={installed ? undefined : styles.addButton}
          disabled={blocked}
          onClick={() =>
            installed && entry.installationId
              ? openInstallation(entry.installationId)
              : choose(entry)
          }
        >
          <OneLineText>
            {installed
              ? t("connections.library.action.open")
              : entry.fix
                ? t("connections.library.action.fix", { version: entry.version })
                : t(
                    entry.state === "update"
                      ? "connections.library.action.update"
                      : "connections.library.action.install",
                  )}
          </OneLineText>
        </Button>
      </div>
    );
  };

  return (
    <ConnectorPanel
      title={local(family.name)}
      leading={<AppTile entry={first} />}
      subtitle={t("connections.library.reviewed")}
      close={close}
    >
      <div className={library.sheet}>
        <section>
          <h3>{t("connections.library.abilities")}</h3>
          <ul className={library.list}>
            {familyAbilities(family).map(({ ability, writes, entries }) => (
              <li key={ability.id}>
                {local(ability.name)}
                <div className={library.muted}>
                  {[
                    t(
                      writes
                        ? "connections.library.abilities.off"
                        : "connections.library.abilities.read",
                    ),
                    entries.length < family.entries.length &&
                      t("connections.library.ways.only", {
                        ways: new Intl.ListFormat(language, { type: "disjunction" }).format(
                          entries.map(wayName),
                        ),
                      }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h3>{t("connections.library.ways")}</h3>
          {shown.map(way)}
          {folded.length > 0 && (
            <details className={library.more}>
              <summary>{t("connections.library.ways.advanced")}</summary>
              <div>{folded.map(way)}</div>
            </details>
          )}
        </section>
      </div>
    </ConnectorPanel>
  );
}
