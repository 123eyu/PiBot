import type { ComputerPermissions } from "@pibot/computer-use-contract/full";
import { createTranslator } from "@pibot/i18n";
import { parseHTML } from "linkedom";
import { act, useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { assert, expect, it, vi } from "vitest";
import { SystemPermissionsStep } from "./SystemPermissionsStep.tsx";

const t = createTranslator("en");
const permissionsResponse: ComputerPermissions = {
  platform: "darwin",
  available: false,
  unavailableReason: "permission_missing",
  items: [
    { kind: "accessibility", status: "not_determined" },
    { kind: "screen", status: "denied" },
    { kind: "automation", status: "not_determined" },
    { kind: "input", status: "not_determined" },
  ],
};

const fixture = {
  permissions: permissionsResponse,
  peer: {
    on: () => () => {},
    call: async (method: string) => {
      if (method === "computer.permissions") return structuredClone(fixture.permissions);
      throw new Error(`Unexpected RPC: ${method}`);
    },
  },
};

vi.mock("../../../../../../packages/renderer-kit/src/rpc/context.ts", async (original) => ({
  ...(await original<object>()),
  useRpc: () => ({ peer: fixture.peer }),
  useRpcEvent: () => {},
}));
vi.mock("../../../../../../packages/renderer-kit/src/settings/context.ts", async (original) => ({
  ...(await original<object>()),
  useSettings: () => ({ language: "en", t }),
  useT: () => t,
}));

it("does not loop when onItemsChange writes directly to parent state", async () => {
  const { window, document } = parseHTML("<html><body><div></div></body></html>");
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.querySelector("div");
  assert(container);
  const root = createRoot(container);
  let renders = 0;
  let itemCalls = 0;
  const ready = vi.fn<(value: boolean) => void>();
  let latestItems: ComputerPermissions["items"] = [];

  function Host() {
    if (++renders > 20) throw new Error("Parent state did not settle");
    const [, setItems] = useState<ComputerPermissions["items"]>([]);
    const handleItemsChange = useCallback((next: ComputerPermissions["items"]) => {
      itemCalls += 1;
      latestItems = next;
      setItems(next);
    }, []);
    return <SystemPermissionsStep onReady={ready} onItemsChange={handleItemsChange} />;
  }

  try {
    await act(async () => {
      root.render(<Host />);
    });
    expect(latestItems.map((item) => item.kind)).toEqual(["accessibility", "screen", "automation"]);
    expect(itemCalls).toBeLessThanOrEqual(3);
    expect(renders).toBeLessThanOrEqual(10);
    expect(ready).toHaveBeenLastCalledWith(false);
    for (const granted of [true, true, false]) {
      fixture.permissions = granted
        ? {
            ...permissionsResponse,
            available: true,
            unavailableReason: null,
            items: permissionsResponse.items.map(({ kind }) => ({ kind, status: "granted" })),
          }
        : permissionsResponse;
      await act(async () => {
        window.dispatchEvent(new window.Event("focus"));
      });
      expect(ready).toHaveBeenLastCalledWith(granted);
      expect(latestItems.find(({ kind }) => kind === "screen")?.status).toBe(
        granted ? "granted" : "denied",
      );
    }
    expect(ready.mock.calls.map(([value]) => value)).toEqual([false, true, false]);
  } finally {
    fixture.permissions = permissionsResponse;
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
