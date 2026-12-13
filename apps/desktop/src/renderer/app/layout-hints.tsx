import { useT } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useState,
} from "react";
import styles from "./layout-hints.module.css";

const receiptHints = ["receipt", "receiptSteps"] as const;
const taskHints = ["tasks"] as const;
const hints = ["sidebar", "composer", "thinking", ...receiptHints, ...taskHints] as const;
type Hint = (typeof hints)[number];
const storageKey = "pibot.layoutHints";
const revision = "v3,";

const Context = createContext<
  | {
      pending: readonly Hint[];
      anchors: Partial<Record<Hint, string>>;
      dismiss(kind: Hint): void;
      claim(kind: Hint, id: string): void;
      release(kind: Hint, id: string): void;
    }
  | undefined
>(undefined);

function readPending(existing: boolean): readonly Hint[] {
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored !== null) {
      const known = stored.split(",");
      const added =
        existing && !stored.startsWith(revision)
          ? stored.startsWith("v2,")
            ? taskHints
            : [...receiptHints, ...taskHints]
          : [];
      const pending = new Set([...known, ...added]);
      return hints.filter((kind) => pending.has(kind));
    }
    return existing ? hints : [];
  } catch {
    // The guidance still works for this window when the renderer storage is unavailable.
    return existing ? hints : [];
  }
}

export function LayoutHintsProvider({
  children,
  existing,
}: {
  children: ReactNode;
  existing: boolean;
}) {
  const [pending, setPending] = useState(() => readPending(existing));
  const [anchors, setAnchors] = useState<Partial<Record<Hint, string>>>({});
  const claim = useCallback((kind: Hint, id: string) => {
    setAnchors((previous) => (previous[kind] ? previous : { ...previous, [kind]: id }));
  }, []);
  const release = useCallback((kind: Hint, id: string) => {
    setAnchors((previous) =>
      previous[kind] === id ? { ...previous, [kind]: undefined } : previous,
    );
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, revision + pending.join(","));
    } catch {
      // Failure to persist guidance must leave all the controls usable.
    }
  }, [pending]);
  return (
    <Context.Provider
      value={{
        pending,
        anchors,
        claim,
        release,
        dismiss: (kind) => setPending((current) => current.filter((value) => value !== kind)),
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function LayoutHint({
  kind,
  afterDismiss,
  anchor,
}: {
  kind: Hint;
  afterDismiss?(): void;
  /** Conversation history can mount many eligible notices, so only a visible anchor claims one. */
  anchor?: RefObject<HTMLElement | null>;
}) {
  const t = useT();
  const state = useContext(Context);
  const id = useId();
  const [visible, setVisible] = useState(false);
  const pending = state?.pending.includes(kind) ?? false;
  const owner = state?.anchors[kind];
  const claim = state?.claim;
  const release = state?.release;
  useEffect(() => {
    if (!pending || !anchor?.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting));
    observer.observe(anchor.current);
    return () => observer.disconnect();
  }, [anchor, pending]);
  useEffect(() => {
    if (pending && visible && !owner) claim?.(kind, id);
  }, [claim, id, kind, owner, pending, visible]);
  useEffect(() => {
    if (visible && pending) return () => release?.(kind, id);
  }, [id, kind, pending, release, visible]);
  if (!state || !pending || (anchor && owner !== id)) return null;
  return (
    <div className={styles.hint} data-layout-hint={kind}>
      <p>{t(`layoutHint.${kind}`)}</p>
      <Button
        variant="ghost"
        role={kind === "thinking" ? "menuitem" : undefined}
        onClick={() => {
          state.dismiss(kind);
          afterDismiss?.();
        }}
      >
        {t("layoutHint.dismiss")}
      </Button>
    </div>
  );
}
