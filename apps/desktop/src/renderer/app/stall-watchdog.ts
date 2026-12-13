import { useEffect, useRef } from "react";
import { type RendererStallReport, RendererStallReportSchema } from "../../shared/stall-detect.ts";

const DEFAULT_THRESHOLD_MS = 15_000;
const DEFAULT_SCAN_INTERVAL_MS = 2_000;
const SPINNER_SELECTOR = '[role="progressbar"], [aria-busy="true"], [data-loading="true"]';
const CARD_SELECTOR = '[role="alert"], [role="dialog"], [role="alertdialog"], section[aria-label]';
const CONTAINER_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="alert"], [role="status"], section, article, form, main';
const SAFE_TOKEN = /^[a-zA-Z0-9._-]{1,64}$/;
const SAFE_ROLE = /^[a-z][a-z0-9_-]{0,31}$/;

let lastRpcActivityAt = Date.now();

/** Called by the renderer RPC transport on inbound replies/events so quiet periods are measurable. */
export function noteRendererRpcActivity(): void {
  lastRpcActivityAt = Date.now();
}

function isElementVisible(element: Element): boolean {
  if (!element.isConnected) return false;
  if (element.closest('[aria-hidden="true"], [hidden]')) return false;
  const html = element as HTMLElement;
  if (typeof html.getBoundingClientRect === "function") {
    const rect = html.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
  }
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
}

function isButtonDisabled(button: Element): boolean {
  if (button instanceof HTMLButtonElement && button.disabled) return true;
  if (button.hasAttribute("disabled")) return true;
  return button.getAttribute("aria-disabled") === "true";
}

function spinnerSignature(element: Element): string {
  return [
    element.getAttribute("aria-busy") ?? "",
    element.getAttribute("aria-valuenow") ?? "",
    element.getAttribute("aria-valuemax") ?? "",
    element.getAttribute("data-loading") ?? "",
  ].join("|");
}

function extractComponentHint(element: Element): string | undefined {
  const raw = typeof element.className === "string" ? element.className : "";
  for (const token of raw.split(/\s+/)) {
    if (!token) continue;
    // Strip Vite CSS-module hash suffix (`_foo_1a2b3` -> `foo`) to keep a stable readable hint.
    const cleaned = token.replace(/^_/, "").replace(/_[a-z0-9]{5,}$/i, "");
    if (SAFE_TOKEN.test(cleaned)) return cleaned;
  }
  return undefined;
}

function safeReportMetadata(
  element: Element,
  route: string | undefined,
): Pick<RendererStallReport, "tag" | "role" | "testId" | "componentHint" | "route"> {
  const tag = element.tagName.toLowerCase();
  const role = element.getAttribute("role")?.toLowerCase();
  const testId = element.getAttribute("data-testid") ?? undefined;
  const componentHint = extractComponentHint(element);
  return {
    tag: /^[a-z][a-z0-9-]{0,31}$/.test(tag) ? tag : "element",
    ...(role && SAFE_ROLE.test(role) ? { role } : {}),
    ...(testId && SAFE_TOKEN.test(testId) ? { testId } : {}),
    ...(componentHint ? { componentHint } : {}),
    ...(route && SAFE_ROLE.test(route) ? { route } : {}),
  };
}

function hasEnabledEscapeButton(spinner: Element): boolean {
  const container = spinner.closest(CONTAINER_SELECTOR);
  if (!container) return false;
  const buttons = container.querySelectorAll('button, [role="button"]');
  for (const button of buttons) {
    if (button === spinner || spinner.contains(button)) continue;
    if (!isElementVisible(button)) continue;
    if (!isButtonDisabled(button)) return true;
  }
  return false;
}

function isStallDetectActive(): boolean {
  return import.meta.env.DEV || window.pibotStartup?.stallDetect === true;
}

