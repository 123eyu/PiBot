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
  paneWidth: number;
  backLabel: string;
  onBack: () => void;
  className?: string;
}

export function PaneTakeover({
  children,
  pane,
  paneWidth,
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
  const hasPane = pane != null && typeof pane !== "boolean";
  const [width, setWidth] = useState<number>();
  const takeover = hasPane && width !== undefined && width - paneWidth < MIN_CONVERSATION_WIDTH;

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
      data-side-by-side={hasPane && !takeover ? true : undefined}
      style={{ "--pane-width": `${paneWidth}px` } as CSSProperties}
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
      {hasPane && (
        <div
          ref={paneRegion}
          className={styles.pane}
          data-takeover={takeover ? true : undefined}
          tabIndex={-1}
        >
          {takeover && (
            <Button ref={back} className={styles.back} variant="ghost" onClick={onBack}>
              <Icon name="chevronRight" className={styles.backIcon} />
              <OneLineText>{backLabel}</OneLineText>
            </Button>
          )}
          <div className={styles.content}>{pane}</div>
        </div>
      )}
    </div>
  );
}
