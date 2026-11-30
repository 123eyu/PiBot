import type { ChatPeer } from "@pibot/client-core";
import { expect, it, vi } from "vitest";
import { GroupFileBrowser } from "./files.ts";

it("opens a delivered file after its root token arrives even when it is past the first page", async () => {
  type Page = { entries: []; rootToken: string; cursor: string };
  let resolveListing!: (page: Page) => void;
  const listed = new Promise<Page>((resolve) => {
    resolveListing = resolve;
  });
  const call = vi.fn((method: string) =>
    method === "groups.files.list" ? listed : Promise.resolve({ ok: true }),
  );
  const browser = new GroupFileBrowser(
    { call } as unknown as ChatPeer,
    "group",
    ".pibot/out",
    "home",
  );
  const stop = browser.start();
  try {
    const opened = browser.openDeliverable(".pibot/out/改动说明.md");
    expect(call.mock.calls.map(([method]) => method)).toEqual(["groups.files.list"]);
    resolveListing({ entries: [], rootToken: "signed-root", cursor: "next-page" });
    await expect(opened).resolves.toBe(true);
    expect(call).toHaveBeenLastCalledWith(
      "groups.files.open",
      expect.objectContaining({
        folderId: "home",
        path: ".pibot/out/改动说明.md",
        rootToken: "signed-root",
      }),
    );
  } finally {
    stop();
  }
});

it("reports an unavailable deliverable to the caller", async () => {
  const call = vi.fn((method: string) =>
    method === "groups.files.list"
      ? Promise.resolve({ entries: [], rootToken: "signed-root" })
      : Promise.reject(new Error("file unavailable")),
  );
  const browser = new GroupFileBrowser(
    { call } as unknown as ChatPeer,
    "group",
    ".pibot/out",
    "home",
  );
  const stop = browser.start();
  try {
    await expect(browser.openDeliverable(".pibot/out/改动说明.md")).resolves.toBe(false);
    expect(browser.getSnapshot().error).toBe("open");
  } finally {
    stop();
  }
});