export function startRendererStallWatchdog(options: {
  getRoute(): string | undefined;
  thresholdMs?: number;
  scanIntervalMs?: number;
}): () => void {
  if (typeof document === "undefined" || !document.body) return () => {};
  const thresholdMs = Math.max(1_000, options.thresholdMs ?? DEFAULT_THRESHOLD_MS);
  const scanIntervalMs = Math.max(500, options.scanIntervalMs ?? DEFAULT_SCAN_INTERVAL_MS);

  const spinnerSince = new WeakMap<Element, { since: number; signature: string }>();
  const cardDisabledSince = new WeakMap<Element, number>();
  const reportedSpinners = new WeakSet<Element>();
  const reportedCards = new WeakSet<Element>();

  const emit = (candidate: RendererStallReport) => {
    const parsed = RendererStallReportSchema.safeParse(candidate);
    if (!parsed.success) return;
    console.warn("[pibot:stall_detected]", {
      event: "stall_detected",
      ...parsed.data,
    });
    window.pibotStartup?.reportStall?.(parsed.data);
  };

  const scan = () => {
    const now = Date.now();
    const lastRpcAgoMs = Math.max(0, Math.round(now - lastRpcActivityAt));
    const route = options.getRoute();

    const spinners = document.querySelectorAll(SPINNER_SELECTOR);
    for (const element of spinners) {
      if (!isElementVisible(element)) {
        spinnerSince.delete(element);
        reportedSpinners.delete(element);
        continue;
      }
      const sig = spinnerSignature(element);
      const tracked = spinnerSince.get(element);
      if (!tracked || tracked.signature !== sig) {
        spinnerSince.set(element, { since: now, signature: sig });
        reportedSpinners.delete(element);
        continue;
      }
      if (lastRpcAgoMs < thresholdMs || hasEnabledEscapeButton(element)) {
        reportedSpinners.delete(element);
        continue;
      }
      const stalledMs = Math.round(now - tracked.since);
      if (stalledMs < thresholdMs) continue;
      if (reportedSpinners.has(element)) continue;
      reportedSpinners.add(element);
      emit({
        kind: "ui_spinner_stalled",
        ...safeReportMetadata(element, route),
        stalledMs,
        lastRpcAgoMs,
      });
    }

    const cards = document.querySelectorAll(CARD_SELECTOR);
    for (const card of cards) {
      if (!isElementVisible(card)) {
        cardDisabledSince.delete(card);
        reportedCards.delete(card);
        continue;
      }
      const buttons = [...card.querySelectorAll('button, [role="button"]')].filter((button) =>
        isElementVisible(button),
      );
      if (!buttons.length || !buttons.every(isButtonDisabled)) {
        cardDisabledSince.delete(card);
        reportedCards.delete(card);
        continue;
      }
      const since = cardDisabledSince.get(card);
      if (since === undefined) {
        cardDisabledSince.set(card, now);
        continue;
      }
      const stalledMs = Math.round(now - since);
      if (stalledMs < thresholdMs) continue;
      if (reportedCards.has(card)) continue;
      reportedCards.add(card);
      emit({
        kind: "ui_card_no_enabled_action",
        ...safeReportMetadata(card, route),
        stalledMs,
        lastRpcAgoMs,
        buttonCount: buttons.length,
      });
    }
  };

  const observer = new MutationObserver((records) => {
    const now = Date.now();
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      if (!target) continue;
      if (record.type === "attributes" && spinnerSince.has(target)) {
        const nextSig = spinnerSignature(target);
        const tracked = spinnerSince.get(target);
        if (tracked && tracked.signature !== nextSig) {
          spinnerSince.set(target, { since: now, signature: nextSig });
          reportedSpinners.delete(target);
        }
      }
    }
  });

  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["disabled", "aria-disabled", "aria-busy", "aria-valuenow", "data-loading"],
  });

  const timer = window.setInterval(scan, scanIntervalMs);
  return () => {
    observer.disconnect();
    window.clearInterval(timer);
  };
}

/** Dev/test-only hook mounted once at the renderer root; inert in packaged production builds. */
export function useRendererStallWatchdog(route: string | undefined): void {
  const routeRef = useRef(route);
  routeRef.current = route;
  useEffect(() => {
    if (!isStallDetectActive()) return;
    return startRendererStallWatchdog({ getRoute: () => routeRef.current });
  }, []);
}
