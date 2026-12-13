import { EventEmitter } from "node:events";
import { RpcError, RpcErrorCodes } from "@pibot/browser-contract/full";
import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  HostEvent,
  Rectangle,
  WebContents,
} from "../platform.ts";
import type { CdpConnection } from "./cdp-connection.ts";

export interface TargetBinding {
  conn: CdpConnection;
  sessionId: string;
  targetId: string;
}

/** What a window asks of the session that owns its browser process. */
export interface WindowOwner {
  /** Runs the session's request rules for a load the network layer never sees (non-HTTP schemes). */
  checkLoad(url: string, contentsId: number): Promise<boolean>;
  acceptLanguages(): string;
  closed(window: HeadlessWindow): void;
}

type OpenHandler = Parameters<WebContents["setWindowOpenHandler"]>[0];
// Domains only the session itself may drive: interception, targets and the process.
const RESERVED = /^(?:Fetch|Target|Browser|SystemInfo|Tethering)\./;
let nextContentsId = 1;

function hostEvent(): HostEvent & { prevented: boolean } {
  const event = {
    prevented: false,
    preventDefault() {
      event.prevented = true;
    },
  };
  return event;
}

/**
 * Electron's webContents, as far as the Bot browser uses it, over one page target. Methods
 * the host calls synchronously (URL, title, loading) read state kept from protocol events.
 */
export class HeadlessContents extends EventEmitter {
  readonly id = nextContentsId++;
  private binding?: TargetBinding;
  private readonly ready: Promise<TargetBinding>;
  private bound!: (binding: TargetBinding) => void;
  private failed!: (error: unknown) => void;
  private destroyed = false;
  private url = "";
  private title = "";
  private loading = false;
  private userAgent = "";
  private history = { index: 0, entries: [] as { id: number }[] };
  private openHandler?: OpenHandler;
  /** Page-initiated main-frame addresses will-navigate refused; their request is aborted. */
  private readonly denied = new Set<string>();
  private loadWaiters = new Set<() => void>();
  private readonly debugListeners = new Set<
    (event: unknown, method: string, params: Record<string, unknown>) => void
  >();
  private readonly detachListeners = new Set<() => void>();
  private debuggerAttached = false;

  constructor(private readonly owner: WindowOwner) {
    super();
    this.setMaxListeners(50);
    this.ready = new Promise((resolve, reject) => {
      this.bound = resolve;
      this.failed = reject;
    });
    // A window destroyed before its target existed has nobody waiting on it.
    this.ready.catch(() => {});
  }

  get targetId() {
    return this.binding?.targetId;
  }
  get sessionId() {
    return this.binding?.sessionId;
  }

  bind(binding: TargetBinding, initialUrl = "about:blank") {
    this.binding = binding;
    this.url = initialUrl;
    this.bound(binding);
  }
  fail(error: unknown) {
    this.failed(error);
  }

  readonly debugger = {
    attach: (_version: string) => {
      if (this.destroyed) throw new Error("Target closed");
      this.debuggerAttached = true;
    },
    detach: () => {
      this.debuggerAttached = false;
      for (const listener of [...this.detachListeners]) listener();
    },
    isAttached: () => this.debuggerAttached && !this.destroyed,
    sendCommand: async (method: string, params?: Record<string, unknown>) => {
      // The tab's own protocol use never reaches interception or other targets.
      if (RESERVED.test(method)) throw new Error("method_not_allowed");
      const { conn, sessionId } = await this.ready;
      if (this.destroyed) throw new Error("Target closed");
      return conn.send(method, params ?? {}, sessionId, 60_000);
    },
    on: (event: "message" | "detach", listener: (...args: never[]) => void) => {
      if (event === "message")
        this.debugListeners.add(
          listener as (event: unknown, method: string, params: Record<string, unknown>) => void,
        );
      else this.detachListeners.add(listener as () => void);
      return this.debugger;
    },
    off: (event: "message" | "detach", listener: (...args: never[]) => void) => {
      if (event === "message") this.debugListeners.delete(listener as never);
      else this.detachListeners.delete(listener as never);
      return this.debugger;
    },
  } as WebContents["debugger"];

