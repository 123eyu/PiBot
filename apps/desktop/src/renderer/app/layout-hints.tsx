import { useT } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import styles from "./layout-hints.module.css";

type Hint = "sidebar" | "composer" | "thinking";
const hints: readonly Hint[] = ["sidebar", "composer", "thinking"];
const storageKey = "pibot.layoutHints";

const Context = createContext<{ pending: readonly Hint[]; dismiss(kind: Hint): void } | undefined>(
  undefined,
);

function readPending(existing: boolean): readonly Hint[] {
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored !== null) return hints.filter((kind) => stored.split(",").includes(kind));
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
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, pending.join(","));
    } catch {
      // Failure to persist guidance must leave all the controls usable.
    }
  }, [pending]);
  return (
    <Context.Provider
      value={{
        pending,
        dismiss: (kind) => setPending((current) => current.filter((value) => value !== kind)),
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function LayoutHint({ kind, afterDismiss }: { kind: Hint; afterDismiss?(): void }) {
  const t = useT();
  const state = useContext(Context);
  if (!state?.pending.includes(kind)) return null;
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
