import {
  ExtensionEventSchema,
  type ExtensionMethodName,
  ExtensionMethods,
  ExtensionRequestSchema,
  ExtensionResponseSchema,
  ExtensionStopSchema,
  parseExtensionParams,
} from "@pibot/browser-contract";
import { browserScreenshotErrors } from "@pibot/browser-contract/i18n";
import { stageChunk, trustedStep } from "./trusted-steps.ts";

const GROUP_COLOR = "purple";
/** The toolbar badge while a Bot works: Chrome takes a literal colour, not a theme token. */
const BADGE_COLOR = "#9159FE";
const workingBots = new Set<string>();
/** Display names the desktop sent with open, for the popup (it otherwise knows only ids). */
const botNames = new Map<string, string>();
/** Why the native host went away, for the popup: never registered, or Pi Bot closed. */
let nativeProblem: "host_missing" | "disconnected" | undefined;
const botGroups = new Map<string, number>();
const botTabs = new Map<string, Set<number>>();
let piBotWindow: number | undefined;
const fallbackWindows = new Map<string, number>();
let nativePort: BrowserPort | undefined;
let previousWindow: number | undefined;
/**
 * Runs Pi Bot said are working here (`agent` "working" until "done"): the tab that shows the
 * overlay and the steps taken. Nothing is drawn for a Bot Pi Bot did not announce.
 */
type Overlay = {
  tabId?: number;
  step: number;
  /** Pi Bot's language for the pill; the browser's when Pi Bot does not say. */
  lang?: "zh" | "en";
  /** Since when the person has the tab (taken over from the pill); the Bot's calls wait. */
  takenOver?: number;
  /** Stop was pressed: the Bot does nothing more here, so the page is the person's again. */
  stopping?: boolean;
  /** Taken down after a failed step (a stuck page, a dialog); the next step draws it again. */
  quiet?: boolean;
};
const overlays = new Map<string, Overlay>();
/** Page actions the pill counts as a step. */
const STEPS = new Set([
  "open",
  "click",
  "type",
  "fill",
  "select",
  "scroll",
  "keys",
  "upload",
  "back",
]);

function error(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}
function botIdOf(params: Record<string, unknown>): string {
  return String(params.botId ?? error("browser_invalid_request", "botId is required"));
}
async function ensureWindow(): Promise<number> {
  let windowId = piBotWindow;
  if (windowId !== undefined) {
    try {
      const window = await chrome.windows.get(windowId);
      if (window.id !== undefined) return window.id;
    } catch {
      piBotWindow = undefined;
    }
  }
  // Chrome stops an idle service worker and this module's memory goes with it; the window the
  // Bots already work in is still there, so find it by its groups before opening another one.
  const found = await existingPiBotGroups();
  const reused = found.find((group) => group.windowId !== undefined)?.windowId;
  if (reused !== undefined) {
    piBotWindow = reused;
    return reused;
  }
  const last = await chrome.windows.getLastFocused();
  previousWindow = last.id;
  const created = await chrome.windows.create({ focused: false, type: "normal" });
  const createdId = created.id;
  if (createdId === undefined) error("browser_window_unavailable", "Pi Bot window was not created");
  windowId = createdId;
  piBotWindow = createdId;
  if (previousWindow !== undefined) await chrome.windows.update(previousWindow, { focused: true });
  return createdId;
}
/**
 * Chrome's tab ids are large; Pi Bot's protocol names a tab "t" plus at most six digits, as the
 * built-in browser does. A tab keeps its short name for this browser session.
 */
const tabRefs = new Map<number, string>();
const tabIds = new Map<string, number>();
let nextRef = 1;
function refOf(tabId: number): string {
  let ref = tabRefs.get(tabId);
  if (!ref) {
    ref = `t${nextRef++}`;
    tabRefs.set(tabId, ref);
    tabIds.set(ref, tabId);
    saveTabs();
  }
  return ref;
}
chrome.tabs.onRemoved.addListener((tabId: number) => {
  const ref = tabRefs.get(tabId);
  tabRefs.delete(tabId);
  if (ref) tabIds.delete(ref);
  for (const ids of botTabs.values()) ids.delete(tabId);
  saveTabs();
});

/**
 * Chrome stops an idle (or stuck) service worker and this module's memory goes with it. Without
 * the names the Bot's tabs were still open but unreachable ("no such tab"), the Bot reopened the
 * page and lost what it had typed or sent (a login with an SMS code), and a reused number could
 * name a different tab. Session storage keeps them for this browser session only.
 */
