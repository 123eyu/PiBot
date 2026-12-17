// "Not asking in this chat" beside the message box, for the phone and for commands outside the
// sandbox, with one click to take it back.
import type { ChatPeer } from "@pibot/client-core";
import { useAction, useSettings } from "@pibot/renderer-kit";
import { Icon } from "@pibot/ui";
import { useConversationConsent } from "./use-conversation-consent.ts";
import { YoloBadgePlacement } from "./YoloBadgeHost.tsx";
import styles from "./yolo.module.css";

interface Props {
  peer: ChatPeer | null | undefined;
  conversationId?: string;
  /** Auto-approve already covers ordinary phone steps; commands outside the sandbox it does not. */
  autoApprove: boolean;
}

export function ConversationConsentBadges({ peer, conversationId, autoApprove }: Props) {
  const { t } = useSettings();
  const phones = useConversationConsent("phones", peer, conversationId);
  const commands = useConversationConsent("commands", peer, conversationId);
  const list = (names: string[]) => [...new Set(names)].join(t("tool.group.separator"));
  const phoneNames = list(phones.consent?.phones.map((phone) => phone.phoneName) ?? []);
  const programs = list(commands.consent?.commands.flatMap((item) => item.programs) ?? []);
  return (
    <>
      {!autoApprove && !!phones.consent?.phones.length && (
        <Badge
          icon="phone"
          label={t("approval.phoneConversationBadge")}
          hint={t("approval.phoneConversationBadgeHint", { phones: phoneNames })}
          revoke={phones.revoke}
        />
      )}
      {!!commands.consent?.commands.length && (
        <Badge
          icon="terminal"
          label={t("approval.commandConversationBadge")}
          hint={t("approval.commandConversationBadgeHint", { programs })}
          revoke={commands.revoke}
        />
      )}
    </>
  );
}

function Badge({
  icon,
  label,
  hint,
  revoke,
}: {
  icon: "phone" | "terminal";
  label: string;
  hint: string;
  revoke: (signal: AbortSignal) => Promise<void>;
}) {
  const { t } = useSettings();
  const action = useAction();
  return (
    <YoloBadgePlacement>
      <span className={styles.badge} role="status" title={hint} data-conversation-consent={icon}>
        <span className={styles.badgeLabel}>{label}</span>
        <button
          type="button"
          className={styles.badgeOff}
          aria-label={t("approval.phoneConversationRevoke")}
          title={`${hint} ${t("approval.phoneConversationRevoke")}`}
          disabled={action.busy}
          onClick={() => void action.run(revoke, () => "approval.phoneConversationRevokeFailed")}
        >
          <Icon name="close" size={12} className={styles.badgeClose} />
          <Icon name={icon} size={15} className={styles.badgeCompactIcon} />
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
