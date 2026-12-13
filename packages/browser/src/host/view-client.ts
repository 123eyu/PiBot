import type { BrowserViewHostMethods, Params, Result } from "@pibot/browser-contract/full";

type M = typeof BrowserViewHostMethods;
export type BrowserViewCall = <K extends keyof M & string>(
  method: K,
  params: Params<M, K>,
  options?: { signal?: AbortSignal; timeoutMs?: number },
) => Promise<Result<M, K>>;

/**
 * The brain's `BrainHost.browserView` over the host's `host.browser.view.*` methods, shared by
 * the desktop (host peer to the background process) and the resident host (in-process peer).
 */
export function browserViewClient(call: BrowserViewCall, groupId?: string) {
  const scope = groupId ? { groupId } : {};
  const client = {
    clearGroupData: async (id: string) => {
      await call("host.browser.clearGroupData", { groupId: id }, { timeoutMs: 60_000 });
    },
    debug: (params: Omit<Params<M, "host.browser.view.debug">, "groupId">) =>
      call("host.browser.view.debug", { ...params, ...scope }, { timeoutMs: 15_000 }),
    inspectPoint: (params: Omit<Params<M, "host.browser.view.inspectPoint">, "groupId">) =>
      call("host.browser.view.inspectPoint", { ...params, ...scope }, { timeoutMs: 15_000 }),
    state: (botId: string) => call("host.browser.view.state", { botId, ...scope }),
    visible: (
      botId: string,
      visible: boolean,
      display?: Params<M, "host.browser.view.visible">["display"],
    ) =>
      call("host.browser.view.visible", {
        botId,
        ...scope,
        visible,
        ...(display ? { display } : {}),
      }),
    takeover: (botId: string, on: boolean, options?: { window?: boolean }) =>
      call("host.browser.view.takeover", {
        botId,
        ...scope,
        on,
        ...(options?.window === false ? { window: false } : {}),
      }),
    // A long poll (waitMs) plus the frame transfer; well under the host call timeout.
    remoteFrame: (botId: string, after: number, waitMs: number, signal: AbortSignal) =>
      call(
        "host.browser.view.remoteFrame",
        { botId, ...scope, after, waitMs },
        { signal, timeoutMs: waitMs + 10_000 },
      ),
    remoteStop: async (botId: string) => {
      await call("host.browser.view.remoteStop", { botId, ...scope });
    },
    input: async (
      botId: string,
      tab: string,
      event: Params<M, "host.browser.view.input">["event"],
    ) => {
      await call("host.browser.view.input", { botId, ...scope, tab, event });
    },
    switchTab: (botId: string, tab: string) =>
      call("host.browser.view.switchTab", { botId, ...scope, tab }),
    closeTab: (botId: string, tab: string) =>
      call("host.browser.view.closeTab", { botId, ...scope, tab }),
    // Reopening up to 8 pages waits for their windows, not their loads (see BotBrowser.restore).
    wake: (botId: string) =>
      call("host.browser.view.wake", { botId, ...scope }, { timeoutMs: 60_000 }),
    newTab: (botId: string) => call("host.browser.view.newTab", { botId, ...scope }),
    clearData: async (botId: string) => {
      await call("host.browser.clearData", { botId, ...scope }, { timeoutMs: 60_000 });
    },
    navigate: (
      botId: string,
      tab: string,
      action: "url" | "back" | "forward" | "reload",
      url?: string,
    ) =>
      call("host.browser.view.navigate", {
        botId,
        ...scope,
        tab,
        action,
        ...(url !== undefined ? { url } : {}),
      }),
    scoped: (id: string) => browserViewClient(call, id),
  };
  return client;
}
