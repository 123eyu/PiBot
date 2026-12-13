// Keeps browser extension settings and owner reports on the brain RPC boundary.
import { randomUUID } from "node:crypto";
import type { CapabilityContext } from "@pibot/brain/kit";
import {
  type BrowserExtensionStatusSchema,
  RpcError,
  RpcErrorCodes,
} from "@pibot/browser-contract/full";
import {
  ChatNoticesRepo,
  DEFAULT_BROWSER_EXTENSION_PREFERENCE,
  RunsRepo,
  SettingsRepo,
} from "@pibot/storage";
import type { z } from "zod";

type Status = z.infer<typeof BrowserExtensionStatusSchema>;
const unsupported = { defaultBrowser: null, supported: false, extension: "unsupported" } as const;

/**
 * The user's own browser in settings. The preference lives in settings (absent = "user");
 * whether it is used for a run is decided per run from it (BrowserRules.userBrowser), and the
 * native messaging manifests exist only while it is "user".
 */
export function registerExtensionRpc(
  handle: CapabilityContext["rpc"]["handle"],
  ctx: Pick<CapabilityContext, "db" | "peer" | "logger" | "host" | "local">,
) {
  const settings = new SettingsRepo(ctx.db);
  // Topics that already showed an update / allow-again line in this session.
  const shownLines = new Set<string>();
  const preference = () =>
    settings.get().browserExtensionPreference ?? DEFAULT_BROWSER_EXTENSION_PREFERENCE;
  const status = async (signal: AbortSignal): Promise<Status> => {
    const host = ctx.host.browser;
    const desktop = host
      ? await host.call("host.browser.extensionStatus", {}, signal).catch(() => unsupported)
      : unsupported;
    return { ...desktop, preference: preference() };
  };
  handle("browserExtension.status", (_params, { signal }) => status(signal));
  handle("browserExtension.setPreference", async ({ preference: next, takeOver }, { signal }) => {
    const saved = settings.set({ browserExtensionPreference: next });
    ctx.peer.emit("settings.changed", saved);
    // A choice made in this instance's settings is explicit; only "connect here" takes over.
    await ctx.host.browser?.call(
      "host.browser.extensionRegister",
      { enabled: next === "user", explicit: true, ...(takeOver ? { takeOver: true } : {}) },
      signal,
    );
    const value = await status(signal);
    ctx.peer.emit("browserExtension.changed", value);
    return value;
  });
  handle("browserExtension.reconnect", async (_params, { signal }) => {
    const host = ctx.host.browser;
    if (!host) return { connected: false };
    const result = await host.call("host.browser.extensionReconnect", {}, signal);
    // The settings page and any install card follow the new connection state.
    const value = await status(AbortSignal.any([signal, AbortSignal.timeout(5_000)]));
    if (!signal.aborted) ctx.peer.emit("browserExtension.changed", value);
    ctx.logger.info(
      JSON.stringify({
        module: "browser-extension",
        event: "user_reconnect",
        connected: result.connected,
      }),
    );
    return result;
  });
  handle("browserExtension.fallback", async ({ botId, runId, reason }, { signal }) => {
    const run = new RunsRepo(ctx.db).get(runId);
    if (!run || run.botId !== botId)
      throw new RpcError(RpcErrorCodes.invalidParams, "browser_extension_unknown_run");
    if (reason) {
      // Shown live, never stored: the model's reply explains the step anyway, and a stored
      // notice with a field the previous release does not know would break that release's
      // strict notice parsing after a downgrade.
      // A connection that stopped answering (or a dialog that held the tabs) can recover and
      // happen again, so that line may come back in a later run of the same topic; the update
      // lines stay once per topic.
      const again = reason === "not_responding" || reason === "dialog_open";
      const key = `${run.conversationId}:${reason}${again ? `:${runId}` : ""}`;
      if (!shownLines.has(key)) {
        if (shownLines.size >= 512) shownLines.clear();
        shownLines.add(key);
        ctx.peer.emit("chat.notice", {
          id: randomUUID(),
          conversationId: run.conversationId,
          botId,
          kind: "browser_extension",
          reason,
          createdAt: new Date().toISOString(),
        });
      }
      return { ok: true as const };
    }
    const notice = new ChatNoticesRepo(ctx.db).addBrowserExtension({
      conversationId: run.conversationId,
      botId,
    });
    if (notice) {
      ctx.peer.emit("chat.notice", notice);
    } else {
      // A topic reuses its install card, so refresh it if the extension went away again.
      const value = await status(AbortSignal.any([signal, AbortSignal.timeout(5_000)]));
      if (!signal.aborted) ctx.peer.emit("browserExtension.changed", value);
    }
    return { ok: true as const };
  });
  handle("browserExtension.reveal", async ({ botId }, { signal }) => {
    const host = ctx.host.browser;
    if (!host) return { shown: false };
    const result = await host.call("host.browser.extensionReveal", { botId }, signal);
    ctx.logger.info(
      JSON.stringify({ module: "browser-extension", event: "user_reveal", shown: result.shown }),
    );
    return result;
  });
  // Facts only, as for the Bot browser's takeover: how long and which site, never what the
  // person typed or clicked. One row when it ends (hand-back, stop or the run's end).
  handle("browserExtension.takeover", async ({ botId, on, browser, domain, durationMs }) => {
    ctx.logger.info(
      JSON.stringify({ module: "browser-extension", event: "takeover", botId, on, browser }),
    );
    if (on) return { ok: true as const };
    ctx.local.approvals.audit.append({
      botId,
      kind: "browser.takeover",
      summary: "User took over the Bot's tab in their own browser",
      detail: {
        actor: "user",
        browser,
        durationMs: durationMs ?? 0,
        ...(domain ? { domain } : {}),
      },
    });
    return { ok: true as const };
  });
  handle("browserExtension.record", async ({ botId, runId, browser, action, domain }) => {
    if (runId) {
      const run = new RunsRepo(ctx.db).get(runId);
      if (!run || run.botId !== botId)
        throw new RpcError(RpcErrorCodes.invalidParams, "browser_extension_unknown_run");
    }
    ctx.local.approvals.audit.append({
      botId,
      runId: runId ?? null,
      kind: "browser.user_browser",
      summary: "Used the user's browser / 使用用户浏览器",
      detail: { browser, browserAction: action, domain },
    });
    return { ok: true as const };
  });
  /** Startup: the manifests follow the saved preference (written once, unchanged ones skipped). */
  return async (signal: AbortSignal) => {
    await ctx.host.browser
      ?.call("host.browser.extensionRegister", { enabled: preference() === "user" }, signal)
      .catch(() =>
        ctx.logger.warn(JSON.stringify({ module: "browser-extension", event: "register_failed" })),
      );
  };
}
