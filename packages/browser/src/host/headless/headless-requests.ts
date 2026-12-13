import type { Session } from "../platform.ts";
import type { CdpConnection } from "./cdp-connection.ts";
import type { HeadlessContents } from "./headless-window.ts";

type WebRequest = Session["webRequest"];
type BeforeRequest = NonNullable<Parameters<WebRequest["onBeforeRequest"]>[0]>;
type ResponseStarted = NonNullable<Parameters<WebRequest["onResponseStarted"]>[0]>;
type BeforeSendHeaders = NonNullable<Parameters<WebRequest["onBeforeSendHeaders"]>[0]>;
type Details = Parameters<BeforeRequest>[0];

export interface HandlerSet {
  beforeRequest?: BeforeRequest;
  responseStarted?: ResponseStarted;
  beforeSendHeaders?: BeforeSendHeaders;
}

interface Context {
  contents: HeadlessContents | undefined;
  /** The event came from the page's own session (not one of its frames or workers). */
  page: boolean;
}

interface Paused {
  requestId: string;
  request: { url: string; urlFragment?: string; method: string; headers: Record<string, string> };
  frameId?: string;
  resourceType: string;
  redirectedRequestId?: string;
}

const TYPES: Record<string, string> = {
  Stylesheet: "stylesheet",
  Script: "script",
  Image: "image",
  Font: "font",
  XHR: "xhr",
  Fetch: "xhr",
  WebSocket: "webSocket",
  Media: "media",
  Ping: "ping",
  CSPViolationReport: "cspReport",
  Manifest: "other",
  Other: "other",
};

function resourceType(type: string, main: boolean) {
  if (type === "Document") return main ? "mainFrame" : "subFrame";
  return TYPES[type] ?? "other";
}

function decide(handler: BeforeRequest | undefined, details: Details): Promise<boolean> {
  if (!handler) return Promise.resolve(false);
  return new Promise((resolve) => {
    let answered = false;
    const refuse = () => {
      // A failing rule check refuses the request rather than letting it through.
      if (answered) return;
      answered = true;
      resolve(false);
    };
    try {
      const pending = handler(details, (response) => {
        if (answered) return;
        answered = true;
        resolve(!response.cancel);
      }) as unknown;
      if (pending instanceof Promise) pending.catch(refuse);
    } catch {
      refuse();
    }
  });
}

/**
 * Electron's `session.webRequest` over the Fetch domain: every request of a page, its frames
 * and its workers is held until the desktop's own rules (network.ts) answer, then continued or
 * failed. Navigation events the tab code listens for are raised here at the same moment.
 */
export class RequestGate {
  readonly handlers: HandlerSet = {};
  /** Main-frame document requests by network id, to raise did-fail-load like Electron. */
  private readonly documents = new Map<string, { url: string; contents: HeadlessContents }>();

  async intercept(conn: CdpConnection, sessionId: string) {
    await conn.send(
      "Fetch.enable",
      { patterns: [{ urlPattern: "*", requestStage: "Request" }], handleAuthRequests: true },
      sessionId,
    );
    await conn.send("Network.enable", {}, sessionId);
  }

  /**
   * Loads the network layer never sees (file:, chrome: and other schemes) pass the same rules as
   * a main-frame request. Local files are refused outright: Fetch cannot hold the file: requests
   * such a page makes afterwards, so it could read files outside the run's folders.
   */
  async checkNonNetwork(url: string, contentsId: number) {
    if (url.startsWith("file:")) return false;
    return decide(this.handlers.beforeRequest, {
      url,
      resourceType: "mainFrame",
      method: "GET",
      webContentsId: contentsId,
      requestHeaders: {},
    });
  }

  event(
    conn: CdpConnection,
    sessionId: string,
    method: string,
    params: Record<string, unknown>,
    context: Context,
  ) {
    switch (method) {
      case "Fetch.requestPaused":
        void this.paused(conn, sessionId, params as unknown as Paused, context).catch(() => {
          // The page went away with its request; nothing is left to answer.
        });
        return;
      case "Fetch.authRequired":
        this.auth(conn, sessionId, params, context);
        return;
      case "Network.requestWillBeSent": {
        const main =
          context.page &&
          params.type === "Document" &&
          params.frameId === context.contents?.targetId &&
          !!context.contents;
        if (main && context.contents)
          this.documents.set(String(params.requestId), {
            url: String((params.request as { url?: string })?.url ?? ""),
            contents: context.contents,
          });
        return;
      }
      case "Network.loadingFinished":
        this.documents.delete(String(params.requestId));
        return;
      case "Network.loadingFailed": {
        const document = this.documents.get(String(params.requestId));
        this.documents.delete(String(params.requestId));
        if (!document) return;
        const text = String(params.errorText ?? "net::ERR_FAILED");
        const code = /ERR_ABORTED/.test(text) ? -3 : /ERR_BLOCKED_BY_CLIENT/.test(text) ? -20 : -2;
        document.contents.emit("did-fail-load", undefined, code, text, document.url, true);
        return;
      }
      case "Network.responseReceived": {
        const response = params.response as { url?: string; remoteIPAddress?: string };
        const main = context.page && params.frameId === context.contents?.targetId;
        this.handlers.responseStarted?.({
          url: String(response?.url ?? ""),
          resourceType: resourceType(String(params.type ?? "Other"), main),
          method: "GET",
          ...(context.contents ? { webContentsId: context.contents.id } : {}),
          requestHeaders: {},
          ...(response?.remoteIPAddress ? { ip: response.remoteIPAddress } : {}),
        });
        return;
      }
      case "Network.webSocketCreated":
        void this.webSocket(conn, String(params.url ?? ""), context);
        return;
    }
  }

