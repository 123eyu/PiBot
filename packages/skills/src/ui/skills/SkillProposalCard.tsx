import { useAction, useNavigation, useRpc, useT } from "@pibot/renderer-kit";
import type { SkillDocument, SkillFileChange, SkillProposal } from "@pibot/skills-contract/full";
import { ActionCard, Button, Icon, IconTile } from "@pibot/ui";
import { useState } from "react";
import { skillError } from "./presentation.ts";
import { SkillEditor } from "./SkillEditor.tsx";
import styles from "./skills.module.css";

/** `skill_propose` confirmation card: nothing is saved until the user accepts. */
export function SkillProposalCard({
  proposal,
  botName,
  changed,
}: {
  proposal: SkillProposal;
  botName: string;
  changed(next: SkillProposal): void;
}) {
  const t = useT();
  const { peer } = useRpc();
  const { openBotPanel } = useNavigation();
  const task = useAction();
  const [editing, setEditing] = useState(false);
  const [edited, setEdited] = useState<SkillDocument>();
  const document = edited ?? proposal.payload;
  const resolve = async (accept: boolean, edits?: SkillDocument, files?: SkillFileChange[]) => {
    if (!peer) return;
    const result = await task.run(
      () =>
        peer.call("skills.propose.resolve", {
          proposalId: proposal.id,
          accept,
          ...(edits ? { edits } : {}),
          ...(files ? { files } : {}),
        }),
      skillError,
    );
    if (result && result.proposal.id === proposal.id) {
      setEditing(false);
      changed(result.proposal);
    }
  };
  const open = proposal.status === "open";
  const title = t("skills.proposal.title", { bot: botName });
  const description = `「${document.name}」· ${document.description}`;
  if (open) {
    return (
      <div tabIndex={-1} data-chat-awaiting="true">
        <ActionCard
          variant="chat"
          tone="proposal"
          title={title}
          description={description}
          icon={<IconTile icon="puzzle" tone="violet" size="sm" />}
          dismiss={
            !editing
              ? {
                  label: t("skills.proposal.decline"),
                  disabled: task.busy || !peer,
                  onClick: () => void resolve(false),
                }
              : undefined
          }
          alternate={
            !editing
              ? {
                  label: t("skills.edit"),
                  disabled: task.busy || !peer,
                  onClick: () => setEditing(true),
                }
              : undefined
          }
          primary={
            !editing
              ? {
                  label: t("skills.proposal.accept"),
                  loading: task.busy,
                  disabled: !peer,
                  onClick: () => void resolve(true, edited),
                }
              : undefined
          }
        >
          {editing ? (
            <SkillEditor
              initial={document}
              scope={{ botId: proposal.botId }}
              botName={botName}
              busy={task.busy}
              submitLabel={t("skills.proposal.accept")}
              onCancel={() => setEditing(false)}
              onSubmit={(next, files) => {
                setEdited(next);
                void resolve(true, next, files);
              }}
            />
          ) : (
            <div className={styles.cardBody}>
              {document.params.length > 0 && (
                <p className={styles.kv}>
                  <span>{t("skills.detail.params")}</span>
                  <span>
                    {document.params
                      .map((p) =>
                        p.default
                          ? `${p.name} (${t("skills.detail.default", { value: p.default })})`
                          : p.name,
                      )
                      .join(" · ")}
                  </span>
                </p>
              )}
              <details>
                <summary>{t("skills.proposal.steps")}</summary>
                <pre className={styles.body}>{document.body}</pre>
              </details>
            </div>
          )}
          {task.error && (
            <p role="alert" className={styles.error}>
              {t(task.error)}
            </p>
          )}
        </ActionCard>
      </div>
    );
  }
  return (
    <section className={styles.card} aria-label={title}>
      <div className={styles.cardHead}>
        <Icon name="puzzle" size={16} />
        <span>{title}</span>
      </div>
      <p className={styles.cardSub}>{description}</p>
      <div className={styles.cardResult} data-accepted={proposal.status === "accepted"}>
        {proposal.status === "accepted" && <Icon name="check" size={16} />}
        <span className={styles.grow}>
          {proposal.status === "accepted"
            ? t("skills.proposal.accepted", { name: document.name })
            : t(
                proposal.status === "declined"
                  ? "skills.proposal.declined"
                  : "skills.proposal.expired",
              )}
        </span>
        {proposal.status === "accepted" && (
          <Button
            variant="secondary"
            className={styles.mini}
            onClick={() => openBotPanel(proposal.botId, "skills")}
          >
            {t("skills.proposal.view")}
          </Button>
        )}
      </div>
      {task.error && (
        <p role="alert" className={`${styles.error} ${styles.cardSub}`}>
          {t(task.error)}
        </p>
      )}
    </section>
  );
}