const SAVED_TABS = "pibot-tabs-v1";
let saving: Promise<void> = Promise.resolve();
function saveTabs() {
  const value = {
    refs: [...tabRefs],
    next: nextRef,
    bots: [...botTabs].map(([botId, ids]) => [botId, [...ids]]),
  };
  saving = saving
    .then(() => chrome.storage.session.set({ [SAVED_TABS]: value }))
    .catch(() => {
      // Only the names of tabs are lost if this fails; actions still work on fresh names.
    });
}
const tabsRestored = (async () => {
  try {
    const saved = (await chrome.storage.session.get(SAVED_TABS))[SAVED_TABS] as
      | { refs?: unknown; next?: unknown; bots?: unknown }
      | undefined;
    if (!saved || typeof saved.next !== "number" || !Array.isArray(saved.refs)) return;
    const open = new Set((await chrome.tabs.query({})).map((tab) => tab.id));
    for (const entry of saved.refs) {
      if (!Array.isArray(entry)) continue;
      const [tabId, ref] = entry;
      if (typeof tabId !== "number" || typeof ref !== "string" || !open.has(tabId)) continue;
      tabRefs.set(tabId, ref);
      tabIds.set(ref, tabId);
    }
    // Numbers are never reused within the browser session, even for tabs closed meanwhile.
    nextRef = Math.max(nextRef, saved.next);
    if (Array.isArray(saved.bots))
      for (const entry of saved.bots) {
        if (!Array.isArray(entry) || typeof entry[0] !== "string" || !Array.isArray(entry[1]))
          continue;
        const ids = new Set<number>();
        for (const id of entry[1]) if (typeof id === "number" && open.has(id)) ids.add(id);
        if (ids.size) botTabs.set(entry[0], ids);
      }
  } catch {
    // No saved names (first start, or storage unavailable): start numbering afresh.
  }
})();
/** Tab groups this extension made ("Pi Bot" or "Pi Bot · <name>", in its colour). */
async function existingPiBotGroups(windowId?: number): Promise<BrowserGroup[]> {
  if (!chrome.tabGroups) return [];
  try {
    const groups = await chrome.tabGroups.query(windowId === undefined ? {} : { windowId });
    return groups.filter(
      (group) =>
        group.color === GROUP_COLOR &&
        (group.title === "Pi Bot" || group.title?.startsWith("Pi Bot · ") === true),
    );
  } catch {
    // No group lookup: fall back to a new window, as before.
    return [];
  }
}
async function ensureGroup(
  botId: string,
  botName?: string,
): Promise<{ windowId: number; groupId: number }> {
  const group = chrome.tabs.group;
  const tabGroups = chrome.tabGroups;
  const supportsGroups = typeof group === "function" && tabGroups !== undefined;
  const windowId = supportsGroups ? await ensureWindow() : await ensureFallbackWindow(botId);
  if (!supportsGroups) {
    const tracked = botTabs.get(botId) ?? new Set<number>();
    botTabs.set(botId, tracked);
    const tabs = await chrome.tabs.query({ windowId });
    if (!tabs.some((tab) => tab.id !== undefined && tracked.has(tab.id))) {
      const tab = await chrome.tabs.create({ windowId, active: true });
      if (tab.id !== undefined) tracked.add(tab.id);
      saveTabs();
    }
    return { windowId, groupId: -1 };
  }
  const title = botName ? `Pi Bot · ${botName}` : undefined;
  const existing = botGroups.get(botId);
  if (existing !== undefined) {
    try {
      const current = await tabGroups.get(existing);
      if (title && current.title !== title) await tabGroups.update(existing, { title });
      return { windowId, groupId: existing };
    } catch {
      // The user closed the group's last tab: start a new one below.
      botGroups.delete(botId);
    }
  }
  // After a service-worker restart the Bot's group is still open under its title: reuse it.
  if (title) {
    const named = (await existingPiBotGroups(windowId)).find((group) => group.title === title);
    if (named) {
      botGroups.set(botId, named.id);
      return { windowId, groupId: named.id };
    }
  }
  const tabs = await chrome.tabs.query({ windowId });
  const free = tabs.find((tab) => tab.groupId === -1);
  const tab = free ?? (await chrome.tabs.create({ windowId, active: true }));
  if (tab.id === undefined) error("browser_tab_not_found", "Pi Bot window has no tab");
  const groupId = await group({ tabIds: [tab.id], createProperties: { windowId } });
  await tabGroups.update(groupId, {
    title: title ?? "Pi Bot",
    color: GROUP_COLOR,
    collapsed: false,
  });
  botGroups.set(botId, groupId);
  return { windowId, groupId };
}
async function ensureFallbackWindow(botId: string): Promise<number> {
  const existing = fallbackWindows.get(botId);
  if (existing !== undefined) {
    try {
      await chrome.windows.get(existing);
      return existing;
    } catch {
      fallbackWindows.delete(botId);
    }
  }
  const created = await chrome.windows.create({ focused: false, type: "normal" });
  if (created.id === undefined)
    error("browser_window_unavailable", "Pi Bot window was not created");
  fallbackWindows.set(botId, created.id);
  // The new window's own blank tab is the Bot's first tab, so no stray tab is left behind.
  const first = created.tabs?.[0]?.id;
  if (first !== undefined) {
    const tracked = botTabs.get(botId) ?? new Set<number>();
    tracked.add(first);
    botTabs.set(botId, tracked);
    saveTabs();
  }
  return created.id;
}
async function groupTabs(windowId: number, groupId: number, botId?: string) {
  if (groupId < 0) {
    const ids = botId ? botTabs.get(botId) : undefined;
    return (await chrome.tabs.query({ windowId })).filter(
      (tab) => tab.id !== undefined && ids?.has(tab.id),
    );
  }
  return (await chrome.tabs.query({ windowId })).filter((tab) => tab.groupId === groupId);
}
async function selectTab(
  botId: string,
  botName: string | undefined,
  tabRef?: string,
): Promise<{ windowId: number; groupId: number; tab: BrowserTab }> {
  const { windowId, groupId } = await ensureGroup(botId, botName);
  const tabs = await groupTabs(windowId, groupId, botId);
  if (tabRef) {
    const tab = tabs.find((candidate) => candidate.id === tabIds.get(tabRef));
    if (!tab || tab.id === undefined) error("browser_tab_not_found", "Bot tab was not found");
    await chrome.tabs.update(tab.id, { active: true });
    return { windowId, groupId, tab };
  }
  const tab = tabs.find((candidate) => candidate.active) ?? tabs.at(-1);
  if (!tab || tab.id === undefined) error("browser_tab_not_found", "No Bot tab is open");
  return { windowId, groupId, tab };
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** `work`, or a coded error once it takes longer than `ms` (the work itself goes on). */
function withDeadline<T>(work: Promise<T>, ms: number, code: string, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(message), { code })), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
const NOT_ANSWERING = "browser_page_not_responding";
/**
 * Chrome refuses tab changes while a dialog holds a window (a file picker, say) and reports it
 * only in words: "Tabs cannot be edited right now (user may be dragging a tab)".
 */
