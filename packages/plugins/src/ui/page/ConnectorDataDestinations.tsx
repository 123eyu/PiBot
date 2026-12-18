import { toIntlLocale } from "@pibot/i18n";
import type { Peer } from "@pibot/renderer-kit";
import {
  SettingsLine,
  SettingsRow,
  SettingsSection,
  useRpcEvent,
  useSettings,
} from "@pibot/renderer-kit";
import { useCallback, useEffect } from "react";
import { useConnectorRead } from "../shell/remote.ts";
import { ConnectorFeedback } from "./ConnectorFeedback.tsx";

/** Where this connection's data goes, by destination and category; never content. */
export function ConnectorDataDestinations({
  id,
  snapshot,
  localOnly = false,
}: {
  id: string;
  snapshot: number;
  /** Local built-in apps with no external network show a plain reassurance when empty. */
  localOnly?: boolean;
}) {
  const { t, language } = useSettings();
  const load = useCallback(
    (peer: Peer, signal: AbortSignal) =>
      peer.call("connectors.dataDestinations", { id }, { signal }),
    [id],
  );
  const read = useConnectorRead(load);
  const refresh = read.refresh;
  // biome-ignore lint/correctness/useExhaustiveDependencies: A connector change (mode, tools, reconnect) retires the projection.
  useEffect(() => refresh(), [snapshot, refresh]);
  useRpcEvent("chat.done", refresh);
  useRpcEvent("drafts.changed", refresh);
  const separator = language === "zh" ? "、" : ", ";
  const items = read.value?.items ?? [];
  return (
    <SettingsSection title={t("connections.drawer.destinations")}>
      <ConnectorFeedback loading={read.loading} error={read.error} retry={refresh} />
      {items.map((item) => (
        <SettingsRow
          key={item.destination.kind === "domain" ? item.destination.domain : "this_computer"}
          icon={item.destination.kind === "domain" ? "globe" : "lock"}
          tone={item.destination.kind === "domain" ? "blue" : "green"}
          label={
            item.destination.kind === "domain"
              ? item.destination.domain
              : t("connectors.destination.this_computer")
          }
          note={[
            item.categories
              .map((category) => t(`connectors.dataCategory.${category}`))
              .join(separator),
            item.lastAt
              ? t("connectors.lastUsed", {
                  time: new Date(item.lastAt).toLocaleString(toIntlLocale(language)),
                })
              : t("connectors.neverUsed"),
          ]
            .filter(Boolean)
            .join(" · ")}
        />
      ))}
      {read.value &&
        !items.length &&
        (localOnly ? (
          <SettingsRow
            icon="lock"
            tone="green"
            label={t("connections.drawer.localOnlyTitle")}
            note={t("connections.drawer.localOnlyNote")}
          />
        ) : (
          <SettingsLine>{t("connectors.noDestinations")}</SettingsLine>
        ))}
    </SettingsSection>
  );
}
