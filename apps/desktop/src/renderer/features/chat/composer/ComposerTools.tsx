import { useT } from "@pibot/renderer-kit";
import { Icon, IconButton } from "@pibot/ui";
import { type ReactNode, useId, useRef, useState } from "react";
import styles from "../chat.module.css";

/** The same pickers stay mounted when the chat column collapses their controls. */
export function ComposerTools({
  children,
  openRequest = 0,
}: {
  children: ReactNode;
  openRequest?: number;
}) {
  const t = useT();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [handledRequest, setHandledRequest] = useState(openRequest);
  const expanded = open || openRequest !== handledRequest;
  const toggle = (next: boolean) => {
    setHandledRequest(openRequest);
    setOpen(next);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape from the disclosure or any of its controls returns focus to its trigger.
    <div
      className={styles.composerTools}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !expanded ||
          !trigger.current?.getClientRects().length
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        toggle(false);
        trigger.current.focus();
      }}
    >
      <IconButton
        ref={trigger}
        type="button"
        className={styles.composerToolsToggle}
        label={t("chat.composerSettings")}
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => toggle(!expanded)}
      >
        <Icon name="more" />
      </IconButton>
      <div className={styles.composerToolsContent} id={id} data-open={expanded || undefined}>
        {children}
      </div>
    </div>
  );
}
