import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export function useSettingsDialog(onClose: () => void, scene = false) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);
  const close = useCallback(() => setClosing(true), []);
  useLayoutEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    if (scene && opener instanceof HTMLElement && opener !== document.body) {
      const bounds = opener.getBoundingClientRect();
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
  }, [scene]);
  useEffect(() => {
    if (!closing) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = scene ? (reduced ? 160 : 300) : reduced ? 0 : 150;
    const timer = window.setTimeout(onClose, duration);
    return () => window.clearTimeout(timer);
  }, [closing, onClose, scene]);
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
