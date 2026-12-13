import { EventEmitter } from "node:events";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { HostEvent, Session } from "../platform.ts";
import { CdpConnection, type HeadlessProcess } from "./cdp-connection.ts";
import { HeadlessDownloads } from "./headless-downloads.ts";
import { RequestGate } from "./headless-requests.ts";
import { HeadlessWindow } from "./headless-window.ts";

export type HeadlessLaunch = (input: {
  userDataDir: string;
  args: string[];
}) => Promise<HeadlessProcess>;

type ProxyRoute =
  | { mode: "direct" }
  | { mode: "fixed"; rules: string; bypass: string }
  /** Private-network routes need a PAC the headless browser cannot switch at runtime. */
  | { mode: "pac" };

interface Running {
  conn: CdpConnection;
  process: HeadlessProcess;
  route: string;
}

interface AttachedTarget {
  sessionId: string;
  targetInfo: {
    targetId: string;
    type: string;
    url?: string;
    openerId?: string;
    canAccessOpener?: boolean;
  };
  waitingForDebugger?: boolean;
}

const routeKey = (route: ProxyRoute) =>
  JSON.stringify(route.mode === "pac" ? { mode: "direct" } : route);
// Pages without a window the platform asked for (the start page) are left alone, never driven.
const CLAIM_WAIT_MS = 2000;
const IDLE_STOP_MS = 30_000;

/**
 * One Bot profile = one headless browser process on `<profile>/chromium`, started on the first
 * tab and stopped when its last tab has been closed for a while. Every request of every page,
 * frame and worker is held at the Fetch stage and answered by the same `webRequest` rules the
 * desktop installs (see headless-requests.ts).
 */
export class HeadlessSession extends EventEmitter implements Session {
  readonly gate = new RequestGate();
  private readonly downloads: HeadlessDownloads;
  private running?: Promise<Running>;
  private route: ProxyRoute = { mode: "direct" };
  private userAgent = "";
  private languages = "";
  private readonly windows = new Set<HeadlessWindow>();
  private readonly byTarget = new Map<string, HeadlessWindow>();
  private readonly bySession = new Map<string, HeadlessWindow | null>();
  private readonly unclaimed = new Map<string, AttachedTarget>();
  private readonly creating = new Map<string, HeadlessWindow>();
  private readonly openQueue = new Map<string, { url: string; features: string }[]>();
  private idleTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(
    readonly dir: string,
    private readonly launch: HeadlessLaunch,
  ) {
    super();
    this.downloads = new HeadlessDownloads(join(dir, "chromium-downloads"), this);
  }

  get userDataDir() {
    return join(this.dir, "chromium");
  }

  // ---- Session -------------------------------------------------------------------------------
  setUserAgent(userAgent: string, languages: string) {
    this.userAgent = userAgent;
    this.languages = languages;
  }
  readonly webRequest: Session["webRequest"] = {
    onBeforeRequest: (listener) => {
      this.gate.handlers.beforeRequest = listener ?? undefined;
    },
    onResponseStarted: (listener) => {
      this.gate.handlers.responseStarted = listener ?? undefined;
    },
    onBeforeSendHeaders: (listener) => {
      this.gate.handlers.beforeSendHeaders = listener ?? undefined;
    },
  };
  setPermissionRequestHandler() {
    // Headless Chromium has nobody to ask and denies every permission prompt by itself.
  }
  setPermissionCheckHandler() {
    // As above: permission checks answer "denied" without a prompt surface.
  }
  async setProxy(config: { mode: string; proxyRules?: string; proxyBypassRules?: string }) {
    const next: ProxyRoute =
      config.mode === "fixed_servers" && config.proxyRules
        ? { mode: "fixed", rules: config.proxyRules, bypass: config.proxyBypassRules ?? "" }
        : config.mode === "pac_script"
          ? { mode: "pac" }
          : { mode: "direct" };
    const changed = routeKey(next) !== routeKey(this.route);
    this.route = next;
    // The proxy is a launch switch here: a different route means a new process, so no request
    // ever leaves on the old one (open pages close; the Bot reopens them).
    if (changed && this.running) await this.stop("proxy_changed");
  }
  async resolveProxy(_url: string): Promise<string> {
    // Without runtime PAC support no private origin is ever routed through its own proxy.
    if (this.route.mode === "pac") throw new Error("pac_unsupported");
    return this.route.mode === "direct" ? "DIRECT" : `PROXY ${this.route.rules}`;
  }
  async closeAllConnections() {
    // Routes only change with a new process (setProxy), which closes every socket.
  }
  async clearStorageData() {
    await this.stop("cleared");
    await rm(this.userDataDir, { recursive: true, force: true });
  }
  async clearCache() {
    const running = await this.current();
    const [first] = [...this.bySession.entries()].filter(([, window]) => window);
    if (running && first)
      await running.conn.send("Network.clearBrowserCache", {}, first[0]).catch(() => undefined);
  }
  async clearAuthCache() {
    // HTTP auth answers live in the process only; proxy changes start a new one.
  }
  flushStorageData() {
    // Chromium writes cookies on its own schedule and on Browser.close.
  }

