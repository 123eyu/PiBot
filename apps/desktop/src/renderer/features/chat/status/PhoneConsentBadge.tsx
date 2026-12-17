// "Phone · not asking in this chat" beside the message box, with one click to take it back.
import type { ChatPeer } from "@pibot/client-core";
import { useAction, useSettings } from "@pibot/renderer-kit";
import { Icon } from "@pibot/ui";
import { useConversationPhones } from "./use-conversation-phones.ts";
import { YoloBadgePlacement } from "./YoloBadgeHost.tsx";
import styles from "./yolo.module.css";

export function PhoneConsentBadge({
  peer,
  conversationId,
}: {
  peer: ChatPeer | null | undefined;
  conversationId?: string;
}) {
  const { t } = useSettings();
  const { phones, revoke } = useConversationPhones(peer, conversationId);
  const action = useAction();
  if (!phones.length) return null;
  const hint = t("approval.phoneConversationBadgeHint", {
    phones: [...new Set(phones.map((phone) => phone.phoneName))].join(t("tool.group.separator")),
  });
  return (
    <YoloBadgePlacement>
      <span className={styles.badge} role="status" title={hint} data-phone-consent>
        <span className={styles.badgeLabel}>{t("approval.phoneConversationBadge")}</span>
        <button
          type="button"
          className={styles.badgeOff}
          aria-label={t("approval.phoneConversationRevoke")}
          title={`${hint} ${t("approval.phoneConversationRevoke")}`}
          disabled={action.busy}
          onClick={() => void action.run(revoke, () => "approval.phoneConversationRevokeFailed")}
        >
          <Icon name="close" size={12} className={styles.badgeClose} />
          <Icon name="phone" size={15} className={styles.badgeCompactIcon} />
        </button>
      </span>
      {action.error && (
        <span role="alert" className={styles.error}>
          {t(action.error)}
        </span>
      )}
    </YoloBadgePlacement>
  );
}
