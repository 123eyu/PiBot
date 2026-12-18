import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export function useSettingsDialog(onClose: () => void, scene = false, anchor?: string) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);
  const close = useCallback(() => setClosing(true), []);
  // Callers often pass an inline close callback. Re-renders during the exit animation (a parent
  // refreshing detection results, say) would otherwise restart the timer on every new identity,
  // leaving an invisible modal dialog whose blurred backdrop never goes away.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useLayoutEffect(() => {
    const element = dialog.current;
    const trigger = anchor ? document.querySelector<HTMLElement>(anchor) : undefined;
    const opener = document.activeElement === document.body ? trigger : document.activeElement;
    const origin = trigger ?? opener;
    if (scene && origin instanceof HTMLElement) {
      const bounds = origin.getBoundingClientRect();
      element?.style.setProperty("--settings-origin-x", `${bounds.left + bounds.width / 2}px`);
      element?.style.setProperty("--settings-origin-y", `${bounds.top + bounds.height / 2}px`);
    }
    element?.showModal();
    const initial =
      element?.querySelector<HTMLElement>("[data-dialog-initial-focus]") ??
      element?.querySelector<HTMLElement>("button");
    initial?.focus({ preventScroll: true });
    return () => {
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, [anchor, scene]);
  useEffect(() => {
    if (!closing) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = scene ? (reduced ? 160 : 300) : reduced ? 0 : 150;
    const timer = window.setTimeout(() => onCloseRef.current(), duration);
    return () => window.clearTimeout(timer);
  }, [closing, scene]);
  const trapFocus = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.target instanceof Element && event.target.closest("dialog") !== event.currentTarget)
      return;
    if (event.key !== "Tab") return;
    const elements = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"], summary',
      ),
    ].filter(
      (element) =>
        element.tabIndex >= 0 &&
        element.getClientRects().length &&
        !element.closest("[hidden], fieldset:disabled"),
    );
    const first = elements[0];
    const last = elements.at(-1);
    if (!first || !last) {
      event.preventDefault();
      event.currentTarget.focus();
    } else if (
      event.shiftKey &&
      (document.activeElement === first || document.activeElement === event.currentTarget)
    ) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  return { dialog, closing, close, trapFocus };
}
