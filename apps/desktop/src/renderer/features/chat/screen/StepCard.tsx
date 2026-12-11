import { type IconName, IconTile, type Tone } from "@pibot/ui";
import type { ReactNode } from "react";
import starter from "./starter-cards.module.css";
import styles from "./welcome-cards.module.css";

/** The plain-words step a welcome card opens under the cards. */
export function StepCard({
  icon,
  tone,
  title,
  children,
}: {
  icon: IconName;
  tone: Exclude<Tone, "red" | "neutral">;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className={styles.step} aria-label={title}>
      <header>
        <IconTile icon={icon} tone={tone} className={starter.tile} />
        <strong>{title}</strong>
      </header>
      {children}
    </section>
  );
}
