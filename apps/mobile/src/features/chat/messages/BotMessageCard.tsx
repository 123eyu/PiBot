import { type BotMessageRecord, type Message, Methods } from "@pibot/protocol";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useRuntime, useSharedText } from "../../../runtime/context.tsx";
import { useCachedValue } from "../../../runtime/use-cached-value.ts";
import { useColors } from "../../../theme/use-theme.ts";
import { Button, ListCard } from "../../../ui/controls.tsx";
import { Icon, type IconName } from "../../../ui/icons.tsx";

const ListSchema = Methods["teams.botMessages"].result;
const ICONS: Record<BotMessageRecord["status"], IconName> = {
  working: "clock",
  done: "check",
  failed: "warning",
  stopped: "close",
};

/** Whether this reply messaged another Bot (only then is there a record to read). */
export function messagedBot(message: Message, liveTool?: string) {
  return (
    message.role === "assistant" &&
    (liveTool === "message_bot" || !!message.tools?.some(({ tool }) => tool === "message_bot"))
  );
}

/** Messages this reply sent to other Bots, folded as on the desktop; tap to see the reply. */
export function BotMessageCards({ messageId }: { messageId: string }) {
  const runtime = useRuntime();
  const list = useCachedValue(
    `botMessages:${messageId}`,
    ListSchema,
    (signal) => runtime.call("teams.botMessages", { messageId }, signal),
    ["teams.botMessage.changed"],
  );
  if (!list.value?.length) return null;
  return (
    <View style={{ gap: 10 }}>
      {list.value.map((item) => (
        <BotMessageCard key={item.id} item={item} />
      ))}
    </View>
  );
}

function BotMessageCard({ item }: { item: BotMessageRecord }) {
  const colors = useColors(),
    t = useSharedText(),
    router = useRouter();
  const [open, setOpen] = useState(false);
  const cost =
    item.costUsd !== null
      ? t("botMessage.cost", { amount: item.costUsd.toFixed(4) })
      : item.unknownCostRequests > 0
        ? t("botMessage.costUnknown")
        : undefined;
  const rows: [string, string][] = [
    [t("botMessage.row.topic"), item.title],
    ...(item.summary ? [[t("botMessage.row.reply"), item.summary] as [string, string]] : []),
    ...(cost ? [[t("botMessage.row.cost"), cost] as [string, string]] : []),
  ];
  const action = item.open_topic;
  const tone =
    item.status === "failed" ? colors.danger : item.status === "done" ? colors.ok : colors.text2;
  return (
    <ListCard flush>
      <View
        accessibilityLabel={t("botMessage.label")}
        style={{ paddingTop: 12, paddingHorizontal: 14, paddingBottom: 12, gap: 8 }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((value) => !value)}
          style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
        >
          <Icon name={ICONS[item.status]} color={tone} size={16} />
          <Text style={{ flex: 1, fontSize: 15, fontWeight: "600", color: colors.text }}>
            {t(`botMessage.title.${item.status}`, { target: item.toName })}
          </Text>
          <Icon name={open ? "chevron" : "chevronRight"} color={colors.text2} size={14} />
        </Pressable>
        {open &&
          rows.map(([label, value]) => (
            <View key={label} style={{ flexDirection: "row", alignItems: "baseline", gap: 12 }}>
              <Text style={{ width: 52, fontSize: 13, lineHeight: 19, color: colors.text2 }}>
                {label}
              </Text>
              <Text style={{ flex: 1, fontSize: 14, lineHeight: 20, color: colors.text }}>
                {value}
              </Text>
            </View>
          ))}
        {open && action && (
          <View style={{ flexDirection: "row" }}>
            <Button
              wrapTitle
              style={{ flexShrink: 1, paddingVertical: 6 }}
              title={t("botMessage.open", { target: action.name })}
              onPress={() =>
                router.push({
                  pathname: "/conversation/[kind]/[id]",
                  params: { kind: action.kind, id: action.id, topic: action.conversationId },
                })
              }
            />
          </View>
        )}
      </View>
    </ListCard>
  );
}