  /** Protocol events of this page's session, from the session dispatcher. */
  event(method: string, params: Record<string, unknown>) {
    const frame = params.frame as { parentId?: string; url?: string; unreachableUrl?: string };
    const main = (frameId: unknown) => frameId === this.binding?.targetId;
    switch (method) {
      case "Page.frameNavigated":
        if (!frame?.parentId) {
          this.url = String(frame?.unreachableUrl ?? frame?.url ?? "");
          this.title = "";
          void this.refreshHistory();
          // A page restored from the back/forward cache fires no load events to read it later.
          if (params.type === "BackForwardCacheRestore") void this.refreshTitle();
        }
        break;
      case "Page.navigatedWithinDocument":
        if (main(params.frameId)) {
          this.url = String(params.url ?? this.url);
          void this.refreshHistory();
        }
        break;
      case "Page.frameStartedLoading":
        if (main(params.frameId)) this.loading = true;
        break;
      case "Page.frameStoppedLoading":
        if (main(params.frameId)) {
          this.loading = false;
          this.settleLoads();
        }
        break;
      case "Page.domContentEventFired":
        this.emit("dom-ready");
        void this.refreshTitle();
        break;
      case "Page.loadEventFired":
        this.settleLoads();
        void this.refreshTitle();
        break;
      case "Page.frameRequestedNavigation":
        if (
          main(params.frameId) &&
          params.disposition === "currentTab" &&
          params.reason !== "reload"
        )
          this.willNavigate(String(params.url ?? ""));
        break;
      case "Inspector.targetCrashed":
        this.emit("render-process-gone");
        break;
    }
    if (!this.debuggerAttached) return;
    for (const listener of [...this.debugListeners]) listener(undefined, method, params);
  }

  /** Electron's will-navigate: a refusal keeps the current document (the request is aborted). */
  willNavigate(url: string) {
    const event = Object.assign(hostEvent(), { url, isMainFrame: true, isSameDocument: false });
    this.emit("will-navigate", event);
    if (event.prevented) this.denied.add(url);
    return !event.prevented;
  }
  takeDenied(url: string) {
    return this.denied.delete(url);
  }
  setTitle(title: string) {
    this.title = title;
  }
  windowOpen(url: string, features: string) {
    return this.openHandler?.({ url, features }) ?? { action: "deny" as const };
  }

