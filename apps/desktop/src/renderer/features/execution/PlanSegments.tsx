import type { ReactNode } from "react";
import styles from "./execution.module.css";

export type SegmentState = "pending" | "running" | "done" | "blocked" | "stopped";

export function PlanSegments({
  label,
  states,
}: {
  label: string;
  states: readonly SegmentState[];
}) {
  if (!states.length) return null;
  return (
    <div className={styles.planSegments} data-plan-segments role="img" aria-label={label}>
      {states.map((state, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the visual segment is defined by its step position.
        <i key={index} data-state={state} />
      ))}
    </div>
  );
}

export function TaskStatusCard({ children }: { children: ReactNode }) {
  return <section className={styles.statusCard}>{children}</section>;
}