  // ---- platform ------------------------------------------------------------------------------
  acceptLanguages() {
    return this.languages;
  }

  createWindow(options: { width: number; height: number }) {
    this.cancelIdle();
    const window = new HeadlessWindow(
      {
        checkLoad: (url, contentsId) => this.gate.checkNonNetwork(url, contentsId),
        acceptLanguages: () => this.languages,
        closed: (closed) => this.forget(closed),
      },
      options,
    );
    this.windows.add(window);
    void this.openTarget(window).catch((error) => {
      window.webContents.fail(error);
      window.gone();
    });
    return window;
  }

  async dispose() {
    this.disposed = true;
    await this.stop("disposed");
    this.downloads.dispose();
  }

  // ---- process -------------------------------------------------------------------------------
  private current() {
    return this.running?.catch(() => undefined);
  }

  private start() {
    if (this.disposed) return Promise.reject(new Error("browser_stopped"));
    this.running ??= this.boot().catch((error) => {
      this.running = undefined;
      throw error;
    });
    return this.running;
  }

  private launchArgs() {
    const route = this.route;
    const languages = this.languages.split(",").filter(Boolean);
    return [
      route.mode === "fixed"
        ? `--proxy-server=${route.rules}`
        : // Never the system proxy (also not the environment's http_proxy).
          "--no-proxy-server",
      ...(route.mode === "fixed" && route.bypass ? [`--proxy-bypass-list=${route.bypass}`] : []),
      ...(this.userAgent ? [`--user-agent=${this.userAgent}`] : []),
      ...(languages[0] ? [`--lang=${languages[0]}`, `--accept-lang=${languages.join(",")}`] : []),
    ];
  }

  private async boot(): Promise<Running> {
    const route = routeKey(this.route);
    const process = await this.launch({ userDataDir: this.userDataDir, args: this.launchArgs() });
    const conn = new CdpConnection(process);
    const running: Running = { conn, process, route };
    conn.onEvent((method, params, sessionId) => this.dispatch(running, method, params, sessionId));
    void process.exited.then(() => this.exited(running));
    try {
      await conn.send("Target.setDiscoverTargets", { discover: true });
      await conn.send("Browser.setDownloadBehavior", {
        behavior: "allowAndName",
        downloadPath: this.downloads.stagingDir,
        eventsEnabled: true,
      });
      await this.downloads.prepare();
      await conn.send("Target.setAutoAttach", {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
      });
    } catch (error) {
      await process.stop(0);
      throw error;
    }
    return running;
  }

  private exited(running: Running) {
    void this.running?.then(
      (current) => {
        if (current === running) this.running = undefined;
      },
      () => undefined,
    );
    running.conn.close();
    this.bySession.clear();
    this.unclaimed.clear();
    this.creating.clear();
    for (const window of [...this.windows]) window.gone();
    this.downloads.interruptAll();
  }

  private async stop(_reason: string) {
    this.cancelIdle();
    const running = await this.current();
    if (!running) return;
    this.running = undefined;
    // Browser.close writes cookies and storage before the process exits.
    await running.conn.send("Browser.close", {}, undefined, 3000).catch(() => undefined);
    await running.process.stop(3000);
    this.exited(running);
  }

  private forget(window: HeadlessWindow) {
    this.windows.delete(window);
    const target = window.webContents.targetId;
    if (target) this.byTarget.delete(target);
    for (const [id, owner] of this.bySession) if (owner === window) this.bySession.delete(id);
    if (!this.windows.size) this.scheduleIdle();
  }