  markDestroyed() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.fail(new RpcError(RpcErrorCodes.closed, "browser_tab_closed"));
    this.settleLoads();
    for (const listener of [...this.detachListeners]) listener();
  }

  isDestroyed() {
    return this.destroyed;
  }

  async loadURL(url: string) {
    const { conn, sessionId } = await this.ready;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error("ERR_INVALID_URL");
    }
    const network = ["http:", "https:"].includes(parsed.protocol);
    // Fetch interception only sees network requests; other schemes take the same rules here.
    if (!network && url !== "about:blank" && !(await this.owner.checkLoad(url, this.id))) {
      this.emit("did-fail-load", undefined, -20, "net::ERR_BLOCKED_BY_CLIENT", url, true);
      throw new Error("ERR_BLOCKED_BY_CLIENT");
    }
    const loaded = new Promise<void>((resolve) => {
      const done = () => {
        this.loadWaiters.delete(done);
        resolve();
      };
      this.loadWaiters.add(done);
    });
    const result = await conn.send<{ errorText?: string; loaderId?: string }>(
      "Page.navigate",
      { url },
      sessionId,
    );
    if (result.errorText) {
      this.settleLoads();
      throw new Error(result.errorText);
    }
    // A same-document change (fragment only) has no load to wait for.
    if (!result.loaderId) this.settleLoads();
    await loaded;
    // Electron answers getTitle() from the parsed document at once; read it before returning.
    await this.refreshTitle();
  }

  private settleLoads() {
    for (const done of [...this.loadWaiters]) done();
  }

  /** Target title events lag behind the document; read it once the document is there. */
  private async refreshTitle() {
    const binding = this.binding;
    if (!binding || this.destroyed) return;
    try {
      const { result } = await binding.conn.send<{ result: { value?: unknown } }>(
        "Runtime.evaluate",
        { expression: "document.title", returnByValue: true },
        binding.sessionId,
      );
      if (typeof result?.value === "string") this.title = result.value.slice(0, 1000);
    } catch {
      // A page navigating away keeps the title its next document reports.
    }
  }

  private async refreshHistory() {
    const binding = this.binding;
    if (!binding || this.destroyed) return;
    try {
      const value = await binding.conn.send<{
        currentIndex: number;
        entries: { id: number }[];
      }>("Page.getNavigationHistory", {}, binding.sessionId);
      this.history = { index: value.currentIndex, entries: value.entries };
    } catch {
      // A closing tab has no history to show; the buttons simply stay as they were.
    }
  }

  private goTo(offset: number) {
    void this.ready
      .then(async ({ conn, sessionId }) => {
        await this.refreshHistory();
        const entry = this.history.entries[this.history.index + offset];
        if (entry) await conn.send("Page.navigateToHistoryEntry", { entryId: entry.id }, sessionId);
      })
      .catch(() => {
        // A tab closed meanwhile simply does not go back.
      });
  }

  readonly navigationHistory = {
    canGoBack: () => this.history.index > 0,
    goBack: () => this.goTo(-1),
    canGoForward: () => this.history.index < this.history.entries.length - 1,
    goForward: () => this.goTo(1),
  };

  getURL() {
    return this.url;
  }
  getTitle() {
    return this.title || this.url;
  }
  isLoading() {
    return this.loading;
  }
  getUserAgent() {
    return this.userAgent;
  }
  setUserAgent(value: string) {
    this.userAgent = value;
    void this.ready
      .then(({ conn, sessionId }) =>
        conn.send(
          "Network.setUserAgentOverride",
          { userAgent: value, acceptLanguage: this.owner.acceptLanguages() },
          sessionId,
        ),
      )
      .catch(() => {
        // Only a closing tab fails here; its next document never comes.
      });
  }
  reload() {
    void this.ready
      .then(({ conn, sessionId }) => conn.send("Page.reload", {}, sessionId))
      .catch(() => {
        // A closing tab has nothing to reload.
      });
  }
  invalidate() {
    // Headless pages always paint; there is no hidden window to wake.
  }
  async insertCSS(_css: string) {
    // Only styles native select popups for the takeover window, which a headless host never shows.
    return "";
  }
  setWindowOpenHandler(handler: OpenHandler) {
    this.openHandler = handler;
  }
  /** The protocol session for the window itself (size), once bound. */
  whenReady() {
    return this.ready;
  }
}

/** A tab "window": never shown; its size is the page's viewport. */
export class HeadlessWindow extends EventEmitter {
  readonly webContents: HeadlessContents;
  private destroyed = false;
  private bounds: Rectangle;

  constructor(
    private readonly owner: WindowOwner,
    options: Pick<BrowserWindowConstructorOptions, "width" | "height">,
  ) {
    super();
    this.webContents = new HeadlessContents(owner);
    this.bounds = { x: 0, y: 0, width: options.width, height: options.height };
  }

  isDestroyed() {
    return this.destroyed;
  }
  isVisible() {
    return false;
  }
  hide() {}
  getBounds() {
    return { ...this.bounds };
  }
  setBounds(bounds: Rectangle) {
    this.bounds = { ...bounds };
  }
  getContentSize() {
    return [this.bounds.width, this.bounds.height];
  }
  setContentSize(width: number, height: number) {
    this.bounds = { ...this.bounds, width, height };
    void this.webContents
      .whenReady()
      .then(({ conn, sessionId }) =>
        conn.send(
          "Emulation.setDeviceMetricsOverride",
          { width, height, deviceScaleFactor: 0, mobile: false },
          sessionId,
        ),
      )
      .catch(() => {
        // A closing tab keeps whatever size it had.
      });
  }
  /** The target went away on its own (page closed itself, crash, browser exit). */
  gone() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.webContents.markDestroyed();
    this.owner.closed(this);
    this.emit("closed");
  }
  destroy() {
    if (this.destroyed) return;
    const binding = this.webContents.targetId;
    const contents = this.webContents;
    this.gone();
    if (binding)
      void contents
        .whenReady()
        .catch(() => undefined)
        .then((ready) => ready?.conn.send("Target.closeTarget", { targetId: binding }))
        .catch(() => {
          // Already closed by the page or the browser exiting.
        });
  }
}

export type { BrowserWindow };