  private async paused(conn: CdpConnection, sessionId: string, paused: Paused, context: Context) {
    const url = paused.request.url + (paused.request.urlFragment ?? "");
    const fail = (errorReason: string) =>
      conn.send("Fetch.failRequest", { requestId: paused.requestId, errorReason }, sessionId);
    const contents = context.contents;
    const main =
      context.page && paused.resourceType === "Document" && paused.frameId === contents?.targetId;
    if (main && contents) {
      // will-navigate refused this page-initiated load: abort it and keep the current document.
      if (contents.takeDenied(url)) return fail("Aborted");
      if (paused.redirectedRequestId) {
        let prevented = false;
        contents.emit("will-redirect", {
          url,
          isMainFrame: true,
          isSameDocument: false,
          preventDefault: () => {
            prevented = true;
          },
        });
        if (prevented) return fail("Aborted");
      } else
        contents.emit("did-start-navigation", { url, isMainFrame: true, isSameDocument: false });
    }
    const details: Details = {
      url,
      resourceType: resourceType(paused.resourceType, main),
      method: paused.request.method,
      ...(contents ? { webContentsId: contents.id } : {}),
      requestHeaders: { ...paused.request.headers },
    };
    if (!(await decide(this.handlers.beforeRequest, details))) return fail("BlockedByClient");
    const headers = await this.headers(details);
    await conn.send(
      "Fetch.continueRequest",
      {
        requestId: paused.requestId,
        ...(headers
          ? { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) }
          : {}),
      },
      sessionId,
    );
  }

  /** Changed headers (Google compatibility identity), or undefined to send them as they are. */
  private headers(details: Details): Promise<Record<string, string> | undefined> {
    const handler = this.handlers.beforeSendHeaders;
    if (!handler) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      let answered = false;
      try {
        handler(details, ({ requestHeaders }) => {
          if (answered) return;
          answered = true;
          const before = details.requestHeaders;
          const same =
            Object.keys(before).length === Object.keys(requestHeaders).length &&
            Object.entries(requestHeaders).every(([name, value]) => before[name] === value);
          resolve(same ? undefined : requestHeaders);
        });
      } catch {
        // The identity hook failing leaves the ordinary headers.
        if (!answered) resolve(undefined);
      }
    });
  }

  private auth(
    conn: CdpConnection,
    sessionId: string,
    params: Record<string, unknown>,
    context: Context,
  ) {
    const challenge = params.authChallenge as { source?: string; origin?: string } | undefined;
    const answer = (response: Record<string, unknown>) =>
      void conn
        .send(
          "Fetch.continueWithAuth",
          { requestId: params.requestId, authChallengeResponse: response },
          sessionId,
        )
        .catch(() => {
          // The request ended meanwhile.
        });
    let origin: URL | undefined;
    try {
      origin = new URL(String(challenge?.origin ?? ""));
    } catch {
      origin = undefined;
    }
    const contents = context.contents;
    if (!origin || !contents?.listenerCount("login")) {
      answer({ response: "CancelAuth" });
      return;
    }
    let answered = false;
    contents.emit(
      "login",
      { preventDefault() {} },
      { url: String((params.request as { url?: string })?.url ?? "") },
      {
        isProxy: challenge?.source === "Proxy",
        host: origin.hostname,
        port: Number(origin.port || (origin.protocol === "https:" ? 443 : 80)),
      },
      (username?: string, password?: string) => {
        if (answered) return;
        answered = true;
        answer(
          username === undefined
            ? { response: "CancelAuth" }
            : { response: "ProvideCredentials", username, password: password ?? "" },
        );
      },
    );
  }

  /**
   * Fetch cannot hold a WebSocket handshake. A socket the rules refuse unloads the page that
   * opened it (about:blank), which closes the socket; the tab itself stays for the Bot.
   */
  private async webSocket(conn: CdpConnection, url: string, context: Context) {
    const contents = context.contents;
    const allowed = await decide(this.handlers.beforeRequest, {
      url,
      resourceType: "webSocket",
      method: "GET",
      ...(contents ? { webContentsId: contents.id } : {}),
      requestHeaders: {},
    });
    if (allowed || !contents?.sessionId) return;
    await conn.send("Page.navigate", { url: "about:blank" }, contents.sessionId).catch(() => {
      // The page is already gone, and its socket with it.
    });
  }
}
