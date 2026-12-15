import { hostPlatform, useT } from "@pibot/renderer-kit";
import {
  CloseButton,
  formatShortcut,
  IconTile,
  type IconTileProps,
  OneLineText,
  PaneTakeover,
} from "@pibot/ui";
import { ChangesHeaderActions, ChangesIcon } from "@pibot/workspaces/ui";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { LayoutHint } from "../../app/layout-hints.tsx";
import styles from "./side-pane.module.css";
import type { SidePaneControl, SidePaneTab } from "./use-side-pane.ts";

export function SidePaneLayout({
  control,
  pane,
  children,
}: {
  control: SidePaneControl;
  pane: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <PaneTakeover
      pane={control.open ? pane : undefined}
      paneWidth={control.wide ? "wide" : 440}
      fullscreen={control.full}
      backLabel={t("sidePane.backToChat")}
      onBack={control.full ? control.toggleFull : control.close}
      className={styles.layout}
    >
      {children}
    </PaneTakeover>
  );
}

const emptyLook: Record<SidePaneTab, Pick<IconTileProps, "icon" | "tone">> = {
  tasks: { icon: "plan", tone: "amber" },
  changes: { icon: "file", tone: "green" },
  browser: { icon: "globe", tone: "blue" },
  preview: { icon: "eye", tone: "violet" },
};

export interface SidePaneSlot {
  id: SidePaneTab;
  title?: string;
  status?: string;
  /** An unavailable page keeps its stable destination and shows an empty state. */
  content: ReactNode | null;
}

/** A single content header; navigation stays in the chat title bar, including empty pages. */
export function SidePane({ pane, slots }: { pane: SidePaneControl; slots: SidePaneSlot[] }) {
  const t = useT();
  const root = useRef<HTMLElement>(null);
  const [headerActions, setHeaderActions] = useState<HTMLSpanElement | null>(null);
  const visible = pane.open;
  const current = slots.find((slot) => slot.id === pane.tab) ?? { id: pane.tab, content: null };
  const previous = useRef<SidePaneSlot | undefined>(undefined);
  const [outgoing, setOutgoing] = useState<SidePaneTab>();
  const leaving = previous.current?.id !== current.id ? previous.current?.id : outgoing;
  // Track the previous tab, while keeping Changes and an active Browser pane mounted behind other tabs.
  useLayoutEffect(() => {
    if (previous.current?.id !== current.id && previous.current?.content != null)
      setOutgoing(previous.current.id);
    previous.current = current;
  }, [current]);
  useEffect(() => {
    if (!outgoing) return;
    const timer = setTimeout(() => setOutgoing(undefined), 240);
    return () => clearTimeout(timer);
  }, [outgoing]);

  useEffect(() => {
    if (!visible) return;
    const node = root.current,
      opener = document.activeElement;
    node?.querySelector<HTMLElement>("button")?.focus();
    return () => {
      if (
        opener instanceof HTMLElement &&
        opener.isConnected &&
        (node?.contains(document.activeElement) || document.activeElement === document.body)
      )
        opener.focus();
    };
  }, [visible]);
  if (!visible) return null;
  const labels: Record<SidePaneTab, string> = {
    changes: t("sidePane.changes"),
    tasks: t("agentWork.tasks"),
    browser: t("sidePane.browser"),
    preview: t("preview.title"),
  };
  return (
    <aside
      ref={root}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !pane.full) {
          event.preventDefault();
          pane.close();
        }
      }}
      className={styles.pane}
      data-wide={pane.wide || undefined}
      data-full={(pane.full && current.id === "browser") || undefined}
      data-side-pane={current.id}
      aria-label={current.title ?? labels[current.id]}
    >
      {!(current.id === "browser" && current.content !== null) && (
        <header className={styles.head}>
          <IconTile icon={emptyLook[current.id].icon} tone={emptyLook[current.id].tone} size="sm" />
          <div className={styles.heading}>
            <h2 className={styles.title} title={current.title}>
              <OneLineText>{current.title ?? labels[current.id]}</OneLineText>
            </h2>
            {current.status && (
              <OneLineText className={styles.status}>{current.status}</OneLineText>
            )}
          </div>
          <span className={styles.grow} />
          {current.id === "changes" && <span ref={setHeaderActions} />}
          <button
            type="button"
            className={styles.wide}
            aria-pressed={pane.wide}
            aria-label={t(pane.wide ? "sidePane.narrow" : "sidePane.wide")}
            title={`${t(pane.wide ? "sidePane.narrow" : "sidePane.wide")} (${formatShortcut({ key: "E", mod: true, shift: true }, hostPlatform())})`}
            onClick={pane.toggleWide}
          >
            <ChangesIcon name={pane.wide ? "shrink" : "expand"} />
          </button>
          <CloseButton label={t("sidePane.close")} onClick={pane.close} />
        </header>
      )}
      <div className={styles.deck}>
        {slots
          .filter(
            ({ id, content }) =>
              content != null &&
              (id === current.id || id === "changes" || id === "browser" || id === leaving),
          )
          .map((slot) => (
            <div
              className={styles.content}
              hidden={slot.id !== current.id && slot.id !== leaving}
              inert={(slot.id === leaving && slot.id !== current.id) || undefined}
              data-leaving={(slot.id === leaving && slot.id !== current.id) || undefined}
              onAnimationEnd={(event) => {
                if (slot.id === leaving && event.currentTarget === event.target)
                  setOutgoing(undefined);
              }}
              key={slot.id}
            >
              {slot.id === "changes" ? (
                <ChangesHeaderActions.Provider value={headerActions}>
                  {slot.content}
                </ChangesHeaderActions.Provider>
              ) : (
                <>
                  {slot.id === "tasks" && <LayoutHint kind="tasks" />}
                  {slot.content}
                </>
              )}
            </div>
          ))}
        {current.content == null && (
          <div className={styles.content} key={current.id}>
            <div role="status" className={styles.empty}>
              <IconTile
                icon={emptyLook[current.id].icon}
                tone={emptyLook[current.id].tone}
                size="lg"
                className={styles.emptyTile}
              />
              <b>{t(`sidePane.emptyTitle.${current.id}`)}</b>
              <p>
                {t(
                  current.id === "preview"
                    ? "sidePane.empty.preview"
                    : `sidePane.empty.${current.id}`,
                )}
              </p>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
