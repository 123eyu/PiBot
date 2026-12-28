import { useRouter } from "expo-router";
import { Text, View } from "react-native";
import type { MobileKey } from "../../i18n/messages.ts";
import { useResidentHost, useText } from "../../runtime/context.tsx";
import { needsDeliveryCheck } from "../../runtime/errors.ts";
import { type } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import type { PendingMessage } from "../../transport/link-port.ts";
import { Button } from "../../ui/controls.tsx";
import { Icon } from "../../ui/icons.tsx";
import { UserBubble } from "../chat/messages/MessageItem.tsx";
import { LocalFileChip } from "./AttachmentTray.tsx";

/**
 * A message still in the phone outbox, or just accepted and waiting for the reloaded history.
 * Shows its text, its local files, and where it stands — sending, queued offline, uploading with
 * a percentage, or failed with a plain-language reason plus one-tap retry and remove.
 */
export function PendingSend({
  pending,
  color,
  online,
  reconnecting,
  progress,
  failed,
  failedReason,
  onRetry,
  onDiscard,
}: {
  pending: PendingMessage & { userMessageId?: string };
  color: string;
  online: boolean;
  /** The link is coming back (path switch, short drop): the send waits and goes in order. */
  reconnecting?: boolean;
  /** 0–1 while its files upload. */
  progress?: number;
  failed: boolean;
  failedReason?: MobileKey;
  onRetry: () => void;
  onDiscard: (mode: "remove" | "cancel") => void;
}) {
  const colors = useColors(),
    t = useText(),
    router = useRouter(),
    resident = useResidentHost();
  // A resident host is set up from this phone; without this the failed bubble was a dead end
  // (retry kept failing the same way). A desktop chooses its models on the computer.
  const setUpModel = failedReason === "pendingFailNoModel" && resident.isResident;
  const check = needsDeliveryCheck(failedReason);
  const files = pending.files ?? [];
  const accepted = !!pending.userMessageId;
  const line = (icon: "clock" | "check", text: string) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Icon name={icon} color={colors.text2} size={12} />
      <Text style={[type.small, { color: colors.text2 }]}>{text}</Text>
    </View>
  );
  const status = (() => {
    if (accepted) return line("check", t("pendingDelivered"));
    if (failed)
      return (
        <View style={{ alignItems: "flex-end", gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 }}>
            <Icon name="warning" color={colors.danger} size={13} />
            <Text style={[type.small, { color: colors.danger, flexShrink: 1 }]}>
              {check
                ? t(failedReason === "pendingFailTimeout" ? "pendingUncertain" : failedReason)
                : failedReason
                  ? t("pendingFailedReason", {
                      reason: t(
                        failedReason === "pendingFailNoModel" && !resident.isResident
                          ? "pendingFailNoModelDesktop"
                          : failedReason,
                      ),
                    })
                  : t("pendingFailed")}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {setUpModel ? (
              <Button
                icon="key"
                variant="prim"
                title={t("pendingSetUpModel")}
                onPress={() => router.push("/host-setup")}
              />
            ) : (
              <Button
                icon="refresh"
                title={t(check ? "pendingCheck" : "pendingRetry")}
                onPress={onRetry}
              />
            )}
            {!check && (
              <Button
                title={t("pendingDiscard")}
                variant="ghost"
                onPress={() => onDiscard("remove")}
              />
            )}
          </View>
        </View>
      );
    if (pending.delivery === "queued" && pending.addition === null)
      return (
        <View style={{ alignItems: "flex-end", gap: 4 }}>
          {line(
            "clock",
            t(reconnecting ? "pendingReconnecting" : online ? "pendingWaiting" : "queuedNote"),
          )}
          <Button title={t("pendingCancel")} variant="ghost" onPress={() => onDiscard("cancel")} />
        </View>
      );
    if (!online || reconnecting) return line("clock", t("pendingUnconfirmed"));
    if (progress !== undefined && progress < 1)
      return (
        <Text style={[type.small, { color: colors.text2, fontVariant: ["tabular-nums"] }]}>
          {t("pendingUploading", { percent: Math.floor(progress * 100) })}
        </Text>
      );
    return line("clock", t("pendingSending"));
  })();
  return (
    <View style={{ alignSelf: "flex-end", maxWidth: "80%", alignItems: "flex-end", gap: 6 }}>
      {!!pending.text && <UserBubble text={pending.text} color={color} />}
      {files.length > 0 && (
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            justifyContent: "flex-end",
            gap: 6,
            opacity: accepted ? 1 : 0.75,
          }}
        >
          {files.map((file) => (
            <LocalFileChip key={file.blob} file={file} compact />
          ))}
        </View>
      )}
      {status}
    </View>
  );
}
