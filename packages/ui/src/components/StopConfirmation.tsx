import { type ReactNode, useEffect, useRef, useState } from "react";
import { ActionCard } from "./ActionCard.tsx";
import { Icon } from "./Icon.tsx";
import styles from "./stop-confirmation.module.css";

export function StopConfirmation({
  trigger,
  title,
  consequence,
  keepLabel,
  stopLabel,
  onStop,
  expiresAfter,
}: {
  trigger(open: () => void): ReactNode;
  title: string;
  consequence: string;
  keepLabel: string;
  stopLabel: string;
  onStop(): void;
  expiresAfter?: number;
}) {
  const [confirming, setConfirming] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (confirming) card.current?.querySelector("button")?.focus();
    else if (returnFocus.current) {
      returnFocus.current = false;
      opener.current?.querySelector("button")?.focus();
    }
    if (!confirming || !expiresAfter) return;
    const timer = setTimeout(() => setConfirming(false), expiresAfter);
    return () => clearTimeout(timer);
  }, [confirming, expiresAfter]);

  if (!confirming)
    return (
      <div ref={opener} className={styles.trigger}>
        {trigger(() => {
          returnFocus.current = true;
          setConfirming(true);
        })}
      </div>
    );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape dismisses the controls within this confirmation.
    <div
      ref={card}
      className={styles.card}
      data-confirm-stop
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        setConfirming(false);
      }}
    >
      <ActionCard
        title={title}
        description={consequence}
        icon={<Icon name="warning" size={16} />}
        variant="compact"
        tone="danger"
        dismiss={{ label: keepLabel, onClick: () => setConfirming(false) }}
        primary={{
          label: stopLabel,
          onClick: () => {
            setConfirming(false);
            onStop();
          },
        }}
      />
    </div>
  );
}