const TABS_LOCKED = /tabs cannot be edited right now|user may be dragging a tab/i;
const NOT_ANSWERING_MESSAGE = "The page did not answer in time";
/** Page steps that must not reach a page twice. */
const ACTING = new Set(["click", "type", "paste", "submit", "select", "keys", "setFiles", "back"]);
/** Chrome's words when no page script was there to take the message. */
const NOT_DELIVERED = /could not establish connection|receiving end does not exist/i;
const codeOf = (caught: unknown) => (caught as { code?: unknown } | undefined)?.code;
/** A page that answers nothing in this long is reported, well before Pi Bot gives up waiting. */
const PAGE_ANSWER_MS = 15_000;
/** An open returns once the new page can be read, at the latest after this (loading: true). */
const OPEN_READY_MS = 12_000;
/** A navigation that has not even started by then is held up by the old page. */
const OPEN_START_MS = 5_000;

type PageDocument = { state: string; origin: number };
/**
 * The tab's current document: how far it has loaded, and which document it is (its time
 * origin). Undefined for pages scripts cannot reach and for a page behind a dialog.
 */
async function documentOf(tabId: number): Promise<PageDocument | undefined> {
  try {
    const [first] = await withDeadline(
      chrome.scripting.executeScript({
        target: { tabId },
        func: () => [document.readyState, performance.timeOrigin],
        injectImmediately: true,
      }),
      1_500,
      NOT_ANSWERING,
      NOT_ANSWERING_MESSAGE,
    );
    const value = first?.result;
    return Array.isArray(value) ? { state: String(value[0]), origin: Number(value[1]) } : undefined;
  } catch {
    // Browser pages, the web store or a blocked page: the tab's own status decides instead.
    return undefined;
  }
}
/**
 * Resolves once the tab's page can be read (its document is past "loading"), or after `ms`.
 * The tab's "complete" also waits for every frame and image, which ad-heavy pages keep
 * restarting, and waiting for it is what used to run a step past Pi Bot's deadline.
 */
async function readable(tabId: number, ms = 8_000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete" && !tab.pendingUrl) return;
    // While a navigation has not committed, the document that answers is the one going away.
    if (!tab.pendingUrl && ((await documentOf(tabId))?.state ?? "loading") !== "loading") return;
    if (Date.now() >= deadline) return;
    await pause(200);
  }
}
/** The tab once its page can be read, or after `ms` (a page that never settles still answers). */
async function settled(tabId: number, ms = 10_000): Promise<BrowserTab> {
  await readable(tabId, ms);
  return chrome.tabs.get(tabId);
}
/**
 * Waits until the address `open` asked for is the readable page. A navigation that never even
 * starts is held up by the old page (a "Leave site?" dialog after typing into it): the address
 * then opens in a new tab of the Bot's group instead of the old page being reported as opened.
 */
