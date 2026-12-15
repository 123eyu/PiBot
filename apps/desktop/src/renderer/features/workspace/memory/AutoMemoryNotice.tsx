import type { MemoryProposal } from "@pibot/protocol";
import { useT } from "@pibot/renderer-kit";
import { Button, IconTile } from "@pibot/ui";
import { useEffect, useState } from "react";
import styles from "../workspace.module.css";
import { MemoryScopeLabel } from "./MemoryScopeLabel.tsx";
import { AUTO_NOTICE_MS, type MemoryNoticesController } from "./memory-notices.ts";
import { useOpenMemory } from "./use-open-memory.ts";

export function AutoMemoryNotice({
  proposal,
  controller,
  busy,
  receipt,
}: {
  proposal: MemoryProposal;
  controller: MemoryNoticesController;
  busy: boolean;
  receipt: boolean;
}) {
  const t = useT();
  const openMemory = useOpenMemory();
  // Pre-scope notices belonged to their Bot; an explicit group must retain its own identity.
  const scope = proposal.scope ?? "bot";
  const ownerId =
    proposal.ownerId ?? (scope === "user" ? "user" : scope === "bot" ? proposal.botId : undefined);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    if (receipt || collapsed) return;
    if (hovered || focused || busy) return;
    const timer = setTimeout(() => setCollapsed(true), AUTO_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [hovered, focused, busy, collapsed, receipt]);
  return (
    <fieldset
      aria-label={t("workspace.memory")}
      className={`${styles.item} ${styles.autoNotice}`}
      data-collapsed={(!receipt && collapsed) || undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <div className={styles.noticeHead}>
        <IconTile icon="star" tone="violet" size="sm" className={styles.noticeMark} />
        <strong>
          {t(
            receipt ? "workspace.memoryApplied.add" : `workspace.memoryApplied.${proposal.action}`,
          )}{" "}
          · {t(`workspace.category.${proposal.category ?? "other"}`)}
        </strong>
        {(!collapsed || receipt) && <MemoryScopeLabel scope={proposal.scope} />}
      </div>
      <div className={styles.noticeBody}>
        <p title={proposal.text}>{proposal.text}</p>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => void controller.undo(proposal.id)}
        >
          {t("workspace.undo")}
        </Button>
        <Button
          variant="ghost"
          className={styles.noticeLink}
          disabled={!ownerId}
          onClick={() => ownerId && openMemory({ scope, ownerId })}
        >
          {t("workspace.viewMemory")}
        </Button>
      </div>
    </fieldset>
  );
}
