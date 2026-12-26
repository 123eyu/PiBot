import { hostPlatform } from "@pibot/renderer-kit";
import { isShortcutKey } from "@pibot/ui";
import { useCallback, useEffect, useState } from "react";

export type SidePaneTab = "changes" | "tasks" | "browser" | "preview";
export interface SidePaneState {
  open: boolean;
  tab: SidePaneTab;
  wide: boolean;
  /** Bot browser only: the pane covers the whole chat area. */
  full: boolean;
}

/**
 * Open / tab / wide state of the chat's right sidebar, shared by the changes view and
 * the Bot browser. ⌘⇧E (Ctrl+Shift+E elsewhere) toggles the wide layout while it is open.
 */
export function useSidePane(active: boolean) {
  const [state, setState] = useState<SidePaneState>({
    open: false,
    tab: "changes",
    wide: false,
    full: false,
  });
  // Fullscreen belongs to the browser view; any other tab or closing the pane leaves it.
  const show = useCallback(
    (tab: SidePaneTab) =>
      setState((s) => ({ ...s, open: true, tab, full: tab === "browser" && s.full })),
    [],
  );
  const toggle = useCallback(
    (tab: SidePaneTab) =>
      setState((s) =>
        s.open && s.tab === tab
          ? { ...s, open: false, full: false }
          : { ...s, open: true, tab, full: tab === "browser" && s.full },
      ),
    [],
  );
  const close = useCallback(() => setState((s) => ({ ...s, open: false, full: false })), []);
  const toggleWide = useCallback(() => setState((s) => ({ ...s, wide: !s.wide })), []);
  const toggleFull = useCallback(
    () => setState((s) => ({ ...s, open: true, tab: "browser", full: !s.full })),
    [],
  );
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.repeat) return;
      const command =
        hostPlatform() === "darwin"
          ? event.metaKey && !event.ctrlKey
          : event.ctrlKey && !event.metaKey;
      if (!command || document.querySelector("dialog[open]")) return;
      if (!event.shiftKey && isShortcutKey(event, "i")) {
        event.preventDefault();
        toggle("tasks");
        return;
      }
      if (state.open && !state.full && event.shiftKey && isShortcutKey(event, "e")) {
        event.preventDefault();
        toggleWide();
      }
    };
    const onOpenSidePane = (event: Event) => {
      const tab = (event as CustomEvent<{ tab?: SidePaneTab }>).detail?.tab;
      if (tab) show(tab);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pibot:open-side-pane", onOpenSidePane);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pibot:open-side-pane", onOpenSidePane);
    };
  }, [active, state.open, state.full, show, toggle, toggleWide]);
  return { ...state, show, toggle, close, toggleWide, toggleFull };
}
export type SidePaneControl = ReturnType<typeof useSidePane>;
