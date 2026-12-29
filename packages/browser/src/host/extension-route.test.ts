import type { BrowserRules } from "@pibot/browser-contract/full";
import { describe, expect, it, vi } from "vitest";
import { createExtensionRoute, type UserBrowser } from "./extension-route.ts";
import { createNavigationCheck } from "./network.ts";

const scope = { botId: "bot", runId: "run" };
const rules: BrowserRules = {
  userBrowser: true,
  allowList: null,
  sites: "all",
  submitSites: [],
  proxy: null,
  readRoots: [],
  downloadsDir: null,
};
const file = new URL("file:///work/.pibot/out/配图 预览.html").href;

function setup() {
  const call = vi.fn(async (method: string, input: unknown) =>
    method === "tabs" ? { tabs: [] } : input,
  );
  const user: UserBrowser = {
    supported: () => true,
    extension: () => ({ call }),
    navigation: createNavigationCheck({
      checkedUrl: (href) => new URL(href),
      checkProxyTarget: vi.fn(),
      publicAddresses: vi.fn(),
      isPublicAddress: () => true,
    }),
    fallback: vi.fn(),
    status: async () => ({ defaultBrowser: null, supported: true, extension: "connected" }),
    register: vi.fn(),
  };
  const route = createExtensionRoute(
    user,
    { site: () => true, submit: () => false, upload: () => false },
    { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  );
  return { route, call };
}

describe("local previews with the user's browser connected", () => {
  it.each([undefined, true])(
    "leaves file checks and capture to the Bot browser (userBrowser=%s)",
    async (userBrowser) => {
      const { route, call } = setup();
      // An undefined route delegates to the Bot browser, which checks the workplace read roots.
      expect(
        await route("host.browser.open", { ...scope, url: file, userBrowser }, rules),
      ).toBeUndefined();
      for (const action of ["tabs", "wait", "snapshot", "screenshot"]) {
        expect(await route(`host.browser.${action}`, scope, rules)).toBeUndefined();
      }
      expect(call).not.toHaveBeenCalled();

      const web = { ...scope, url: "https://example.com/" };
      await route("host.browser.open", web, rules);
      expect(call).toHaveBeenCalledWith("open", web, undefined);
    },
  );

  it("switches away from an explicitly chosen extension and keeps the preview on handoff", async () => {
    const { route, call } = setup();
    await route(
      "host.browser.open",
      { ...scope, url: "https://example.com/", userBrowser: true },
      rules,
    );
    call.mockClear();
    await route("host.browser.open", { ...scope, url: file }, rules);
    const next = { ...scope, runId: "next" };
    await route("host.browser.handoff", { ...next, keepPages: true }, rules);
    expect(await route("host.browser.screenshot", next, rules)).toBeUndefined();
    expect(call).not.toHaveBeenCalled();
  });
});

it("does not deliver a coordinate drag to a personal browser or replay it on another page", async () => {
  const { route, call } = setup();
  await expect(route("host.browser.drag", scope, rules)).rejects.toThrow("browser_drag_bot_only");
  expect(call).not.toHaveBeenCalled();
});
