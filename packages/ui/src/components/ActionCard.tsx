import { type CSSProperties, type ReactNode, useId } from "react";
import type { AvatarColor } from "./Avatar.tsx";
import styles from "./action-card.module.css";
import { Button, type ButtonProps, Card } from "./components.tsx";
import { OneLineText } from "./OneLineText.tsx";

export interface ActionCardAction extends Omit<ButtonProps, "children" | "variant"> {
  label: string;
}

export interface ActionCardProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  /** A localized status, countdown or labeled header controls. */
  headerEnd?: ReactNode;
  children?: ReactNode;
  /** Supplementary controls such as a detail link or a default-off permission checkbox. */
  supplementary?: ReactNode;
  dismiss?: ActionCardAction;
  alternate?: ActionCardAction;
  primary?: ActionCardAction;
  tone?: "confirmation" | "danger" | "decision" | "proposal";
  botColor?: AvatarColor;
  variant?: "panel" | "chat" | "compact";
  className?: string;
}

function renderAction(action: ActionCardAction | undefined, variant: ButtonProps["variant"]) {
  if (!action) return null;
  const { label, ...props } = action;
  return (
    <Button variant={variant} title={label} {...props}>
      <OneLineText>{label}</OneLineText>
    </Button>
  );
}

export function ActionCard({
  title,
  description,
  icon,
  headerEnd,
  children,
  supplementary,
  dismiss,
  alternate,
  primary,
  tone,
  botColor,
  variant = "chat",
  className,
}: ActionCardProps) {
  const headingId = useId();
  return (
    <Card
      role="group"
      aria-labelledby={headingId}
      className={[styles.card, className].filter(Boolean).join(" ")}
      data-variant={variant}
      data-tone={tone}
      style={
        botColor ? ({ "--action-card-bot": `var(--ink-${botColor})` } as CSSProperties) : undefined
      }
    >
      <header className={styles.header}>
        {icon && <span className={styles.icon}>{icon}</span>}
        <h2 id={headingId} className={styles.heading}>
          <OneLineText>{title}</OneLineText>
        </h2>
        {headerEnd != null && (
          <div className={styles.headerEnd}>
            {typeof headerEnd === "string" ? <OneLineText>{headerEnd}</OneLineText> : headerEnd}
          </div>
        )}
        {description && <p className={styles.description}>{description}</p>}
      </header>
      {children != null && <div className={styles.body}>{children}</div>}
      {(supplementary || dismiss || alternate || primary) && (
        <footer className={styles.footer}>
          {supplementary && <div className={styles.supplementary}>{supplementary}</div>}
          {(dismiss || alternate || primary) && (
            <div className={styles.actions}>
              {renderAction(dismiss, "ghost")}
              {renderAction(alternate, "secondary")}
              {renderAction(primary, "primary")}
            </div>
          )}
        </footer>
      )}
    </Card>
  );
}
