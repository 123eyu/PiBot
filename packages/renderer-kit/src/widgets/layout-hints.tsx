import { Button } from "@pibot/ui";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useT } from "../settings/context.ts";
import styles from "./layout-hints.module.css";

/**
 * Controls that moved in a release, grouped by the release that moved them. An existing user is
 * shown each group's notices once; people who start on a later release never see older moves.
 */
const revisions = [
  ["sidebar", "composer", "thinking"],
  ["receipt", "receiptSteps"],
  ["tasks"],
  ["messageToolbar", "groupRunBar", "routineSwitch", "todoCheckbox", "runSteps", "updateCard"],
] as const;
const hints = revisions.flat();
export type LayoutHintKind = (typeof hints)[number];
const storageKey = "pibot.layoutHints";
const revision = `v${revisions.length},`;

const Context = createContext<
  | {
      pending: readonly LayoutHintKind[];
      anchors: Partial<Record<LayoutHintKind, string>>;
      dismiss(kind: LayoutHintKind): void;
      claim(kind: LayoutHintKind, id: string): void;
      release(kind: LayoutHintKind, id: string): void;
      /** True the first time a kind flies this session; later mounts land without flying. */
      takeFlight(kind: LayoutHintKind): boolean;
    }
  | undefined
>(undefined);

function readPending(existing: boolean): readonly LayoutHintKind[] {
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored !== null) {
      // Lists written before versioning have no prefix and knew only the first group.
      const seen = Number(/^v(\d+),/.exec(stored)?.[1] ?? 1);
      const added = existing ? revisions.slice(seen).flat() : [];
      const pending = new Set<string>([...stored.split(","), ...added]);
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
  const [anchors, setAnchors] = useState<Partial<Record<LayoutHintKind, string>>>({});
  const flown = useRef(new Set<LayoutHintKind>());
  const takeFlight = useCallback((kind: LayoutHintKind) => {
    if (flown.current.has(kind)) return false;
    flown.current.add(kind);
    return true;
  }, []);
  const claim = useCallback((kind: LayoutHintKind, id: string) => {
    setAnchors((previous) => (previous[kind] ? previous : { ...previous, [kind]: id }));
  }, []);
  const release = useCallback((kind: LayoutHintKind, id: string) => {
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
        takeFlight,
        dismiss: (kind) => setPending((current) => current.filter((value) => value !== kind)),
      }}
    >
      {children}
    </Context.Provider>
  );
}

/** Whether this move notice is still to be shown, so callers attach listeners only while it is. */
export function useLayoutHintPending(kind: LayoutHintKind): boolean {
  return useContext(Context)?.pending.includes(kind) ?? false;
}

function motionToken(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/**
 * The upgrade animation's flight: while the notice is pending, the moved control flies once from
 * where it used to be (`from`), so people see where it went. The glow and the tip follow from the
 * notice itself. With reduced motion it only fades in.
 */
export function useLayoutHintFlight(
  kind: LayoutHintKind,
  target: RefObject<HTMLElement | null>,
  from: () => DOMRect | undefined,
): void {
  const state = useContext(Context);
  const pending = state?.pending.includes(kind) ?? false;
  const takeFlight = state?.takeFlight;
  const origin = useRef(from);
  origin.current = from;
  const flight = useRef<Animation>(undefined);
  // Runs after every render: the moved control may mount later than this hook (an update card
  // appears only once a download finishes); takeFlight keeps it to one flight per session.
  useEffect(() => {
    const element = target.current;
    if (!pending || !takeFlight || flight.current || !element) return;
    if (typeof element.animate !== "function") return;
    const start = origin.current();
    const end = element.getBoundingClientRect();
    if (!start || !end.width || !takeFlight(kind)) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    flight.current = reduced
      ? element.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: Number.parseFloat(motionToken("--dur-reduced-motion", "160")),
        })
      : element.animate(
          [
            {
              transform: `translate(${start.left + start.width / 2 - (end.left + end.width / 2)}px, ${
                start.top + start.height / 2 - (end.top + end.height / 2)
              }px)`,
            },
            { transform: "none" },
          ],
          {
            duration: Number.parseFloat(motionToken("--dur-upgrade", "700")),
            easing: motionToken("--ease-out", "ease-out"),
          },
        );
  });
  useEffect(() => () => flight.current?.cancel(), []);
}

export function LayoutHint({
  kind,
  afterDismiss,
  anchor,
}: {
  kind: LayoutHintKind;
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