async function opened(
  tabId: number,
  previous: { url?: string; document?: PageDocument } | undefined,
): Promise<"opened" | "held"> {
  const started = Date.now();
  let moved = previous === undefined;
  const listener = (id: number, change: { status?: string; url?: string }) => {
    if (id === tabId && (change.status === "loading" || change.url !== undefined)) moved = true;
  };
  chrome.tabs.onUpdated.addListener(listener);
  try {
    for (;;) {
      const tab = await chrome.tabs.get(tabId);
      if (!moved && (tab.status === "loading" || tab.pendingUrl || tab.url !== previous?.url))
        moved = true;
      const elapsed = Date.now() - started;
      if (!moved) {
        if (elapsed >= OPEN_START_MS) return "held";
      } else {
        if (tab.status === "complete" && !tab.pendingUrl) return "opened";
        if (!tab.pendingUrl) {
          const current = await documentOf(tabId);
          if (
            current &&
            current.state !== "loading" &&
            current.origin !== previous?.document?.origin
          )
            return "opened";
        }
        if (elapsed >= OPEN_READY_MS) return "opened";
      }
      await pause(200);
    }
  } finally {
    chrome.tabs.onUpdated.removeListener(listener);
  }
}
async function pageOf(tabId: number) {
  const tab = await chrome.tabs.get(tabId);
  return {
    tab: refOf(tabId),
    url: tab.url ?? "",
    title: (tab.title ?? "").slice(0, 1000),
    loading: tab.status === "loading",
    blocked: [],
  };
}
async function callContent(
  tabId: number,
  method: string,
  params: Record<string, unknown>,
  answerMs = PAGE_ANSWER_MS,
): Promise<Record<string, unknown>> {
  await readable(tabId);
  // A page whose script is stuck (or behind a dialog) never answers; say so instead of waiting.
  const send = () =>
    withDeadline(
      chrome.tabs.sendMessage(tabId, { method, ...params }),
      answerMs,
      NOT_ANSWERING,
      NOT_ANSWERING_MESSAGE,
    );
  let reply: unknown;
  try {
    reply = await send();
  } catch (caught) {
    if (codeOf(caught) === NOT_ANSWERING) throw caught;
    // The page had the step and only its answer was lost: a second click could send twice.
    if (ACTING.has(method) && !NOT_DELIVERED.test(String((caught as Error)?.message ?? caught)))
      error(NOT_ANSWERING, NOT_ANSWERING_MESSAGE);
    // Tabs that existed before the extension (or were restored) have no content script yet.
    try {
      // Right away: a page that keeps loading would otherwise hold the injection back.
      await withDeadline(
        chrome.scripting.executeScript({
          target: { tabId },
          files: ["content.js"],
          injectImmediately: true,
        }),
        5_000,
        NOT_ANSWERING,
        NOT_ANSWERING_MESSAGE,
      );
      reply = await send();
    } catch (again) {
      if (codeOf(again) === NOT_ANSWERING) throw again;
      // Firefox keeps an MV3 extension's site access off until the user allows it (popup).
      if (!(await siteAccess()))
        error(
          "browser_site_access_needed",
          "Allow Pi Bot to access websites from its toolbar button",
        );
      error("browser_page_unavailable", "This page cannot be read (browser or store page)");
    }
  }
  const value = (reply ?? {}) as Record<string, unknown>;
  const failure = value.error as { code?: string; message?: string } | undefined;
  if (failure)
    error(failure.code ?? "browser_internal", failure.message ?? "Page operation failed");
  return value;
}
async function snapshotOf(tabId: number, maxChars = 100_000) {
  const content = await callContent(tabId, "snapshot", {});
  const text = String(content.text ?? "");
  return {
    page: await pageOf(tabId),
    tree: String(content.tree ?? "").slice(0, 200_000),
    text: text.slice(0, maxChars),
    truncated: text.length > maxChars,
    refs: Number(content.refs ?? 0),
  };
}
async function handle(method: string, raw: unknown): Promise<unknown> {
  await tabsRestored;
  if (method === "stop") {
    const params = ExtensionStopSchema.parse(raw);
    // A slow badge or overlay update must not delay Stop into the next run.
    emit({ event: "stop", payload: params });
    workingBots.delete(params.botId);
    const shown = overlays.get(params.botId);
    if (shown) shown.stopping = true;
    if (!workingBots.size) await chrome.action.setBadgeText({ text: "" });
    if (shown && overlays.get(params.botId) === shown) {
      await endTakeover(params.botId);
      if (shown.tabId !== undefined && !shown.quiet)
        await drawIn(shown.tabId, overlayState(params.botId, shown));
    }
    return null;
  }
  if (!Object.hasOwn(ExtensionMethods, method))
    error("browser_invalid_method", "Unsupported browser method");
  const name = method as ExtensionMethodName;
  const params = parseExtensionParams(name, raw) as Record<string, unknown>;
  const botId = botIdOf(params);
  const botName = typeof params.botName === "string" ? params.botName : undefined;
  if (botName) botNames.set(botId, botName);
  if (name === "agent") {
    const lang = params.lang === "zh" || params.lang === "en" ? params.lang : undefined;
    await agentState(botId, params.state === "working", lang);
    return null;
  }
  if (name === "reveal") return reveal(botId);
  if (name === "uploadChunk") {
    stageChunk(params);
    return null;
  }
  // The person has this Bot's tab: nothing of the Bot's happens there until they hand it back.
  if (overlays.get(botId)?.takenOver !== undefined)
    error("browser_takeover", "The person took this tab over; wait until they hand it back");
  workingBots.add(botId);
  await chrome.action.setBadgeText({ text: "•" });
  await chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
  const selected = await selectTab(botId, botName, params.tab as string | undefined);
  const tabId = selected.tab.id ?? error("browser_tab_not_found", "Bot tab was not found");
  await overlayOn(botId, tabId, STEPS.has(name));
  // Only ever the Bot's own tab from its group: the debugger never touches the user's tabs.
  const trusted = trustedStep({ callContent, pageOf, settled, typing }, name, tabId, params);
  if (trusted) return trusted;
  if (name === "open") {
    const url = String(params.url);
    const newTab = async () => {
      const created = await chrome.tabs.create({ windowId: selected.windowId, url, active: true });
      const id = created.id ?? error("browser_tab_not_found", "Tab was not created");
      // Without tab groups (groupId -1) the Bot's tabs are tracked per Bot instead.
      if (selected.groupId >= 0 && chrome.tabs.group)
        await chrome.tabs.group({ tabIds: [id], groupId: selected.groupId });
      else {
        botTabs.get(botId)?.add(id);
        saveTabs();
      }
      await opened(id, undefined);
      return id;
    };
    if (params.newTab) return pageOf(await newTab());
    const previous = { url: (await chrome.tabs.get(tabId)).url, document: await documentOf(tabId) };
    await chrome.tabs.update(tabId, { url, active: true });
    if ((await opened(tabId, previous)) === "opened") return pageOf(tabId);
    return pageOf(await newTab());
  }
  if (name === "snapshot") return snapshotOf(tabId, Number(params.maxChars ?? 100_000));
  if (name === "tabs" || name === "close") {
    if (name === "close") await chrome.tabs.remove(tabIds.get(String(params.tab)) ?? tabId);
    const tabs = await groupTabs(selected.windowId, selected.groupId, botId);
    return {
      tabs: tabs
        .filter((tab) => tab.id !== undefined)
        .slice(0, 16)
        .map((tab) => ({
          tab: refOf(tab.id as number),
          title: (tab.title ?? "").slice(0, 1000),
          url: tab.url ?? "",
          active: !!tab.active,
        })),
    };
  }
  if (name === "screenshot") {
    await chrome.tabs.update(tabId, { active: true });
    const active = await chrome.tabs.query({ windowId: selected.windowId, active: true });
    if (active[0]?.id !== tabId)
      error(
        "browser_screenshot_tab_inactive",
        browserScreenshotErrors.en.browser_screenshot_tab_inactive,
      );
    const window = await chrome.windows.get(selected.windowId);
    // A minimized window paints nothing: restore it without focus, give it a frame, then capture.
    if (window.state === "minimized") {
      await chrome.windows.update(selected.windowId, { state: "normal", focused: false });
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    // The overlay is the person's, not the page's: the Bot never sees it in a screenshot.
    const data = await withoutOverlay(tabId, () => captureVisibleTab(selected.windowId, tabId));
    const size = jpegSize(Uint8Array.from(atob(data), (character) => character.charCodeAt(0)));
    if (!size) error("browser_screenshot_unavailable", "The screenshot could not be read");
    return { image: { type: "image", data, mimeType: "image/jpeg" }, ...size };
  }
  if (name === "back") {
    const before = (await chrome.tabs.get(tabId)).url;
    try {
      await chrome.tabs.goBack(tabId);
    } catch {
      // Chrome skips entries an extension navigated to without a user gesture; the page's own
      // history still has them.
      await callContent(tabId, "back", {});
    }
    for (let waited = 0; waited < 5000; waited += 100) {
      if ((await chrome.tabs.get(tabId)).url !== before) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await settled(tabId);
    return pageOf(tabId);
  }
  if (name === "inspect") return callContent(tabId, "inspect", params);
  const content = await callContent(
    tabId,
    name,
    params,
    // A wait answers when its own time is up; the page gets a margin on top.
    name === "wait" ? Number(params.timeoutMs ?? 5_000) + 5_000 : PAGE_ANSWER_MS,
  );
  if (name === "wait") return { page: await pageOf(tabId), matched: content.matched === true };
  return pageOf(tabId);
}

const MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND = 2;
let captureTimes: number[] = [];
async function captureVisibleTab(windowId: number, tabId: number): Promise<string> {
  const now = Date.now();
  captureTimes = captureTimes.filter((time) => now - time < 1000);
  if (captureTimes.length >= MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND)
    await new Promise((resolve) => setTimeout(resolve, 1000 - (now - (captureTimes[0] ?? now))));
  captureTimes = captureTimes.filter((time) => Date.now() - time < 1000);
  for (let attempt = 0; attempt < 2; attempt++) {
    captureTimes.push(Date.now());
    try {
      return (
        await chrome.tabs.captureVisibleTab(windowId, { format: "jpeg", quality: 75 })
      ).replace(/^data:image\/jpeg;base64,/, "");
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      const lower = message.toLowerCase();
      if (
        /^(?:chrome|edge|about|moz-extension|chrome-extension):|chrome\.google\.com\/webstore|chromewebstore\.google\.com|microsoftedge\.microsoft\.com\/addons|addons\.mozilla\.org|\.pdf(?:$|[?#])/.test(
          (await chrome.tabs.get(tabId)).url ?? "",
        )
      )
        error(
          "browser_screenshot_restricted",
          browserScreenshotErrors.en.browser_screenshot_restricted,
        );
      if (/rate|quota|throttle|max.*second/.test(lower) && attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      if (/visible|obscur|focus|window/.test(lower))
        error(
          "browser_screenshot_window_obscured",
          browserScreenshotErrors.en.browser_screenshot_window_obscured,
        );
      error(
        "browser_screenshot_unavailable",
        browserScreenshotErrors.en.browser_screenshot_unavailable,
      );
    }
  }
  error(
    "browser_screenshot_unavailable",
    browserScreenshotErrors.en.browser_screenshot_unavailable,
  );
}
/** Width and height from a JPEG's start-of-frame marker, without decoding the image. */
function jpegSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const at = (index: number) => bytes[index] ?? 0;
  if (at(0) !== 0xff || at(1) !== 0xd8) return undefined;
  for (let offset = 2; offset + 9 < bytes.length; ) {
    if (at(offset) !== 0xff) return undefined;
    const marker = at(offset + 1);
    if (marker === 0xff) {
      offset++;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = (at(offset + 2) << 8) + at(offset + 3);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return {
        height: (at(offset + 5) << 8) + at(offset + 6),
        width: (at(offset + 7) << 8) + at(offset + 8),
      };
    if (marker === 0xda || length < 2) return undefined;
    offset += 2 + length;
  }
  return undefined;
}
function emit(event: unknown) {
  const parsed = ExtensionEventSchema.safeParse(event);
  if (parsed.success) {
    try {
      connectNative().postMessage(parsed.data);
    } catch {
      /* disconnect is reported by the next request */
    }
  }
}
function connectNative(): BrowserPort {
  if (nativePort) return nativePort;
  nativePort = chrome.runtime.connectNative("com.pibot.browser");
  const openedAt = Date.now();
  nativePort.onMessage.addListener((message: unknown) => {
    void receive(message);
  });
  nativePort.onDisconnect.addListener(() => {
    // Reading lastError here is what keeps Chrome from logging it as unchecked.
    const message = chrome.runtime.lastError?.message ?? "";
    nativeProblem =
      /not found|not registered|forbidden|no such native application|attempt to postmessage/i.test(
        message,
      )
        ? "host_missing"
        : "disconnected";
    nativePort = undefined;
    // Without Pi Bot no Bot works here: no page keeps a shield (or a takeover) for one.
    for (const shown of overlays.values())
      if (shown.tabId !== undefined) void drawIn(shown.tabId, { on: false });
    overlays.clear();
    // A connection that held means Pi Bot itself restarted: come back quickly.
    if (Date.now() - openedAt > 10_000) reconnectDelay = 2_000;
    scheduleReconnect();
  });
  nativeProblem = undefined;
  return nativePort;
}
/**
 * The longest one request may take before it is answered as "the page did not answer": inside
 * Pi Bot's own deadline for that method, so Pi Bot hears what happened instead of a timeout.
 */
function answerWithin(method: string, params: unknown): number {
  const asked = Number((params as { timeoutMs?: unknown } | undefined)?.timeoutMs);
  if (method === "wait" || method === "waitRequest")
    return Math.min(40_000, (Number.isFinite(asked) ? asked : 10_000) + 15_000);
  if (method === "fill") return 40_000;
  return 22_000;
}
async function receive(message: unknown) {
  const parsed = ExtensionRequestSchema.safeParse(message);
  if (!parsed.success) return;
  try {
    const result = await withDeadline(
      handle(parsed.data.method, parsed.data.params).finally(() =>
        // A piece of an upload is not a page action; redrawing per piece only slows it down.
        parsed.data.method === "uploadChunk" ? undefined : overlayAfter(parsed.data.params),
      ),
      answerWithin(parsed.data.method, parsed.data.params),
      NOT_ANSWERING,
      NOT_ANSWERING_MESSAGE,
    );
    connectNative().postMessage(ExtensionResponseSchema.parse({ id: parsed.data.id, result }));
  } catch (caught) {
    const failure = caught as { code?: unknown; message?: unknown };
    const message = typeof failure.message === "string" ? failure.message : "";
    const code =
      typeof failure.code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(failure.code)
        ? failure.code
        : TABS_LOCKED.test(message)
          ? "browser_dialog_open"
          : "browser_internal";
    // A page that is stuck or held by a dialog keeps no shield: the person may need it now.
    if (code === NOT_ANSWERING || code === "browser_dialog_open" || code === "browser_internal")
      await quietOverlay(parsed.data.params);
    try {
      // Pi Bot drops a reply over these limits, and the step then only timed out there.
      connectNative().postMessage({
        id: parsed.data.id,
        error: {
          code,
          message: (code === "browser_dialog_open"
            ? "A dialog in the browser (such as a file picker) holds the Bot's tabs"
            : message || "Browser operation failed"
          ).slice(0, 1000),
        },
      });
    } catch {
      // The port closed meanwhile: Pi Bot already failed the call as disconnected.
    }
  }
}
/**
 * Pi Bot can only reach the extension over a connection the extension opens, so it keeps one:
 * at browser start, whenever the worker starts, and again after every disconnect (Pi Bot
 * restarted or quit), backing off to a minute, or five minutes while Pi Bot is not installed.
 * An alarm retries too, because Chrome stops an idle worker and its timers with it.
 */
let reconnectDelay = 2_000;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
function connect() {
  if (nativePort) return;
  try {
    emit({ event: "hello", payload: { version: __PIBOT_VERSION__, browser: __PIBOT_BROWSER__ } });
  } catch {
    // A failed start reports through onDisconnect, which schedules the next try.
  }
}
function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  const delay = nativeProblem === "host_missing" ? 300_000 : reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, 60_000);
  reconnectTimer = setTimeout(connect, delay);
}
chrome.runtime.onInstalled.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
void chrome.alarms.create("pibot-reconnect", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "pibot-reconnect") connect();
});
connect();
chrome.runtime.onMessage.addListener(
  (
    message: unknown,
    sender: { id?: string; tab?: BrowserTab },
    sendResponse: (value: unknown) => void,
  ) => {
    if (
      typeof message === "object" &&
      message !== null &&
      "type" in message &&
      (message.type === "working" || message.type === "retry_connection")
    ) {
      if (sender.id !== chrome.runtime.id || sender.tab) return false;
      void popupState(message.type === "retry_connection").then(sendResponse);
      return true;
    }
    if (sender.id !== chrome.runtime.id) return false;
    const kind =
      typeof message === "object" && message !== null && "type" in message
        ? String(message.type)
        : "";
    // Only the tab showing that Bot's overlay speaks for it, the same as for Stop.
    const ownTab = (botId: string) => {
      const shown = overlays.get(botId);
      return shown !== undefined && sender.tab?.id !== undefined && shown.tabId === sender.tab.id
        ? shown
        : undefined;
    };
    if (kind === "overlay_alive") {
      const botId = String((message as { botId?: unknown }).botId);
      const shown = ownTab(botId);
      sendResponse({ alive: nativePort !== undefined && shown !== undefined && !shown.quiet });
      return false;
    }
    if (kind === "agent_takeover") {
      const botId = String((message as { botId?: unknown }).botId);
      const on = (message as { on?: unknown }).on === true;
      if (!ownTab(botId) || ownTab(botId)?.stopping) {
        sendResponse({ ok: false });
        return false;
      }
      void takeover(botId, on).then(() => sendResponse({ ok: true }));
      return true;
    }
    if (
      typeof message === "object" &&
      message !== null &&
      "type" in message &&
      message.type === "agent_stop"
    ) {
      // Only the tab showing that Bot's overlay can stop it, the same as the toolbar's Stop.
      const botId = "botId" in message ? String(message.botId) : "";
      const shown = overlays.get(botId);
      if (shown && sender.tab?.id !== undefined && shown.tabId === sender.tab.id)
        void handle("stop", { botId }).then(() => sendResponse({ ok: true }));
      else sendResponse({ ok: false });
      return true;
    }
    void receive(message).then(() => sendResponse({ ok: true }));
    return true;
  },
);

