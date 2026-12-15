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
  /**
   * Collapses the card into a single-line resolved state with the two-beat spec motion
   * (160 ms fade out + 320 ms height collapse).
   */
  collapsed?: boolean;
  /**
   * Optional single-line resolved summary rendered in place of the expanded card when `collapsed`
   * is true. When omitted, the card collapses down to its header row.
   */
  collapsedContent?: ReactNode;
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
  collapsed = false,
  collapsedContent,
  className,
}: ActionCardProps) {
  const headingId = useId();
  const hasFooter = Boolean(supplementary || dismiss || alternate || primary);
  const hasDetails = children != null || hasFooter;
  const hasSummary = collapsedContent != null;

  const header = (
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
      {description && (
        <div
          className={styles.descriptionTrack}
          data-collapsed={collapsed && !hasSummary ? "true" : undefined}
          aria-hidden={(collapsed && !hasSummary) || undefined}
        >
          <div className={styles.collapseInner}>
            <p className={styles.description}>{description}</p>
          </div>
        </div>
      )}
    </header>
  );

  const details = hasDetails ? (
    <>
      {children != null && <div className={styles.body}>{children}</div>}
      {hasFooter && (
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
    </>
  ) : null;

  return (
    <Card
      role="group"
      aria-labelledby={headingId}
      className={[styles.card, className].filter(Boolean).join(" ")}
      data-variant={variant}
      data-tone={tone}
      data-collapsed={collapsed ? "true" : undefined}
      style={
        botColor ? ({ "--action-card-bot": `var(--ink-${botColor})` } as CSSProperties) : undefined
      }
    >
      {hasSummary ? (
        <>
          <div
            className={styles.collapseTrack}
            data-collapsed={collapsed ? "true" : undefined}
            aria-hidden={collapsed || undefined}
            inert={collapsed || undefined}
          >
            <div className={styles.collapseInner}>
              {header}
              {details}
            </div>
          </div>
          <div
            className={styles.summaryTrack}
            data-open={collapsed ? "true" : undefined}
            aria-hidden={!collapsed || undefined}
            inert={!collapsed || undefined}
          >
            <div className={styles.summaryInner}>
              <div className={styles.collapsedSummary}>{collapsedContent}</div>
            </div>
          </div>
        </>
      ) : (
        <>
          {header}
          {details && (
            <div
              className={styles.collapseTrack}
              data-collapsed={collapsed ? "true" : undefined}
              aria-hidden={collapsed || undefined}
              inert={collapsed || undefined}
            >
              <div className={styles.collapseInner}>{details}</div>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
