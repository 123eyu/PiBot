import type { BrowserExtensionStatusSchema } from "@pibot/browser-contract";
import {
  type BrowserBlocked,
  type BrowserHandOver,
  type BrowserRules,
  browserPrivateNetworkHost,
  EXTENSION_AGENT_OVERLAY_VERSION,
  EXTENSION_TAKEOVER_VERSION,
  EXTENSION_TRUSTED_INPUT_VERSION,
  EXTENSION_UPLOAD_DATA_VERSION,
  extensionVersionAtLeast,
  type PersonBrowser,
  RpcError,
  RpcErrorCodes,
} from "@pibot/browser-contract/full";
import type { Logger } from "@pibot/observability";
import type { z } from "zod";
import {
  diagnoseTimeout,
  extensionLost,
  extensionTimedOut,
  RETRY_MS,
  type TimeoutDiagnosis,
  timeoutError,
} from "./extension-recovery.ts";
import {
  type ExtensionConnection,
  extensionStep,
  keysMaySubmit,
  stepRefusal,
} from "./extension-steps.ts";
import { approvedPrivateOrigin } from "./network.ts";
import { uploadPaths } from "./page/upload-paths.ts";
import type { BrowserGuard } from "./types.ts";
import { stageUpload } from "./upload-staging.ts";

export type UserBrowserId = "chrome" | "edge" | "brave" | "chromium" | "firefox";

