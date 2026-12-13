// Helps users connect their browser after a run falls back to the Bot browser.
import type { BrowserExtensionStatusSchema, ChatNotice } from "@pibot/protocol";
import { useRpc, useRpcEvent, useT } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { useEffect, useState } from "react";
import type { z } from "zod";
import { browserExtensionStores } from "../../../app/browser-extension-store.ts";
import lively from "../tools/lively.module.css";

type Status = z.infer<typeof BrowserExtensionStatusSchema>;
const WAIT_MS = 3 * 60_000;
const STATUS_POLL_MS = 2_000;
const STATUS_TIMEOUT_MS = 5_000;
const dismissedKey = "pibot.browser-extension.install.dismissed";

/**
 * `notice`: shown after a run fell back to the Bot browser. `requested`: the person asked for it
 * (the empty chat's "use my browser"), so an earlier "don't ask again" does not hide it.
 */
export function BrowserExtensionInstallCard({
  notice,
  requested,
}: {
  notice?: Extract<ChatNotice, { kind: "browser_extension" }>;
  requested?: { onClose(): void };
}) {
  const t = useT();
  const { peer } = useRpc();
  const [status, setStatus] = useState<Status>();
  const [phase, setPhase] = useState<"ready" | "waiting" | "success" | "failed" | "closed">(
    "ready",
  );
  const [deadline, setDeadline] = useState(0);
  const [dismissed, setDismissed] = useState(() => {
    if (requested) return false;
    try {
      return localStorage.getItem(dismissedKey) === "1";
    } catch {
      // Storage blocked: the card simply shows again.
      return false;
    }
  });

  const optedOut = status?.preference === "bot";
  useEffect(() => {
    if (!peer || dismissed || optedOut || (phase !== "ready" && phase !== "waiting")) return;
    const lifetime = new AbortController();
    let poll: ReturnType<typeof setTimeout> | undefined;
    const expire =
      phase === "waiting"
        ? setTimeout(() => setPhase("failed"), Math.max(0, deadline - Date.now()))
        : undefined;
    const refresh = async () => {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(STATUS_TIMEOUT_MS)]);
      try {
        const value = await peer.call("browserExtension.status", {}, { signal });
        if (lifetime.signal.aborted) return;
        setStatus(value);
        if (phase === "waiting" && value.extension === "connected") {
          setPhase("success");
          return;
        }
      } catch {
        // The renderer may reconnect while the store is open; keep waiting for a fresh status.
      }
      if (phase === "waiting" && !lifetime.signal.aborted)
        poll = setTimeout(() => void refresh(), STATUS_POLL_MS);
    };
    void refresh();
    return () => {
      lifetime.abort();
      clearTimeout(poll);
      clearTimeout(expire);
    };
  }, [peer, phase, dismissed, optedOut, deadline]);
  useRpcEvent("browserExtension.changed", (value) => {
    setStatus(value);
    setPhase((current) => {
      if (value.extension === "connected" && (current === "waiting" || current === "failed"))
        return "success";
      if (value.extension !== "connected" && current === "success") return "ready";
      return current;
    });
  });

  if (!status || optedOut || dismissed || phase === "closed") return null;
  const id = status.defaultBrowser?.id;
  const store = id ? browserExtensionStores[id] : undefined;
  if (phase === "ready" && status.extension === "connected") return null;
  const browser = status.defaultBrowser?.name ?? "";
  // When the default browser cannot host the extension (e.g. Safari), offer the first installed
  // supported browser so the user still gets a one-click path to connect their logins.
  const recommended = !store
    ? status.installedBrowsers?.find((candidate) => candidate.id in browserExtensionStores)
    : undefined;
  const recommendedStore = recommended ? browserExtensionStores[recommended.id] : undefined;
  const activeStore = store ?? recommendedStore;
  const activeId = store ? id : recommended?.id;
  const activeBrowser = store ? browser : (recommended?.name ?? "");

  const install = () => {
    if (!activeStore) return;
    window.open(activeStore, "_blank", "noopener,noreferrer");
    setPhase("waiting");
    setDeadline(Date.now() + WAIT_MS);
  };
  const neverAsk = () => {
    try {
      localStorage.setItem(dismissedKey, "1");
    } catch {
      // Storage blocked: only this convenience is lost; the card closes for now.
    }
    setDismissed(true);
  };
  const closeCard = () => {
    setPhase("closed");
    requested?.onClose();
  };
  const title =
    phase === "success"
      ? t("browserExtension.install.success", { browser: activeBrowser || browser })
      : phase === "failed"
        ? t("browserExtension.install.failed")
        : !store
          ? t("browserExtension.unsupported.title")
          : t("browserExtension.install.title", { browser });

  return (
    <section
      className={`${lively.card} ${lively.extensionInstall}`}
      aria-label={title}
      data-notice-id={notice?.id}
    >
      <header>
        <Icon name="globe" size={16} />
        <strong>{title}</strong>
      </header>
      <div className={lively.extensionBody}>
        {phase === "ready" && store && (
          <>
            <p>{t("browserExtension.install.description")}</p>
            {id === "edge" && <p>{t("settings.browserExtensionEdgeHelp")}</p>}
            <ol>
              <li>{t("browserExtension.install.step.open", { browser })}</li>
              <li>
                {t(
                  id === "firefox"
                    ? "browserExtension.install.step.addFirefox"
                    : "browserExtension.install.step.add",
                )}
              </li>
              <li>{t("browserExtension.install.step.connect")}</li>
            </ol>
          </>
        )}
        {phase === "ready" && !store && (
          <>
            <p>
              {browser
                ? t("browserExtension.unsupported.description", { browser })
                : t("browserExtension.unsupported.descriptionUnknown")}
            </p>
            <p>
              {recommended
                ? t("browserExtension.unsupported.recommend", { browser: recommended.name })
                : t("browserExtension.unsupported.noOther")}
            </p>
          </>
        )}
        {phase === "waiting" && (
          <p>{t("browserExtension.install.waiting", { browser: activeBrowser })}</p>
        )}
        {phase === "success" && <p>{t("browserExtension.install.successNote")}</p>}
        {phase === "failed" && (
          <p>
            {t("browserExtension.install.failedNote")}
            {activeId !== "firefox" && ` ${t("settings.browserExtensionStoreHelp")}`}
          </p>
        )}
      </div>
      <footer className={lively.extensionFooter}>
        {phase !== "success" && !requested && (
          <Button variant="ghost" onClick={neverAsk}>
            {t("browserExtension.install.never")}
          </Button>
        )}
        <div className={lively.extensionFooterRight}>
          {(phase === "ready" || phase === "failed") && (
            <>
              <Button variant="secondary" onClick={closeCard}>
                {t("browserExtension.install.useBot")}
              </Button>
              {activeStore && (
                <Button variant="primary" onClick={install}>
                  {phase === "failed"
                    ? t("browserExtension.install.again")
                    : !store && recommended
                      ? t("browserExtension.unsupported.installIn", { browser: recommended.name })
                      : t("browserExtension.install.open")}
                </Button>
              )}
            </>
          )}
          {phase === "waiting" && activeStore && (
            <Button variant="secondary" onClick={install}>
              {t("browserExtension.install.again")}
            </Button>
          )}
          {phase === "success" && (
            <Button variant="secondary" onClick={closeCard}>
              {t("browserExtension.install.close")}
            </Button>
          )}
        </div>
      </footer>
    </section>
  );
}
