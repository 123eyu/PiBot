import { budgetAmount } from "@pibot/client-core";
import type { TopicReceiptEntry } from "@pibot/protocol";
import { useRpc, useT } from "@pibot/renderer-kit";
import { Button, Icon, OneLineText } from "@pibot/ui";
import { useEffect, useState } from "react";
import styles from "./execution.module.css";

const readBuckets = ["files", "web", "searches", "connectors", "phone"] as const;
const detailsLimit = 8;

function summarize(entries: readonly TopicReceiptEntry[]) {
  const inputs = {
    files: 0,
    web: 0,
    searches: 0,
    connectors: 0,
    phone: 0,
    messages: 0,
    browser: 0,
  };
  const readExamples = new Map<(typeof readBuckets)[number], Set<string>>();
  const files = new Set<string>();
  const ledgers = new Map<string, NonNullable<TopicReceiptEntry["cost"]>>();
  const outputs = { files: 0, attachments: 0, images: 0 };
  const approvals = { asked: 0, allowed: 0, denied: 0, unanswered: 0 };
  let missingCost = false;
  for (const entry of entries) {
    for (const key of readBuckets) {
      const bucket = entry.inputs[key];
      inputs[key] += bucket.total;
      const examples = readExamples.get(key) ?? new Set<string>();
      if (examples.size < detailsLimit)
        for (const item of bucket.items) {
          examples.add(item.key);
          if (examples.size >= detailsLimit) break;
        }
      readExamples.set(key, examples);
    }
    inputs.messages += entry.inputs.messages;
    inputs.browser += entry.inputs.browser;
    outputs.files += entry.outputs.filesTotal;
    outputs.attachments += entry.outputs.attachments;
    outputs.images += entry.outputs.images;
    if (files.size < detailsLimit)
      for (const file of entry.outputs.files) {
        files.add(file.path);
        if (files.size >= detailsLimit) break;
      }
    for (const key of ["asked", "allowed", "denied", "unanswered"] as const)
      approvals[key] += entry.approvals[key];
    if (entry.cost) {
      const prior = ledgers.get(entry.budgetRootId);
      if (!prior || entry.cost.requests > prior.requests || entry.cost.activeMs > prior.activeMs)
        ledgers.set(entry.budgetRootId, entry.cost);
    } else missingCost = true;
  }
  const cost = {
    usd: 0,
    priced: false,
    unknown: 0,
    requests: 0,
    shared: false,
    missing: missingCost,
  };
  for (const ledger of ledgers.values()) {
    cost.usd += ledger.costUsd ?? 0;
    cost.priced ||= ledger.costUsd !== null;
    cost.unknown += ledger.unknownCostRequests;
    cost.requests += ledger.requests;
    cost.shared ||= ledger.shared;
  }
  return { inputs, readExamples, files, outputs, approvals, cost };
}

export function TopicReceipt({ conversationId }: { conversationId: string }) {
  const t = useT(),
    { peer } = useRpc();
  const [open, setOpen] = useState(false);
  const [revision, refresh] = useState(0);
  const [entries, setEntries] = useState<TopicReceiptEntry[]>();
  const [error, setError] = useState(false);
  // Closing or leaving a topic stops paging. Reopening reads a fresh snapshot.
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision explicitly requests a new snapshot.
  useEffect(() => {
    if (!open || !peer) return;
    const controller = new AbortController(),
      signal = controller.signal;
    setEntries(undefined);
    setError(false);
    async function read() {
      if (!peer) return;
      const unique = new Map<string, TopicReceiptEntry>();
      let before: string | undefined;
      do {
        const page = await peer.call(
          "runs.topicReceipts",
          { conversationId, before },
          { signal, timeoutMs: 25_000 },
        );
        if (signal.aborted) return;
        for (const entry of page.entries) unique.set(entry.runId, entry);
        if (page.nextBefore && page.nextBefore === before)
          throw new Error("Receipt cursor did not advance");
        before = page.nextBefore;
      } while (before);
      setEntries([...unique.values()]);
    }
    void read().catch(() => {
      if (!signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [peer, open, conversationId, revision]);

  const total = open && entries ? summarize(entries) : undefined;
  const cost = total?.cost;
  const amount = cost?.priced ? `$${budgetAmount(cost.usd)}` : undefined;
  return (
    <details
      className={styles.paneFold}
      data-topic-receipt
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <Icon name="audit" size={16} className={styles.foldIcon} /> {t("execution.topicReceipt")}
      </summary>
      {open && (!peer || error) && (
        <p role="alert">
          {t("execution.loadError")}{" "}
          <Button variant="ghost" onClick={() => refresh((value) => value + 1)}>
            {t("common.retry")}
          </Button>
        </p>
      )}
      {open && peer && !error && !entries && <p role="status">{t("common.loading")}</p>}
      {open && entries?.length === 0 && <p>{t("execution.topicReceiptEmpty")}</p>}
      {total && !!entries?.length && cost && (
        <div className={styles.receiptSections} data-topic-receipt-content>
          <section>
            <h3>{t("receipt.section.inputs")}</h3>
            <dl>
              {([...readBuckets, "messages", "browser"] as const).map((key) =>
                total.inputs[key] ? (
                  <div key={key}>
                    <dt>{t(`receipt.inputs.${key}`)}</dt>
                    <dd>{total.inputs[key]}</dd>
                  </div>
                ) : null,
              )}
            </dl>
            {Object.values(total.inputs).every((count) => !count) && (
              <p>{t("receipt.inputs.none")}</p>
            )}
            {[...total.readExamples].map(([key, examples]) =>
              examples.size ? (
                <OneLineText key={key}>{[...examples].join(" · ")}</OneLineText>
              ) : null,
            )}
          </section>
          <section>
            <h3>{t("receipt.section.outputs")}</h3>
            <dl>
              {(["files", "attachments", "images"] as const).map((key) => (
                <div key={key}>
                  <dt>{t(`receipt.outputs.${key}`)}</dt>
                  <dd>{total.outputs[key]}</dd>
                </div>
              ))}
            </dl>
            {[...total.files].map((path) => (
              <OneLineText key={path}>{path}</OneLineText>
            ))}
          </section>
          <section>
            <h3>{t("receipt.section.approvals")}</h3>
            <dl>
              <div>
                <dt>{t("execution.topicReceiptAsked")}</dt>
                <dd>{total.approvals.asked}</dd>
              </div>
              {(["allowed", "denied", "unanswered"] as const).map((key) => (
                <div key={key}>
                  <dt>{t(`receipt.approvals.${key}`)}</dt>
                  <dd>{total.approvals[key]}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section>
            <h3>{t("receipt.section.cost")}</h3>
            <dl>
              <div>
                <dt>{t("receipt.cost.requests")}</dt>
                <dd>{cost.requests}</dd>
              </div>
              <div>
                <dt>{t("receipt.cost.cost")}</dt>
                <dd>
                  {cost.unknown
                    ? amount
                      ? t("receipt.cost.partial", { cost: amount, count: cost.unknown })
                      : t("receipt.cost.unknown", { count: cost.unknown })
                    : (amount ?? t("receipt.cost.none"))}
                </dd>
              </div>
            </dl>
            {cost.missing && <p>{t("execution.topicReceiptMissingCost")}</p>}
            {cost.shared && <p>{t("receipt.cost.shared")}</p>}
          </section>
        </div>
      )}
    </details>
  );
}