/** What the desktop provides for the user's own browser. */
export interface UserBrowser {
  browserId?(): UserBrowserId | undefined;
  record?(input: {
    botId: string;
    runId?: string;
    browser: UserBrowserId | "unknown";
    action: string;
    domain: string;
  }): Promise<void>;
  /** The system's default browser; `other` is one Pi Bot has no name for, undefined unknown. */
  defaultBrowser?(): Promise<PersonBrowser | "other" | undefined>;
  /**
   * Which browser and extension version said hello, when one is connected: in `browser`, or
   * without it in the one Bots work in now.
   */
  connection?(browser?: PersonBrowser): ExtensionConnection | undefined;
  /** The Bot's display name, for its tab group and the "Bot at work" pill. */
  botName?(botId: string, signal?: AbortSignal): Promise<string>;
  /**
   * The extension connected before with a version that predates its new permission and could
   * not be reached now: the browser most likely disabled it until the user allows it again.
   */
  needsApproval?(): boolean;
  /**
   * The connected extension, if one said hello: the one that runs in `browser`, or without it
   * the one Bots work in now.
   */
  extension(
    browser?: PersonBrowser,
  ): { call(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> } | undefined;
  /** The system default browser is one the extension supports. */
  supported(): boolean;
  /** Starts the browser whose extension is not there: `browser` and no other, where it is given. */
  ensureConnected?(signal?: AbortSignal, browser?: PersonBrowser): Promise<boolean>;
  /** Waits (briefly) while the browser Bots work in reconnects, instead of using another one. */
  reconnected?(signal?: AbortSignal): Promise<void>;
  /** `createNavigationCheck` bound to this machine's address policy. */
  navigation(
    rules: BrowserRules,
    href: string,
    request: {
      submit: boolean;
      site(domain: string): boolean;
      allowSubmit(domain: string): boolean;
    },
  ): Promise<BrowserBlocked | undefined>;
  /**
   * The extension went away mid-run: one grey line in the topic, then the Bot browser. With a
   * reason, the extension cannot do this step (too old, or waiting for the user's approval) and
   * the model finishes it with computer use instead, or it stopped answering and the line offers
   * the user a reconnect.
   */
  fallback(
    botId: string,
    runId?: string,
    reason?: "update_required" | "needs_approval" | "not_responding" | "dialog_open",
  ): void;
  /**
   * The person took this Bot's tab over from the pill in their browser: the Bot's page actions
   * wait (`browser_takeover`) until they hand it back, as in the Bot browser.
   */
  takenOver?(botId: string): boolean;
  /** Pi Bot's own language, for the pill in the user's browser. */
  language?(): "zh" | "en";
  /** Brings the window with the Bot's tab to the front; false when no extension can. */
  reveal?(botId: string, signal?: AbortSignal): Promise<boolean>;
  /**
   * Drops the extension's connection (a wedged one answers nothing) and waits for it to say hello
   * again; `start` also starts the browser when nothing reconnects. True when one is connected.
   */
  reconnect?(signal?: AbortSignal, options?: { start?: boolean }): Promise<boolean>;
  /** The user pressed stop on the toolbar for this Bot (consumed once). */
  takeStop?(botId: string): boolean;
  status(): Promise<Omit<z.infer<typeof BrowserExtensionStatusSchema>, "preference">>;
  register(enabled: boolean, options?: { explicit?: boolean; takeOver?: boolean }): Promise<void>;
}

type Page = {
  tab: string;
  url: string;
  title: string;
  loading: boolean;
  blocked: BrowserBlocked[];
};
const ROUTED = new Set([
  "open",
  "snapshot",
  "click",
  "drag",
  "type",
  "select",
  "scroll",
  "back",
  "tabs",
  "close",
  "screenshot",
  "wait",
  "sleeping",
  "keys",
  "upload",
]);
const NAVIGATING = new Set(["open", "click", "type", "select", "back", "keys"]);
const UNCERTAIN = new Set([
  "browser_takeover",
  "browser_not_configured",
  "browser_page_not_responding",
  "browser_extension_reconnected",
  "browser_extension_not_responding",
  "browser_timeout",
]);
const unavailable = () =>
  new RpcError(RpcErrorCodes.unsupported, "browser_user_browser_unavailable");
const disconnected = (error: unknown): error is RpcError =>
  error instanceof RpcError && error.message === "browser_extension_disconnected";
const hostOf = (href: string) => {
  try {
    return new URL(href).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/**
 * Routes a Bot's page action to the user's browser when the run's rules ask for it and the
 * extension is there. The user's browser cannot be intercepted like the Bot browser's session, so
 * the same verdicts are asked up front: the address before opening it, the link before following
 * it, the form before submitting it; a page that still lands somewhere not allowed is left again.
 * Returns `undefined` to let the Bot browser handle the call.
 */
export function createExtensionRoute(user: UserBrowser, guard: BrowserGuard, logger: Logger) {
  // Stop events identify a Bot only. Latch each press on its active extension runs before
  // admitting a new one, even if the first observer is a thumbnail or a live-tab check.
  type Owner = { botId: string; run: string; active: boolean; stopped: boolean };
  const working = new Map<string, Owner>();
  const collectStop = (botId: string) => {
    if (user.takeStop?.(botId))
      for (const owner of working.values())
        if (owner.active && owner.botId === botId) owner.stopped = true;
  };
  const privateLanes = new Map<string, string>();
  // Runs that chose the user's browser with `browser_open userBrowser:true`: their later page
  // actions go to the extension even when the settings prefer the Bot browser.
  const userLanes = new Map<string, string>();
  // The browser that pages opened with `userBrowser:true` are in, where it is known: with several
  // connected, another conversation's page must not move this one's next step to its browser.
  const laneBrowsers = new Map<string, { run: string; browser: PersonBrowser }>();
  // Runs whose overlay is up, and in which of the user's browsers, so "done" goes only to those.
  const shown = new Map<string, { run: string; at: Set<PersonBrowser | undefined> }>();
  // Looked up once per Bot and kept briefly: a rename shows within a minute.
  const names = new Map<string, { name: string; at: number }>();
  const nameOf = async (botId: string) => {
    const cached = names.get(botId);
    if (cached && Date.now() - cached.at < 60_000) return cached.name;
    const name = await user
      .botName?.(botId, AbortSignal.timeout(1500))
      // Without a name the pill and tab group say "Bot"; the action itself goes on.
      .catch(() => undefined);
    if (name) {
      if (names.size >= 256) names.delete(names.keys().next().value ?? "");
      names.set(botId, { name: name.slice(0, 200), at: Date.now() });
    }
    return name?.slice(0, 200);
  };
  return async (
    method: string,
    params: Record<string, unknown>,
    rules: BrowserRules | undefined,
    signal?: AbortSignal,
  ): Promise<{ value: unknown } | undefined> => {
    const name = method.replace(/^host\.browser\./, "");
    if (name === "quiesce") {
      // The run is over: take the overlay down in the user's browser; the Bot browser still
      // quiesces as usual (undefined lets its handler run).
      const lane = JSON.stringify([params.groupId ?? null, params.botId]);
      if (working.get(lane)?.run === params.runId) working.delete(lane);
      const overlay = shown.get(lane);
      if (overlay && overlay.run === params.runId) {
        shown.delete(lane);
        for (const browser of overlay.at)
          void user
            .extension(browser)
            ?.call("agent", {
              botId: params.botId,
              ...(params.groupId ? { groupId: params.groupId } : {}),
              state: "done",
            })
            // A gone extension has no overlay left to take down.
            .catch(() => undefined);
      }
      return undefined;
    }
    if (name === "handoff") {
      // A follow-up turn in the same conversation keeps the Bot's live pages (draft, then "post
      // it"), so the browser they are in must stay the one its next turn acts on. Lanes were bound
      // to the run that opened the page; without carrying them over, the confirming click went to
      // the other browser and failed with "no such tab", and the Bot drafted and asked again.
      // A temporary read never takes the lanes; any other handoff starts clean.
      if (params.temporary === true) return undefined;
      const lane = JSON.stringify([params.groupId ?? null, params.botId]);
      const run = typeof params.runId === "string" ? params.runId : "";
      if (working.get(lane)?.run !== run) working.delete(lane);
      // A press from before belongs to earlier work; from here on it means this run, also before
      // its first page action.
      collectStop(String(params.botId));
      if (run && !working.has(lane))
        working.set(lane, { botId: String(params.botId), run, active: true, stopped: false });
      for (const lanes of [privateLanes, userLanes])
        if (lanes.has(lane)) {
          if (params.keepPages === true && run) lanes.set(lane, run);
          else lanes.delete(lane);
        }
      const kept = laneBrowsers.get(lane);
      if (kept && params.keepPages === true && run) laneBrowsers.set(lane, { ...kept, run });
      else laneBrowsers.delete(lane);
      return undefined;
    }
    if (!ROUTED.has(name) || !rules) return undefined;
    const chosen = name === "open" && params.userBrowser === true;
    if (!rules.userBrowser && !chosen && !userLanes.size) return undefined;
    // An explicit open chooses its backend. A private grant alone must not move an existing
    // public extension tab or replay its refs/forms in a different browser.
    const lane = JSON.stringify([params.groupId ?? null, params.botId]);
    const run = typeof params.runId === "string" ? params.runId : "";
    if (privateLanes.has(lane) && privateLanes.get(lane) !== run) privateLanes.delete(lane);
    if (userLanes.has(lane) && userLanes.get(lane) !== run) userLanes.delete(lane);
    if (laneBrowsers.has(lane) && laneBrowsers.get(lane)?.run !== run) laneBrowsers.delete(lane);
    const botId = String(params.botId);
    const previous = working.get(lane);
    const owner =
      previous && (!run || previous.run === run)
        ? previous
        : { botId, run, active: false, stopped: false };
    const checkStop = () => {
      collectStop(botId);
      if (owner.stopped || (run && working.get(lane) !== owner))
        throw new RpcError(RpcErrorCodes.invalidParams, "browser_user_stopped");
    };
    if (run) working.set(lane, owner);
    checkStop();
    // The person's browser this step is for; undefined is the one Bots work in now.
    let at = laneBrowsers.get(lane)?.browser;
    const toBotBrowser = () => {
      if (privateLanes.size >= 256) privateLanes.delete(privateLanes.keys().next().value ?? "");
      privateLanes.set(lane, run);
      userLanes.delete(lane);
      laneBrowsers.delete(lane);
      return undefined;
    };
    if (name === "open") {
      at = undefined;
      laneBrowsers.delete(lane);
      let botOnly = false;
      try {
        const parsed = new URL(String(params.url));
        // Only the Bot browser enforces workplace roots on file requests, including subresources.
        botOnly =
          parsed.protocol === "file:" ||
          !!browserPrivateNetworkHost(parsed.hostname) ||
          approvedPrivateOrigin(rules, parsed);
      } catch {
        /* The ordinary URL boundary reports malformed input. */
      }
      // userBrowser:false picks the Bot browser for this run's pages, like a private address does:
      // without it a Bot that gave up on a stuck page in the user's browser landed there again.
      if (botOnly || params.userBrowser === false) return toBotBrowser();
      privateLanes.delete(lane);
      if (chosen) {
        const asked = params.browser as PersonBrowser | "default" | undefined;
        const named = asked === "default" ? undefined : asked;
        const usual = await user.defaultBrowser?.();
        // Who works by typing and names none gets the browser with the extension, as before,
        // whatever the default one is. The address itself is handed to the default one.
        const wanted =
          named ?? (asked === "default" || params.handOver === true ? usual : undefined);
        const there = () => {
          if (!wanted) return !!user.extension();
          if (wanted !== "other" && user.extension(wanted)) {
            at = wanted;
            return true;
          }
          // Who started the extension is not always known. In the default browser's family it
          // is taken to be the default one, as before; for a named browser that is not enough.
          const connection = user.connection?.();
          return (
            !named &&
            !!connection &&
            !connection.exact &&
            connection.browser !== "firefox" &&
            wanted !== "firefox" &&
            wanted !== "safari" &&
            wanted !== "other"
          );
        };
        if (params.handOver === true) {
          if (!there()) await user.reconnected?.(signal);
          if (!there()) {
            const url = String(params.url);
            const blocked = await user.navigation(rules, url, {
              submit: false,
              site: (domain) => guard.site(botId, { domain, url }, rules),
              allowSubmit: (domain) => guard.submit(botId, { domain, url }, rules),
            });
            const handOver: BrowserHandOver = blocked
              ? { allowed: false, blocked }
              : {
                  allowed: true,
                  ...(wanted && wanted !== "other" ? { browser: wanted } : {}),
                  ...(!wanted || wanted === usual ? { isDefault: true as const } : {}),
                };
            return { value: { handOver } };
          }
        }
        if (!there()) {
          // Starting the browser only helps when its native host is registered (preference on),
          // and of those asked for only the default one is worth the wait.
          const usualOne = !wanted || wanted === usual;
          if (rules.userBrowser && usualOne && wanted !== "other")
            await user.ensureConnected?.(signal, wanted);
          if (!there()) {
            // Which browser waits for the permission is not known; another one is not held up.
            if (usualOne && user.needsApproval?.()) {
              user.fallback(botId, run || undefined, "needs_approval");
              throw new RpcError(RpcErrorCodes.unsupported, "browser_extension_needs_approval");
            }
            // Never the Bot browser: it has none of the user's logins, so that would be wrong.
            throw unavailable();
          }
        }
        if (userLanes.size >= 256) userLanes.delete(userLanes.keys().next().value ?? "");
        userLanes.set(lane, run);
      } else userLanes.delete(lane);
    } else if (privateLanes.get(lane) === run) return undefined;
    const inLane = userLanes.get(lane) === run;
    if (!inLane && (!rules.userBrowser || !user.supported())) return undefined;
    if (!user.extension(at)) await user.reconnected?.(signal);
    if (!user.extension(at) && !inLane && !(await user.ensureConnected?.(signal))) {
      checkStop();
      // No extension reached us: the Bot browser takes this action, and the run's topic shows the
      // install card once (the brain keeps one notice per conversation).
      user.fallback(botId, typeof params.runId === "string" ? params.runId : undefined);
      return undefined;
    }
    const connected = user.extension(at);
    if (!connected) {
      if (!inLane) return undefined;
      userLanes.delete(lane);
      throw unavailable();
    }
    const connection = () => user.connection?.(at);
    // A page that opens by the setting alone leaves no trace: its steps go where they always went.
    if (name === "open" && chosen) {
      const known = connection();
      if (known?.exact) {
        at = known.browser;
        if (laneBrowsers.size >= 256) laneBrowsers.delete(laneBrowsers.keys().next().value ?? "");
        laneBrowsers.set(lane, { run, browser: known.browser });
      }
    }
    // Extension screenshots carry no coordinate authority. Never replay a Bot gesture there.
    if (name === "drag") throw new RpcError(RpcErrorCodes.unsupported, "browser_drag_bot_only");
    const step = extensionStep(name, params, connection());
    if ("refuse" in step) {
      if (step.refuse === "update_required")
        user.fallback(botId, run || undefined, "update_required");
      throw stepRefusal(step.refuse);
    }
    owner.active = true;
    checkStop();
    // The person has the tab: the tools wait for the hand-back exactly as for the Bot browser.
    if (user.takenOver?.(botId)) throw new RpcError(RpcErrorCodes.busy, "browser_takeover");
    // Taking over, temporary reads and logins stay in the Bot browser (their own windows).
    if ("screenshotId" in params)
      throw new RpcError(RpcErrorCodes.invalidParams, "browser_click_ref_required");
    const verdict = (href: string, submit: boolean) =>
      user.navigation(rules, href, {
        submit,
        site: (domain) => guard.site(botId, { domain, url: href }, rules),
        allowSubmit: (domain) => guard.submit(botId, { domain, url: href }, rules),
      });
    // After a reconnect the retry goes to the new connection, under a shorter deadline.
    let extension = connected;
    let callSignal = signal;
    const call = async (inner: string, input: unknown) => {
      checkStop();
      try {
        return await extension.call(inner, input, callSignal);
      } catch (error) {
        if (error instanceof RpcError && error.message === "browser_user_stopped")
          owner.stopped = true;
        throw error;
      }
    };
    const overlay = shown.get(lane);
    if (
      run &&
      !(overlay?.run === run && overlay.at.has(at)) &&
      name !== "tabs" &&
      name !== "sleeping" &&
      extensionVersionAtLeast(connection()?.version, EXTENSION_AGENT_OVERLAY_VERSION)
    ) {
      if (shown.size >= 256) shown.delete(shown.keys().next().value ?? "");
      shown.set(lane, { run, at: new Set(overlay?.run === run ? [...overlay.at, at] : [at]) });
      // Shown before the first action so the person sees who is at work; a failure only costs
      // the overlay, never the action.
      const displayName = await nameOf(botId);
      // An older extension rejects parameters it does not know, so only newer ones get the language.
      const lang = extensionVersionAtLeast(connection()?.version, EXTENSION_TAKEOVER_VERSION)
        ? user.language?.()
        : undefined;
      await call("agent", {
        botId,
        ...(params.groupId ? { groupId: params.groupId } : {}),
        ...(displayName ? { botName: displayName } : {}),
        state: "working",
        ...(lang ? { lang } : {}),
      }).catch(() =>
        logger.warn(
          JSON.stringify({ module: "browser-extension", event: "overlay_failed", botId }),
        ),
      );
    }
    const record = (action: string, url: unknown) =>
      user
        .record?.({
          botId,
          ...(typeof params.runId === "string" ? { runId: params.runId } : {}),
          browser: user.browserId?.() ?? "unknown",
          action,
          domain: typeof url === "string" ? hostOf(url) : "",
        })
        .catch((error) =>
          logger.warn(
            `browser.user_browser_record_failed botId=${botId} error=${error instanceof Error ? error.name : "unknown"}`,
          ),
        );
    const current = async (): Promise<Page> => {
      const { tabs } = (await call("tabs", { botId })) as {
        tabs: { tab: string; url: string; title: string; active: boolean }[];
      };
      const tab = tabs.find((item) => item.active) ?? tabs.at(-1);
      return {
        tab: tab?.tab ?? "t1",
        url: tab?.url ?? "",
        title: tab?.title ?? "",
        loading: false,
        blocked: [],
      };
    };
    const refused = async (entry: BrowserBlocked) => {
      // The first refusal can ask for the target's run grant. After approval, require a new
      // explicit open; a click/ref or form from the extension cannot be replayed safely here.
      if (entry.kind === "private" && approvedPrivateOrigin(rules, new URL(entry.url)))
        throw new RpcError(RpcErrorCodes.unsupported, "browser_private_open_required");
      logger.info(
        JSON.stringify({ module: "browser-extension", event: "blocked", kind: entry.kind, botId }),
      );
      const page = { ...(await current()), extensionBlock: sent && acts ? "after" : "before" };
      return {
        value:
          name === "wait"
            ? { page: { ...page, blocked: [entry] }, matched: false }
            : { ...page, blocked: [entry] },
      };
    };
    // A step that got no answer in time: tell a wedged extension from a stuck page, reconnect
    // or retry where that is safe, and otherwise say plainly which of the two it was.
    const recover = async (): Promise<{ value: unknown }> => {
      const diagnosis = await diagnoseTimeout({
        name,
        botId,
        extension,
        ...(user.reconnect
          ? {
              reconnect: (bounded: AbortSignal) =>
                user.reconnect?.(bounded) ?? Promise.resolve(false),
            }
          : {}),
        ...(signal ? { signal } : {}),
      });
      let recovered = false;
      try {
        const next = diagnosis.retry ? user.extension(at) : undefined;
        if (diagnosis.retry && next) {
          extension = next;
          const deadline = AbortSignal.timeout(RETRY_MS);
          callSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
          const value = await attempt(diagnosis.retry);
          recovered = true;
          return value;
        }
      } catch (again) {
        signal?.throwIfAborted();
        if (!extensionLost(again)) throw again;
      } finally {
        logger.warn(
          JSON.stringify({
            module: "browser-extension",
            event: "step_timeout",
            method: name,
            botId,
            extensionAnswered: diagnosis.answered,
            reconnected: diagnosis.reconnected,
            retry: diagnosis.retry ?? null,
            recovered,
          }),
        );
      }
      if (!diagnosis.answered && !diagnosis.reconnected)
        user.fallback(botId, run || undefined, "not_responding");
      throw timeoutError(diagnosis);
    };
    // Once a page action may have arrived, neither recovery nor fallback may repeat it. An address
    // can be opened again.
    const acts = name !== "open";
    let sent = false;
    const attempt = async (retry?: TimeoutDiagnosis["retry"]): Promise<{ value: unknown }> => {
      if (name === "sleeping") {
        const page = await current();
        return { value: { url: page.url || null } };
      }
      if (name === "open") {
        const entry = await verdict(String(params.url), false);
        if (entry) return refused(entry);
      }
      if (name === "keys" && keysMaySubmit(params) && !params.ref)
        throw new RpcError(RpcErrorCodes.invalidParams, "browser_keys_ref_required");
      if (
        (name === "click" ||
          (name === "type" && params.submit === true) ||
          (name === "keys" && keysMaySubmit(params))) &&
        params.ref
      ) {
        const target = (await call("inspect", {
          botId,
          ref: params.ref,
          ...(params.tab ? { tab: params.tab } : {}),
          // Without it an older extension counts a click into a search box as a form submit.
          ...(name === "click" &&
          extensionVersionAtLeast(connection()?.version, EXTENSION_TRUSTED_INPUT_VERSION)
            ? { action: "click" }
            : {}),
        })) as {
          href: string | null;
          submits: boolean;
          formAction: string | null;
          pageUrl: string;
        };
        if (name === "click" && target.href) {
          const entry = await verdict(target.href, false);
          if (entry) return refused(entry);
        }
        if (target.submits && target.formAction) {
          const entry = await verdict(target.formAction, true);
          if (entry) return refused(entry);
        }
      }
      // An open whose old tab never answered (a "Leave site?" dialog, say) goes to a new tab.
      let input = retry === "new_tab" ? { ...step.input, newTab: true } : step.input;
      if (name === "upload") {
        // The same boundary as the Bot browser's upload: resolved files inside the read roots.
        const files = await uploadPaths(params.paths as string[], rules);
        if (!guard.upload(botId, { paths: files }, rules))
          throw new RpcError(RpcErrorCodes.invalidParams, "browser_upload_denied");
        input = { ...input, paths: files };
        if (extensionVersionAtLeast(connection()?.version, EXTENSION_UPLOAD_DATA_VERSION)) {
          // Chrome hands local paths to a page only when the extension may read file URLs, which
          // a store install may not by default; the contents go along so the upload works anyway.
          const lane = {
            botId,
            ...(params.groupId ? { groupId: params.groupId } : {}),
            ...(params.runId ? { runId: params.runId } : {}),
          };
          const staged = await stageUpload(
            files,
            (chunk) => call("uploadChunk", { ...lane, ...chunk }),
            callSignal,
          );
          input = { ...input, staged };
        }
      }
      const before = NAVIGATING.has(name) || step.debuggerStep ? (await current()).url : "";
      // Every debugger attach is recorded with what it was for, beside the other actions, before
      // it happens: a step the user stops in the browser was still attached.
      if (step.debuggerStep) await record(step.debuggerStep, before);
      if (step.clearFirst && params.ref) {
        // Select what the field holds as trusted input, so the text replaces it instead of being
        // added at the caret. Only a selection: a secret field is still refused by the typing.
        await record("type_select", before);
        await call("keys", {
          botId,
          ...(params.groupId ? { groupId: params.groupId } : {}),
          ...(params.runId ? { runId: params.runId } : {}),
          ...(params.tab ? { tab: params.tab } : {}),
          ref: params.ref,
          keys: ["cmd", "a"],
        });
      }
      // Every extension version takes the name on open; it titles the Bot's tab group.
      if (step.method === "open") {
        const displayName = await nameOf(botId);
        if (displayName) input = { ...(input as Record<string, unknown>), botName: displayName };
      }
      const earlier = sent;
      sent = NAVIGATING.has(name) || name === "upload" || name === "scroll" || name === "close";
      let value = await call(step.method, input).catch((error: unknown) => {
        // Refused before it was sent: the connection was gone already.
        if (
          disconnected(error) &&
          (acts ? error.code === RpcErrorCodes.unsupported : error.code !== RpcErrorCodes.closed)
        )
          sent = earlier;
        // The extension checks takeover before acting. A later tabs call has no such guarantee.
        if (error instanceof RpcError && error.message === "browser_takeover") sent = earlier;
        throw error;
      });
      if (step.method === "fill") {
        // `trusted`: the extension typed through the debugger; recorded, not returned.
        const { trusted, ...page } = value as { trusted?: boolean };
        if (trusted) await record("type_trusted", before);
        value = page;
      }
      if (!step.debuggerStep && NAVIGATING.has(name))
        await record(name, (value as { url?: unknown }).url);
      if (!NAVIGATING.has(name)) return { value };
      // A script redirect or a click the inspection could not foresee: leave a page that our
      // rules would not have let the Bot browser open, and say so like the Bot browser does.
      const page = value as Page;
      if (page?.url && hostOf(page.url) !== hostOf(before)) {
        const entry = await verdict(page.url, false);
        if (entry) {
          await call("back", { botId }).catch(() => undefined);
          return refused(entry);
        }
      }
      if (acts && page?.blocked?.length) return { value: { ...page, extensionBlock: "after" } };
      if (name === "open" && chosen && at) return { value: { ...page, browser: at } };
      return { value };
    };
    try {
      try {
        return await attempt();
      } catch (error) {
        if (!extensionTimedOut(error)) throw error;
        // Repeats only what is safe to repeat; for a click it just finds out what is stuck.
        return await recover();
      }
    } catch (error) {
      if (
        sent &&
        acts &&
        (extensionLost(error) || (error instanceof RpcError && UNCERTAIN.has(error.message)))
      )
        throw new RpcError(RpcErrorCodes.closed, "browser_action_unconfirmed");
      // A dialog in the browser (a file picker, say) holds the Bot's tabs: only the person can
      // close it, so the chat gets a line whose button brings that window forward.
      if (error instanceof RpcError && error.message === "browser_dialog_open")
        user.fallback(botId, run || undefined, "dialog_open");
      if (disconnected(error)) {
        checkStop();
        if (inLane) {
          userLanes.delete(lane);
          if (sent) throw new RpcError(RpcErrorCodes.closed, "browser_open_unconfirmed");
          throw unavailable();
        }
        user.fallback(botId, typeof params.runId === "string" ? params.runId : undefined);
        return undefined;
      }
      throw error;
    }
  };
}
