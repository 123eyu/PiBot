import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "./components.tsx";
import { Icon } from "./Icon.tsx";
import { OneLineText } from "./OneLineText.tsx";
import styles from "./pane-takeover.module.css";

const MIN_CONVERSATION_WIDTH = 480;

export interface PaneTakeoverProps {
  children: ReactNode;
  pane?: ReactNode;
  /** Desired side-by-side pane width in CSS pixels. */
  paneWidth: number | "wide";
  fullscreen?: boolean;
  backLabel: string;
  onBack: () => void;
  className?: string;
}

export function PaneTakeover({
  children,
  pane,
  paneWidth,
  fullscreen,
  backLabel,
  onBack,
  className,
}: PaneTakeoverProps) {
  const container = useRef<HTMLDivElement>(null);
  const conversation = useRef<HTMLDivElement>(null);
  const conversationFocus = useRef<HTMLElement | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  const paneRegion = useRef<HTMLDivElement>(null);
  const previousTakeover = useRef(false);
  const retainedPane = useRef<ReactNode>(undefined);
  const retainedTakeover = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const hasPane = pane != null && typeof pane !== "boolean";
  const [width, setWidth] = useState<number>();
  const preferredWidth =
    paneWidth === "wide" ? Math.max(440, (width ?? 440) - MIN_CONVERSATION_WIDTH) : paneWidth;
  const takeover =
    hasPane &&
    (fullscreen || (width !== undefined && width - preferredWidth < MIN_CONVERSATION_WIDTH));

  useLayoutEffect(() => {
    if (hasPane) {
      retainedPane.current = pane;
      retainedTakeover.current = !!takeover;
      setLeaving(false);
      return;
    }
    if (retainedPane.current == null) return;
    setLeaving(true);
    // CSS normally finishes the exit. This also handles a parent hidden during the animation.
    const timer = setTimeout(() => {
      retainedPane.current = undefined;
      setLeaving(false);
    }, 380);
    return () => clearTimeout(timer);
  }, [hasPane, pane, takeover]);
  const closing = !hasPane && (leaving || retainedPane.current != null);
  const shownTakeover = takeover || (closing && retainedTakeover.current);

  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (takeover === previousTakeover.current) return;
    previousTakeover.current = takeover;
    if (takeover) {
      back.current?.focus();
    } else if (!hasPane) {
      // The opener may have been replaced while its conversation was hidden.
      const opener = conversationFocus.current;
      if (opener?.isConnected) opener.focus();
      if (!conversation.current?.contains(document.activeElement)) conversation.current?.focus();
    } else if (!paneRegion.current?.contains(document.activeElement)) {
      paneRegion.current?.focus();
    }
  }, [hasPane, takeover]);

  useEffect(() => {
    if (!takeover) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        !(event.target instanceof Node) ||
        !paneRegion.current?.contains(event.target)
      )
        return;
      event.preventDefault();
      onBack();
    };
    // Let controls such as nested popovers handle Escape before returning to the conversation.
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [takeover, onBack]);

  return (
    <div
      ref={container}
      className={[styles.layout, className].filter(Boolean).join(" ")}
      data-side-by-side={(hasPane || closing) && !shownTakeover ? true : undefined}
      data-takeover={shownTakeover || undefined}
      style={{ "--pane-width": `${preferredWidth}px` } as CSSProperties}
    >
      <div
        ref={conversation}
        className={styles.conversation}
        hidden={takeover}
        tabIndex={-1}
        onFocusCapture={(event) => {
          if (event.target instanceof HTMLElement) conversationFocus.current = event.target;
        }}
      >
        {children}
      </div>
      {(hasPane || closing) && (
        <div
          ref={paneRegion}
          className={styles.pane}
          data-takeover={shownTakeover ? true : undefined}
          data-closing={closing || undefined}
          inert={closing || undefined}
          onAnimationEnd={(event) => {
            if (!closing || event.currentTarget !== event.target) return;
            retainedPane.current = undefined;
            setLeaving(false);
          }}
          tabIndex={-1}
        >
          {takeover && (
            <Button ref={back} className={styles.back} variant="ghost" onClick={onBack}>
              <Icon name="chevronRight" className={styles.backIcon} />
              <OneLineText>{backLabel}</OneLineText>
            </Button>
          )}
          <div className={styles.content}>{hasPane ? pane : retainedPane.current}</div>
        </div>
      )}
    </div>
  );
}
