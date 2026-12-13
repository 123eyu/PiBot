import { useSettings, useT } from "@pibot/renderer-kit";
import { Button, CloseButton, Icon, type IconName, OneLineText } from "@pibot/ui";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import styles from "./connectors.module.css";

export interface PanelConfirmItem {
  icon: IconName;
  title: string;
  note?: string;
}

export interface PanelConfirmSheetProps {
  title: string;
  items?: readonly PanelConfirmItem[];
  body?: ReactNode;
  cancelLabel?: string;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  disabled?: boolean;
  onCancel(): void;
  onConfirm(): void;
}

export interface PanelBreadcrumb {
  parent: string;
  current: string;
  onBack(): void;
}

/**
 * Unified right-hand sheet for all Connections panels: one header (or breadcrumb when pushed into
 * a sub-page), optional sticky tab/status strip, smooth slide-in/slide-out motion, click-outside
 * and Escape dismissal with unsaved-input guard, and an in-panel slide-up confirmation sheet.
 */
export function ConnectorPanel({
  title,
  leading,
  status,
  subtitle,
  menu,
  breadcrumb,
  stickyTop,
  children,
  close,
  busy = false,
  dirty = false,
  footer,
  confirmSheet,
  bodyRef,
}: {
  title: string;
  leading?: ReactNode;
  status?: ReactNode;
  subtitle?: ReactNode;
  menu?: ReactNode;
  breadcrumb?: PanelBreadcrumb;
  /** Pinned below the header while only the body scrolls (e.g. sticky tabs). */
  stickyTop?: ReactNode;
  children: ReactNode;
  close(): void;
  busy?: boolean;
  /** Ask before closing when the user has unsaved input. */
  dirty?: boolean;
  /** Actions that stay visible below the scrolling body. */
  footer?: ReactNode;
  /** Slide-up confirmation card inside the panel; dims upper content and returns on cancel. */
  confirmSheet?: PanelConfirmSheetProps;
  bodyRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const t = useT();
  const { language } = useSettings();
  const headingId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const closeRef = useRef(close);
  closeRef.current = close;

  useLayoutEffect(() => {
    const element = dialogRef.current;
    const opener = document.activeElement;
    element?.showModal();
    // Place initial focus on the first meaningful control inside the panel instead of always ×.
    const initial =
      element?.querySelector<HTMLElement>("[data-dialog-initial-focus]") ??
      element?.querySelector<HTMLElement>(
        '[role="tablist"] button[aria-selected="true"], input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), [data-panel-body] button:not(:disabled)',
      ) ??
      element?.querySelector<HTMLElement>("button:not(:disabled)");
    initial?.focus({ preventScroll: true });
    return () => {
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (!closing) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = reduced ? 160 : 220;
    const timer = window.setTimeout(() => closeRef.current(), duration);
    return () => window.clearTimeout(timer);
  }, [closing]);

  const startClose = useCallback(() => {
    if (busy || closing) return;
    setDiscarding(false);
    setClosing(true);
  }, [busy, closing]);

  const requestClose = useCallback(() => {
    if (busy || closing) return;
    if (dirty && !discarding) {
      setDiscarding(true);
      return;
    }
    setClosing(true);
  }, [busy, closing, dirty, discarding]);

  const activeSheet: PanelConfirmSheetProps | undefined =
    confirmSheet ??
    (discarding
      ? {
          title: t("connections.drawer.discardTitle"),
          items: [
            {
              icon: "warning",
              title: t("connections.drawer.discardNote"),
            },
          ],
          cancelLabel: t("connections.drawer.keepEditing"),
          confirmLabel: t("connections.drawer.discard"),
          danger: true,
          onCancel: () => setDiscarding(false),
          onConfirm: startClose,
        }
      : undefined);

  const handleEscape = () => {
    if (busy || closing) return;
    if (confirmSheet) {
      if (!confirmSheet.busy) confirmSheet.onCancel();
      return;
    }
    if (discarding) {
      setDiscarding(false);
      return;
    }
    if (breadcrumb) {
      breadcrumb.onBack();
      return;
    }
    requestClose();
  };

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
        !element.closest("[hidden], fieldset:disabled, [inert]"),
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

  const handleBackdropClick = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (!inside) {
      if (activeSheet) {
        if (!activeSheet.busy) activeSheet.onCancel();
      } else {
        requestClose();
      }
    }
  };

  const sep = language === "zh" ? "›" : "›";

  return (
    <dialog
      ref={dialogRef}
      className={styles.panel}
      data-closing={closing || undefined}
      aria-labelledby={headingId}
      onClick={handleBackdropClick}
      onKeyDown={trapFocus}
      onCancel={(event) => {
        event.preventDefault();
        handleEscape();
      }}
    >
      <div
        className={styles.panelSurface}
        data-dimmed={activeSheet ? "true" : undefined}
        inert={activeSheet ? true : undefined}
      >
        <header className={styles.panelHeader}>
          {breadcrumb ? (
            <div className={styles.panelBreadcrumb}>
              <button
                type="button"
                className={styles.panelBack}
                aria-label={t("connections.drawer.back")}
                disabled={busy}
                onClick={breadcrumb.onBack}
              >
                <Icon name="back" size={16} />
              </button>
              <button
                type="button"
                className={styles.panelCrumbParent}
                disabled={busy}
                onClick={breadcrumb.onBack}
              >
                <OneLineText>{breadcrumb.parent}</OneLineText>
              </button>
              <span className={styles.panelCrumbSep} aria-hidden="true">
                {sep}
              </span>
              <h2 id={headingId} className={styles.panelCrumbCurrent}>
                <OneLineText>{breadcrumb.current}</OneLineText>
              </h2>
            </div>
          ) : (
            <div className={styles.panelIdentity}>
              {leading && <div className={styles.panelLeading}>{leading}</div>}
              <div className={styles.panelTitleBlock}>
                <div className={styles.panelTitleRow}>
                  <h2 id={headingId} className={styles.panelTitle}>
                    <OneLineText>{title}</OneLineText>
                  </h2>
                  {status && <div className={styles.panelStatus}>{status}</div>}
                </div>
                {subtitle && <div className={styles.panelSubtitle}>{subtitle}</div>}
              </div>
            </div>
          )}
          <div className={styles.panelHeaderEnd}>
            {!breadcrumb && menu}
            <CloseButton
              label={t("connections.drawer.close")}
              disabled={busy}
              onClick={requestClose}
            />
          </div>
        </header>
        {stickyTop && <div className={styles.panelStickyTop}>{stickyTop}</div>}
        <div ref={bodyRef} className={styles.panelBody} data-panel-body="true">
          {children}
        </div>
        {footer && <footer className={styles.panelFooter}>{footer}</footer>}
      </div>
      {activeSheet && (
        <>
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape is handled on the parent dialog. */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: scrim dismisses the confirmation sheet cleanly. */}
          <div
            className={styles.confirmScrim}
            onClick={() => {
              if (!activeSheet.busy) activeSheet.onCancel();
            }}
          />
          <div
            className={styles.confirmSheet}
            role="alertdialog"
            aria-modal="false"
            aria-label={activeSheet.title}
          >
            <h3 className={styles.confirmTitle}>{activeSheet.title}</h3>
            {activeSheet.items && activeSheet.items.length > 0 && (
              <ul className={styles.confirmList}>
                {activeSheet.items.map((item) => (
                  <li key={`${item.icon}:${item.title}`} className={styles.confirmItem}>
                    <span className={styles.confirmItemIcon} aria-hidden="true">
                      <Icon name={item.icon} size={16} />
                    </span>
                    <span className={styles.confirmItemText}>
                      <strong>{item.title}</strong>
                      {item.note && <small>{item.note}</small>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {activeSheet.body && <div className={styles.confirmBody}>{activeSheet.body}</div>}
            <div className={styles.confirmActions}>
              <Button
                variant="secondary"
                disabled={activeSheet.busy}
                onClick={activeSheet.onCancel}
                data-dialog-initial-focus=""
              >
                <OneLineText>{activeSheet.cancelLabel ?? t("common.cancel")}</OneLineText>
              </Button>
              <Button
                variant={activeSheet.danger ? "secondary" : "primary"}
                className={activeSheet.danger ? styles.dangerButton : undefined}
                loading={activeSheet.busy}
                disabled={activeSheet.disabled || activeSheet.busy}
                onClick={activeSheet.onConfirm}
              >
                <OneLineText>{activeSheet.confirmLabel}</OneLineText>
              </Button>
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}
