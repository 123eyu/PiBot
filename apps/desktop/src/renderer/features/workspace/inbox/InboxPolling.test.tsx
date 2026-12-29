import { createTranslator } from "@pibot/i18n";
import { type MethodResults, NOW_VIEW_LIMIT } from "@pibot/protocol";
import { parseHTML } from "linkedom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { assert, expect, it, vi } from "vitest";
import { Inbox } from "./Inbox.tsx";

const t = createTranslator("en");
type Snapshot = MethodResults["inbox.now"];
const peer = { call: vi.fn<(method: string, params: { limit?: number }) => Promise<Snapshot>>() };

vi.mock("@pibot/renderer-kit", async (original) => ({
  ...(await original<object>()),
  useNavigation: () => ({ view: { name: "inbox" } }),
  useRpc: () => ({ peer, state: "connected" }),
  useSettings: () => ({ t, language: "en" }),
  useT: () => t,
  useWorkspace: () => ({ bots: [], groups: [] }),
  useAction: () => ({ busy: false }),
}));
vi.mock("./use-inbox.ts", () => ({
  useInbox: () => ({ items: [], counts: {}, loading: false, revision: 0 }),
}));

function snapshot(count: number, limit = NOW_VIEW_LIMIT): Snapshot {
  return {
    host: "resident",
    waiting: [],
    upcoming: [],
    running: Array.from({ length: Math.min(count, limit) }, (_, i) => ({
      id: `run-${i}`,
      kind: "chat",
      botName: `Bot ${i}`,
      startedAt: "2026-12-29T10:00:00.000Z",
      title: null,
      runner: null,
    })),
    more: { running: count > limit, waiting: false, upcoming: false },
  };
}

it.each([
  [0, 0],
  [1, 1],
  [0, 1],
  [1, 2],
  [6, 6],
  [2, 1],
])(
  "polls once per interval when the preview has %i runs and the live view has %i",
  async (preview, initial) => {
    const { window, document } = parseHTML("<html><body><div></div></body></html>");
    vi.stubGlobal("window", window);
    vi.stubGlobal("document", document);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const container = document.querySelector("div");
    assert(container);
    const root = createRoot(container);
    let running = initial;
    let reads = 0;
    peer.call.mockReset().mockImplementation(async (method, { limit }) => {
      if (method !== "inbox.now") throw new Error("Unexpected read");
      if (limit !== undefined) return snapshot(preview, limit);
      // Bound the failure case even if an effect starts a new poll on every render.
      if (++reads > 6) throw new Error("Repeated reads without a timer tick");
      return snapshot(running);
    });
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    const tab = () => document.querySelectorAll<HTMLButtonElement>("[role=tab]")[1];
    try {
      await act(async () => root.render(<Inbox close={() => {}} />));
      const live = tab();
      assert(live);
      await act(async () => live.click());
      expect(reads).toBe(1);
      expect(tab()?.textContent).toBe(t("nowView.tab") + (initial || ""));
      running = initial + 1;
      await advance(4999);
      expect(reads).toBe(1);
      await advance(1);
      expect(reads).toBe(2);
      expect(tab()?.textContent).toBe(t("nowView.tab") + String(running));
      running = 0;
      await advance(5000);
      expect(reads).toBe(3);
      expect(tab()?.textContent).toBe(t("nowView.tab"));
      const pending = document.querySelector<HTMLButtonElement>("[role=tab]");
      assert(pending);
      await act(async () => pending.click());
      await advance(5000);
      expect(reads).toBe(3);
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);
