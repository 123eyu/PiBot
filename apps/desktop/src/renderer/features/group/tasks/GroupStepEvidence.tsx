import type { GroupPlanProgress } from "@pibot/protocol";
import { useT } from "@pibot/renderer-kit";
import { useState } from "react";
import { DeliveryRecordDetails } from "../../execution/DeliveryEvidenceRecord.tsx";
import styles from "./group-plan.module.css";

type Attempts = NonNullable<GroupPlanProgress["collaboration"]>["acceptance"][number]["attempts"];

export function GroupStepEvidence({ attempts }: { attempts?: Attempts }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!attempts?.some((attempt) => attempt.criteria.some((item) => item.status !== "pass")))
    return null;
  return (
    <div className={styles.stepEvidence}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {t(open ? "group.collaboration.hideEvidence" : "group.collaboration.showEvidence")}
      </button>
      {open && (
        <div className={styles.evidenceBox}>
          <strong>{t("group.collaboration.acceptance")}</strong>
          {attempts.map((attempt, index) => (
            <div key={attempt.runId}>
              {attempts.length > 1 && (
                <b>{t(index ? "group.collaboration.latest" : "group.collaboration.previous")}</b>
              )}
              <ul>
                {attempt.criteria.map((item) => (
                  <li key={item.id}>
                    <span className={styles.evidenceStatus} data-state={item.status}>
                      {t(`group.collaboration.${item.status}`)}
                    </span>{" "}
                    {/* A criterion the plan gave no text is a program check or the reviewer's
                        verdict; its id is planner shorthand ("verdict", "v1"), not words. */}
                    {item.label ??
                      t(
                        item.programCheck
                          ? "group.collaboration.programCheck"
                          : "group.collaboration.reviewVerdict",
                      )}
                    {item.programCheck?.relativeFile && <> · {item.programCheck.relativeFile}</>}
                    {item.evidenceIds.map((id) =>
                      attempt.scope ? (
                        <DeliveryRecordDetails
                          key={id}
                          {...attempt.scope}
                          id={id}
                          runId={attempt.runId}
                          inline
                        />
                      ) : (
                        <p key={id}>{t("agentReview.unavailable")}</p>
                      ),
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