const ALL_SITES = { origins: ["<all_urls>"] };
/** Chrome grants declared site access at install; Firefox leaves it to the user. */
async function siteAccess() {
  try {
    return await chrome.permissions.contains(ALL_SITES);
  } catch {
    // An engine without the permissions API grants what the manifest declares.
    return true;
  }
}

/** What the toolbar popup shows: the connection to Pi Bot and the Bots working here. */
async function popupState(retry: boolean) {
  if (retry) {
    clearTimeout(reconnectTimer);
    reconnectDelay = 2_000;
  }
  if (!nativePort) {
    try {
      emit({ event: "hello", payload: { version: __PIBOT_VERSION__, browser: __PIBOT_BROWSER__ } });
    } catch {
      // A missing host is reported through onDisconnect, read below.
    }
    // A host that is not registered disconnects right away; give it a moment to say so.
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return {
    type: "working",
    connected: nativePort !== undefined,
    siteAccess: await siteAccess(),
    problem: nativePort ? undefined : (nativeProblem ?? "disconnected"),
    bots: [...workingBots].map((id) => ({ id, name: botNames.get(id) ?? null })),
  };
}

/** Tells one tab's page what to draw; a page without the content script draws nothing. */
async function drawIn(tabId: number, overlay: Record<string, unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // The overlay is decoration: a page that does not answer must never hold up the Bot's step.
    await Promise.race([
      chrome.tabs.sendMessage(tabId, { method: "overlay", ...overlay }),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 1000);
      }),
    ]);
  } catch {
    // A browser page or one still loading has no listener: the next action draws again.
  } finally {
    clearTimeout(timer);
  }
}
async function agentState(botId: string, working: boolean, lang?: "zh" | "en") {
  const shown = overlays.get(botId);
  if (working) {
    if (!shown) overlays.set(botId, { step: 0, ...(lang ? { lang } : {}) });
    else if (lang) shown.lang = lang;
    return;
  }
  // The run is over: a takeover ends with it, and the person keeps the page.
  await endTakeover(botId);
  overlays.delete(botId);
  workingBots.delete(botId);
  if (!workingBots.size) await chrome.action.setBadgeText({ text: "" });
  if (shown?.tabId !== undefined) await drawIn(shown.tabId, { on: false });
}
function overlayState(botId: string, shown: Overlay) {
  return {
    on: true,
    botId,
    botName: botNames.get(botId) ?? "",
    step: shown.step,
    ...(shown.lang ? { lang: shown.lang } : {}),
    ...(shown.takenOver !== undefined ? { takenOver: true } : {}),
    ...(shown.stopping ? { stopping: true } : {}),
  };
}
/** Moves the overlay to the tab the Bot acts in and counts the step. */
async function overlayOn(botId: string, tabId: number, counted: boolean) {
  const shown = overlays.get(botId);
  if (!shown) return;
  if (shown.tabId !== undefined && shown.tabId !== tabId) await drawIn(shown.tabId, { on: false });
  shown.tabId = tabId;
  shown.quiet = false;
  if (counted) shown.step++;
  await drawIn(tabId, overlayState(botId, shown));
}
/** After a failed step: the overlay and its shield come down until the Bot's next step. */
async function quietOverlay(raw: unknown) {
  const botId =
    typeof raw === "object" && raw !== null && "botId" in raw ? String(raw.botId) : undefined;
  const shown = botId ? overlays.get(botId) : undefined;
  if (!shown || shown.tabId === undefined || shown.quiet) return;
  shown.quiet = true;
  await drawIn(shown.tabId, { on: false });
}
/** The hostname of a tab, for the takeover record (never the full address). */
async function domainOf(tabId: number | undefined): Promise<{ domain?: string }> {
  if (tabId === undefined) return {};
  try {
    const host = new URL((await chrome.tabs.get(tabId)).url ?? "").hostname;
    return host ? { domain: host.slice(0, 253) } : {};
  } catch {
    // The tab closed or shows no web address: the record keeps the duration alone.
    return {};
  }
}
/** The person takes the Bot's tab over from the pill (`on`) or hands it back. */
async function takeover(botId: string, on: boolean) {
  const shown = overlays.get(botId);
  if (!shown) return;
  if (on && shown.takenOver === undefined) {
    shown.takenOver = Date.now();
    emit({ event: "takeover", payload: { botId, on: true } });
  } else if (!on) await endTakeover(botId);
  if (shown.tabId !== undefined) await drawIn(shown.tabId, overlayState(botId, shown));
}
/** A takeover ends (hand-back, Stop, the run's end); Pi Bot records it with its site. */
async function endTakeover(botId: string) {
  const shown = overlays.get(botId);
  if (shown?.takenOver === undefined) return;
  shown.takenOver = undefined;
  emit({ event: "takeover", payload: { botId, on: false, ...(await domainOf(shown.tabId)) } });
}
/** Brings the window with the Bot's tab forward, so the person sees what holds it. */
async function reveal(botId: string) {
  // A tab or group that is gone only means looking further: the Bot's window, then any of its.
  let windowId: number | undefined;
  const tabId = overlays.get(botId)?.tabId ?? [...(botTabs.get(botId) ?? [])][0];
  if (tabId !== undefined)
    windowId = (await chrome.tabs.get(tabId).catch(() => undefined))?.windowId;
  const groupId = botGroups.get(botId);
  if (windowId === undefined && groupId !== undefined && chrome.tabGroups)
    windowId = (await chrome.tabGroups.get(groupId).catch(() => undefined))?.windowId;
  windowId ??= fallbackWindows.get(botId) ?? piBotWindow;
  if (windowId === undefined) error("browser_tab_not_found", "The Bot has no window open");
  await chrome.windows.update(windowId, { focused: true, drawAttention: true });
  return null;
}
/** After a navigation the new page starts without the overlay: draw it again. */
async function overlayAfter(raw: unknown) {
  const botId =
    typeof raw === "object" && raw !== null && "botId" in raw ? String(raw.botId) : undefined;
  const shown = botId ? overlays.get(botId) : undefined;
  if (!botId || shown?.tabId === undefined || shown.quiet) return;
  // An action that opened a new tab moved the Bot there.
  const active = await chrome.tabs.get(shown.tabId).catch(() => undefined);
  if (!active) return;
  await drawIn(shown.tabId, overlayState(botId, shown));
}
/** The Bot types through the debugger now (`on`): the page's shield lets those keys through. */
async function typing(tabId: number, on: boolean) {
  await drawIn(tabId, { input: on });
}
async function withoutOverlay<T>(tabId: number, capture: () => Promise<T>): Promise<T> {
  // The page answers once the hidden overlay has been painted away.
  await drawIn(tabId, { hidden: true });
  try {
    return await capture();
  } finally {
    await drawIn(tabId, { hidden: false });
  }
}