  private scheduleIdle() {
    this.cancelIdle();
    this.idleTimer = setTimeout(() => {
      if (!this.windows.size) void this.stop("idle");
    }, IDLE_STOP_MS);
    this.idleTimer.unref?.();
  }
  private cancelIdle() {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  // ---- targets -------------------------------------------------------------------------------
  private async openTarget(window: HeadlessWindow) {
    const running = await this.start();
    if (window.isDestroyed()) return;
    const { targetId } = await running.conn.send<{ targetId: string }>("Target.createTarget", {
      url: "about:blank",
      background: true,
    });
    if (window.isDestroyed()) {
      await running.conn.send("Target.closeTarget", { targetId }).catch(() => undefined);
      return;
    }
    const attached = this.unclaimed.get(targetId);
    if (attached) {
      this.unclaimed.delete(targetId);
      await this.adopt(running, window, attached);
    } else this.creating.set(targetId, window);
  }

  private dispatch(
    running: Running,
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ) {
    if (method === "Target.attachedToTarget") {
      void this.attached(running, params as unknown as AttachedTarget, sessionId).catch(() => {
        // A target that closed while we set it up has nothing left to run.
      });
      return;
    }
    if (method === "Target.detachedFromTarget") {
      const owner = this.bySession.get(String(params.sessionId));
      this.bySession.delete(String(params.sessionId));
      if (owner && owner.webContents.sessionId === params.sessionId) owner.gone();
      return;
    }
    if (method === "Target.targetDestroyed" || method === "Target.targetCrashed") {
      const window = this.byTarget.get(String(params.targetId));
      if (method === "Target.targetCrashed") window?.webContents.emit("render-process-gone");
      window?.gone();
      return;
    }
    if (method === "Target.targetInfoChanged") {
      const info = params.targetInfo as { targetId: string; title?: string };
      this.byTarget.get(info.targetId)?.webContents.setTitle(String(info.title ?? ""));
      return;
    }
    if (method.startsWith("Browser.download")) {
      this.downloads.event(running.conn, method, params, (frameId) => this.ownerOfFrame(frameId));
      return;
    }
    if (!sessionId) return;
    const owner = this.bySession.get(sessionId);
    if (owner === undefined) return;
    if (method === "Page.windowOpen" && owner) {
      const queue = this.openQueue.get(owner.webContents.targetId ?? "") ?? [];
      queue.push({
        url: String(params.url ?? ""),
        features: ((params.windowFeatures as string[] | undefined) ?? []).join(","),
      });
      this.openQueue.set(owner.webContents.targetId ?? "", queue.slice(-8));
    }
    if (method === "Page.frameAttached" && owner) this.frames.set(String(params.frameId), owner);
    const page = owner?.webContents.sessionId === sessionId;
    this.gate.event(running.conn, sessionId, method, params, {
      contents: owner?.webContents,
      page,
    });
    if (page) owner?.webContents.event(method, params);
  }

  private readonly frames = new Map<string, HeadlessWindow>();
  private ownerOfFrame(frameId: string) {
    return this.byTarget.get(frameId) ?? this.frames.get(frameId);
  }

  private async attached(running: Running, target: AttachedTarget, parent: string | undefined) {
    const { conn } = running;
    const { sessionId, targetInfo } = target;
    const run = () => conn.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
    const nested = () =>
      conn.send(
        "Target.setAutoAttach",
        { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
        sessionId,
      );
    if (targetInfo.type === "tab") {
      await nested();
      await run();
      return;
    }
    if (targetInfo.type === "page") {
      const created = this.creating.get(targetInfo.targetId);
      if (created) {
        this.creating.delete(targetInfo.targetId);
        await this.adopt(running, created, target);
        return;
      }
      const opener = targetInfo.openerId ? this.byTarget.get(targetInfo.openerId) : undefined;
      if (opener) {
        await this.popup(running, opener, target);
        return;
      }
      this.unclaimed.set(targetInfo.targetId, target);
      setTimeout(() => {
        if (this.unclaimed.get(targetInfo.targetId) !== target) return;
        this.unclaimed.delete(targetInfo.targetId);
        // Not ours (the launch page): never driven, never routed, closed.
        void conn.send("Target.closeTarget", { targetId: targetInfo.targetId }).catch(() => {});
      }, CLAIM_WAIT_MS).unref?.();
      return;
    }
    // Frames and workers inherit their page's owner; service workers belong to no tab.
    const owner = parent ? (this.bySession.get(parent) ?? null) : null;
    this.bySession.set(sessionId, owner);
    if (targetInfo.type === "iframe" && owner) this.frames.set(targetInfo.targetId, owner);
    await this.gate.intercept(conn, sessionId);
    if (["iframe", "worker", "service_worker", "shared_worker"].includes(targetInfo.type))
      await nested().catch(() => undefined);
    await run();
  }

  private async adopt(running: Running, window: HeadlessWindow, target: AttachedTarget) {
    const { conn } = running;
    const { sessionId, targetInfo } = target;
    if (window.isDestroyed()) {
      await conn.send("Target.closeTarget", { targetId: targetInfo.targetId }).catch(() => {});
      return;
    }
    this.bySession.set(sessionId, window);
    this.byTarget.set(targetInfo.targetId, window);
    await this.preparePage(conn, sessionId, window);
    window.webContents.bind({ conn, sessionId, targetId: targetInfo.targetId });
    await conn.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
  }

  private async preparePage(conn: CdpConnection, sessionId: string, window: HeadlessWindow) {
    await this.gate.intercept(conn, sessionId);
    await Promise.all([
      conn.send("Page.enable", {}, sessionId),
      conn.send(
        "Target.setAutoAttach",
        { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
        sessionId,
      ),
      ...(this.userAgent
        ? [
            conn.send(
              "Network.setUserAgentOverride",
              { userAgent: this.userAgent, acceptLanguage: this.languages },
              sessionId,
            ),
          ]
        : []),
      conn.send(
        "Emulation.setDeviceMetricsOverride",
        {
          width: window.getContentSize()[0],
          height: window.getContentSize()[1],
          deviceScaleFactor: 0,
          mobile: false,
        },
        sessionId,
      ),
    ]);
  }

  /** A page's own window.open: Electron's setWindowOpenHandler + did-create-window. */
  private async popup(running: Running, opener: HeadlessWindow, target: AttachedTarget) {
    const { conn } = running;
    const { sessionId, targetInfo } = target;
    const requested = await this.takeOpen(opener, targetInfo.url ?? "");
    const url = requested?.url || targetInfo.url || "about:blank";
    const features = [
      requested?.features ?? "",
      targetInfo.canAccessOpener === false ? "noopener" : "",
    ]
      .filter(Boolean)
      .join(",");
    const decision = opener.webContents.windowOpen(url, features);
    if (decision.action !== "allow") {
      await conn.send("Target.closeTarget", { targetId: targetInfo.targetId }).catch(() => {});
      return;
    }
    const options = decision.overrideBrowserWindowOptions;
    const window = new HeadlessWindow(
      {
        checkLoad: (address, contentsId) => this.gate.checkNonNetwork(address, contentsId),
        acceptLanguages: () => this.languages,
        closed: (closed) => this.forget(closed),
      },
      { width: options.width, height: options.height },
    );
    this.windows.add(window);
    this.bySession.set(sessionId, window);
    this.byTarget.set(targetInfo.targetId, window);
    await this.preparePage(conn, sessionId, window);
    window.webContents.bind({ conn, sessionId, targetId: targetInfo.targetId });
    opener.webContents.emit("did-create-window", window, { url });
    // The popup's first navigation passes will-navigate like any page-initiated one.
    if (url !== "about:blank") window.webContents.willNavigate(url);
    await conn.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
  }

  private async takeOpen(opener: HeadlessWindow, fallback: string) {
    const key = opener.webContents.targetId ?? "";
    for (let waited = 0; waited <= 500; waited += 50) {
      const queue = this.openQueue.get(key);
      const next = queue?.shift();
      if (next) return next;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return fallback ? { url: fallback, features: "" } : undefined;
  }

  /** For downloads: will-download listeners as Electron's session has them. */
  emitDownload(event: HostEvent, item: unknown, source: unknown) {
    this.emit("will-download", event, item, source);
  }
}
