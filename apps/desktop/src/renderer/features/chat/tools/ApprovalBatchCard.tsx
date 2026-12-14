import { approvalText } from "@pibot/client-core";
import { pickLocalized } from "@pibot/i18n";
import { type Approval, isPiManagerCategory } from "@pibot/protocol";
import { approvalStyles as styles, useRpc, useSettings } from "@pibot/renderer-kit";
import { ActionCard, Button, Icon } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import { ApprovalCard, type ApprovalDecision } from "./ApprovalCard.tsx";
import lively from "./lively.module.css";

/** Only normal-risk non-special pending approvals sharing a batchGroupId may batch together. */
export function isBatchableApproval(approval: Approval): boolean {
  return (
    approval.status === "pending" &&
    approval.risk === "normal" &&
    Boolean(approval.batchGroupId) &&
    !approval.computer &&
    !approval.login &&
    !approval.draft &&
    !approval.preflightItems?.length &&
    !approval.connectorConsent &&
    !approval.connectorNetworkSite &&
    !isPiManagerCategory(approval.category)
  );
}

export function ApprovalBatchCard({
  approvals,
  conversationId,
  context,
  refresh,
  decide,
}: {
  approvals: readonly Approval[];
  conversationId?: string;
  context?: { botName: string; groupName: string };
  refresh(): Promise<void>;
  decide: ApprovalDecision;
}) {
  const { peer } = useRpc();
  const { t, language } = useSettings();
  const [reviewEach, setReviewEach] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const active = useRef(true);
  const locked = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const resolveAll = async (decision: "allow" | "deny") => {
    if (!peer || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(false);
    let failed = false;
    for (const item of approvals) {
      const convId = item.conversationId ?? conversationId;
      try {
        await peer.call("approvals.resolve", {
          id: item.id,
          decision,
          remember: false,
          ...(convId ? { conversationId: convId } : {}),
        });
      } catch {
        failed = true;
      }
    }
    try {
      await refresh();
    } catch {
      failed = true;
    } finally {
      locked.current = false;
      if (active.current) {
        setBusy(false);
        if (failed) {
          setError(true);
          setReviewEach(true);
        }
      }
    }
  };
  if (reviewEach) {
    return (
      <div className={lively.batchExpanded} data-chat-awaiting>
        <div className={lively.batchExpandedHeader}>
          <span>{t("approval.batch.title", { count: approvals.length })}</span>
          <Button variant="ghost" disabled={busy} onClick={() => setReviewEach(false)}>
            {t("approval.batch.backToSummary")}
          </Button>
        </div>
        {error && (
          <p role="alert" className={styles.risk}>
            {t("approval.batch.error")}
          </p>
        )}
        {approvals.map((approval) => (
          <ApprovalCard
            key={approval.id}
            conversationId={conversationId}
            approval={approval}
            context={context}
            refresh={refresh}
            decide={decide}
          />
        ))}
      </div>
    );
  }
  const disabled = !peer || busy;
  return (
    <section aria-label={t("approval.label")} data-chat-awaiting>
      <ActionCard
        className={lively.approvalCard}
        title={t("approval.batch.title", { count: approvals.length })}
        tone="confirmation"
        variant="chat"
        icon={<Icon name="shield" />}
        dismiss={{
          label: t("approval.batch.denyAll"),
          disabled,
          onClick: () => void resolveAll("deny"),
        }}
        alternate={{
          label: t("approval.batch.reviewOneByOne"),
          disabled,
          onClick: () => setReviewEach(true),
        }}
        primary={{
          label: t("approval.batch.allowAll"),
          loading: busy,
          disabled,
          onClick: () => void resolveAll("allow"),
        }}
      >
        {context && (
          <p className={styles.context}>
            {t("group.approvalContext", { name: context.botName, group: context.groupName })}
          </p>
        )}
        <ul className={lively.batchList}>
          {approvals.map((item) => {
            const text = approvalText(item, language);
            const target = item.plainSummary?.targetLabel
              ? pickLocalized(item.plainSummary.targetLabel, language)
              : (item.domain ?? item.command ?? item.url);
            return (
              <li key={item.id} className={lively.batchItem}>
                <strong>{text.title}</strong>
                {target && <small>{target}</small>}
              </li>
            );
          })}
        </ul>
        {error && (
          <p role="alert" className={styles.risk}>
            {t("approval.batch.error")}
          </p>
        )}
      </ActionCard>
    </section>
  );
}
