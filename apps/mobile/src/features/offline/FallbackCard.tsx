import { Text, View } from "react-native";
import type { MobileKey } from "../../i18n/messages.ts";
import { useOffline, useOfflineEngine } from "../../offline/OfflineProvider.tsx";
import { useText } from "../../runtime/context.tsx";
import { useColors } from "../../theme/use-theme.ts";
import { Button, FootNote, ListCard } from "../../ui/controls.tsx";

/**
 * The person's answer to a fallback step the portable policy asks about: reading a page from the
 * phone, or queueing a task for a host. Drawn like the runner's confirmation card.
 */
export function FallbackCard({ runKey }: { runKey: string }) {
  const offline = useOffline(),
    engine = useOfflineEngine(),
    t = useText(),
    colors = useColors();
  const pending = offline.fallbackApproval?.key === runKey ? offline.fallbackApproval : undefined;
  if (!pending) return null;
  const { card } = pending;
  const needs =
    card.kind === "queue" && card.needs.length
      ? card.needs.map((need) => t(`fallbackNeed_${need}` as MobileKey)).join("、")
      : undefined;
  return (
    <ListCard>
      <View style={{ padding: 14, gap: 8 }}>
        <Text style={{ color: colors.text, fontSize: 16, fontWeight: "600" }}>
          {t(card.kind === "web_fetch" ? "fallbackFetchTitle" : "fallbackQueueTitle")}
        </Text>
        {card.kind === "queue" && (
          <Text selectable style={{ color: colors.text, fontSize: 14, lineHeight: 20 }}>
            {card.task}
          </Text>
        )}
        {card.kind === "queue" && card.where && (
          <FootNote text={t("fallbackQueueWhere", { where: card.where })} />
        )}
        {needs && <FootNote text={t("fallbackQueueNeeds", { needs })} />}
        <FootNote
          text={
            card.kind === "web_fetch"
              ? t("fallbackFetchBody", { host: card.host })
              : t("fallbackQueueBody")
          }
        />
        <Button
          title={t(card.kind === "web_fetch" ? "fallbackFetchAllow" : "fallbackQueueAllow")}
          variant="prim"
          onPress={() => engine.respondFallbackApproval(pending.id, true)}
        />
        <Button
          title={t("fallbackDecline")}
          onPress={() => engine.respondFallbackApproval(pending.id, false)}
        />
      </View>
    </ListCard>
  );
}
