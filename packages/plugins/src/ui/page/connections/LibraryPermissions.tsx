import { pickLocalized } from "@pibot/i18n";
import type { ConnectorCatalogEntry } from "@pibot/plugins-contract/full";
import { useSettings } from "@pibot/renderer-kit";
import { Chip } from "@pibot/ui";
import library from "./library.module.css";

function size(bytes: number) {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Every exact site, setting and tool the package declares; consent covers all of it. */
export function Permissions({ entry }: { entry: ConnectorCatalogEntry }) {
  const { t, language } = useSettings();
  const local = (value: { zh: string; en: string }) => pickLocalized(value, language);
  const { permissions } = entry;
  const outward = new Set(permissions.outwardTools);
  const describe = (tool: string) => {
    const text = entry.toolDescriptions[tool];
    return text ? local(text) : undefined;
  };
  const list = (tools: readonly string[]) => (
    <ul className={library.list}>
      {tools.map((tool) => (
        <li key={tool}>
          <code>{tool}</code>
          {outward.has(tool) && <Chip tone="warn">{t("connections.library.install.outward")}</Chip>}
          {describe(tool) && <div className={library.muted}>{describe(tool)}</div>}
        </li>
      ))}
    </ul>
  );
  return (
    <div className={library.sheet}>
      <section>
        <h3>{t("connections.library.install.domains")}</h3>
        <ul className={library.list}>
          {permissions.networkDomains.map((domain) => (
            <li key={domain}>
              <code>{domain}</code>
            </li>
          ))}
        </ul>
      </section>
      {permissions.credentials.length > 0 && (
        <section>
          <h3>{t("connections.library.install.credentials")}</h3>
          <ul className={library.list}>
            {permissions.credentials.map((field) => (
              <li key={field.key}>
                {local(field.title)}
                {field.secret && (
                  <span className={library.muted}>
                    {" "}
                    · {t("connections.library.install.secret")}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {permissions.readTools.length > 0 && (
        <section>
          <h3>{t("connections.library.install.reads")}</h3>
          {list(permissions.readTools)}
        </section>
      )}
      {permissions.writeTools.length > 0 && (
        <section>
          <h3>{t("connections.library.install.writes")}</h3>
          {list(permissions.writeTools)}
        </section>
      )}
      {permissions.localCode && (
        <p className={library.muted}>{t("connections.library.install.localCode")}</p>
      )}
      <p className={library.muted}>
        {t("connections.library.install.verified")}{" "}
        {t("connections.library.install.size", { size: size(entry.bytes) })}
      </p>
    </div>
  );
}
