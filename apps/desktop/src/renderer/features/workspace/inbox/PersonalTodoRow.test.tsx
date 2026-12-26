import { createTranslator } from "@pibot/i18n";
import type { Settings } from "@pibot/protocol";
import {
  NavigationContext,
  type NavigationValue,
  type Peer,
  RpcContext,
  SettingsContext,
  WorkspaceContext,
  type WorkspaceValue,
} from "@pibot/renderer-kit";
import { parseHTML } from "linkedom";
import { act, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import { PersonalTodoList } from "./PersonalTodoList.tsx";
import { PersonalTodoRow, type TodoWithOrigin } from "./PersonalTodoRow.tsx";
import { msUntilNextLocalMidnight } from "./use-current-day.ts";

function makeTodo(overrides: Partial<TodoWithOrigin> = {}): TodoWithOrigin {
  return {
    id: "todo-1",
    title: "Renew passport",
    status: "open",
    dueAt: null,
    endAt: null,
    color: "apricot",
    sticker: null,
    sourceBotId: null,
    sourceConversationId: null,
    createdAt: "2026-12-31T15:00:00.000Z",
    updatedAt: "2026-12-31T15:00:00.000Z",
    ...overrides,
  };
}

async function mountWithClock(
  initialTime: Date,
  renderTree: (calls: Array<{ method: string; params: unknown }>) => ReactNode,
  options: { personalTodoView?: "list" | "calendar"; openRows?: TodoWithOrigin[] } = {},
) {
  vi.useFakeTimers();
  vi.setSystemTime(initialTime);
  const { window, document } = parseHTML("<html><body><main></main></body></html>");
  // Linkedom lacks dialog and popover DOM methods used by Overlay and PanelMenu.
  const elementProto = window.HTMLElement.prototype as unknown as {
    showModal?: () => void;
    close?: () => void;
    showPopover?: () => void;
    hidePopover?: () => void;
  };
  if (typeof elementProto.showModal !== "function") {
    elementProto.showModal = function showModal(this: HTMLElement) {
      this.setAttribute("open", "");
    };
  }
  if (typeof elementProto.close !== "function") {
    elementProto.close = function close(this: HTMLElement) {
      this.removeAttribute("open");
    };
  }
  if (typeof elementProto.showPopover !== "function") {
    elementProto.showPopover = () => {};
  }
  if (typeof elementProto.hidePopover !== "function") {
    elementProto.hidePopover = () => {};
  }
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("Node", window.Node);
  vi.stubGlobal("HTMLElement", window.HTMLElement);
  vi.stubGlobal("HTMLInputElement", window.HTMLInputElement);
  vi.stubGlobal("Event", window.Event);
  vi.stubGlobal("MouseEvent", window.MouseEvent);
  vi.stubGlobal("KeyboardEvent", window.KeyboardEvent);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const container = document.querySelector("main");
  assert(container);
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const calls: Array<{ method: string; params: unknown }> = [];
  const openRows = options.openRows ?? [makeTodo()];
  const peer = {
    call: vi.fn(async (method: string, params: unknown) => {
      calls.push({ method, params });
      if (method === "personalTodos.list") {
        const status = (params as { status?: string } | undefined)?.status;
        return status === "done" ? [] : openRows;
      }
      if (method === "personalTodos.counts") {
        return { open: openRows.length, done: 0 };
      }
      if (method === "personalTodos.update") {
        const input = params as Record<string, unknown>;
        return makeTodo({
          id: String(input.id ?? "todo-1"),
          title: String(input.title ?? "Renew passport"),
          dueAt: (input.dueAt as string | null) ?? null,
          endAt: (input.endAt as string | null) ?? null,
        });
      }
      return undefined;
    }),
    on: vi.fn(() => () => {}),
  } as unknown as Peer;

  const t = createTranslator("en");
  const settings: Settings = {
    language: "en",
    theme: "system",
    onboardingCompleted: true,
    openAtLogin: false,
    showTrayIcon: true,
    closeToTrayHintShown: false,
    personalTodoView: options.personalTodoView ?? "list",
  };
  const navigation = {
    route: { kind: "inbox" },
    navigate: vi.fn(),
    openConversation: vi.fn(),
  } as unknown as NavigationValue;
  const workspace = {
    bots: [],
    groups: [],
    conversations: [],
    refresh: vi.fn(),
  } as unknown as WorkspaceValue;

  await act(async () => {
    root.render(
      <SettingsContext.Provider
        value={{
          t,
          language: "en",
          theme: settings.theme,
          network: undefined,
          settings,
          update: vi.fn(async () => {}),
        }}
      >
        <RpcContext.Provider
          value={{
            peer,
            state: "ready",
            consumeNavigation: () => undefined,
          }}
        >
          <NavigationContext.Provider value={navigation}>
            <WorkspaceContext.Provider value={workspace}>
              {renderTree(calls)}
            </WorkspaceContext.Provider>
          </NavigationContext.Provider>
        </RpcContext.Provider>
      </SettingsContext.Provider>,
    );
  });

  const buttonByText = (matcher: string | RegExp) => {
    const match = Array.from(document.querySelectorAll("button")).find((button) => {
      const text = button.textContent?.trim() ?? "";
      return typeof matcher === "string" ? text === matcher : matcher.test(text);
    });
    assert(match, `Expected button matching ${String(matcher)}`);
    return match;
  };

  const dayButton = (labelFragment: string) => {
    const match = Array.from(container.querySelectorAll("button")).find((button) =>
      (button.getAttribute("aria-label") ?? "").includes(labelFragment),
    );
    assert(match, `Expected day button containing "${labelFragment}"`);
    return match;
  };

  return { container, document, window, calls, buttonByText, dayButton };
}

describe("overnight to-do date refresh", () => {
  it("computes delay until just after local midnight", () => {
    const oneMinuteBefore = new Date(2026, 11, 31, 23, 59, 0, 0);
    expect(msUntilNextLocalMidnight(oneMinuteBefore)).toBe(60_050);
  });

  it("saves Jan 2 for Tomorrow and Jan 1 for Today after staying open overnight", async () => {
    function Harness() {
      const [editing, setEditing] = useState(false);
      return (
        <PersonalTodoRow
          todo={makeTodo()}
          editing={editing}
          onStartEdit={() => setEditing(true)}
          onStopEdit={() => setEditing(false)}
          onChanged={async () => {}}
          onDelete={() => {}}
          onHandedOff={() => {}}
          onReclaim={() => {}}
          close={() => {}}
        />
      );
    }

    const { calls, buttonByText } = await mountWithClock(new Date(2026, 11, 31, 23, 59, 0), () => (
      <Harness />
    ));

    // Cross local midnight into Jan 1, 2027 00:01.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    });

    await act(async () => {
      buttonByText("Renew passport").click();
    });
    await act(async () => {
      buttonByText("Tomorrow").click();
    });
    await act(async () => {
      buttonByText(/^Done/).click();
    });

    const firstUpdate = calls.find((entry) => entry.method === "personalTodos.update");
    expect(firstUpdate?.params).toMatchObject({ id: "todo-1", dueAt: "2027-01-02" });

    // Re-open and choose Today -> must save 2027-01-01, not 2026-12-31.
    await act(async () => {
      buttonByText("Renew passport").click();
    });
    await act(async () => {
      buttonByText("Today").click();
    });
    await act(async () => {
      buttonByText(/^Done/).click();
    });

    const updates = calls.filter((entry) => entry.method === "personalTodos.update");
    expect(updates).toHaveLength(2);
    expect(updates[1]?.params).toMatchObject({ id: "todo-1", dueAt: "2027-01-01" });
  });

  it("preserves an unsaved draft edit overnight and avoids duplicate keys on Thu/Sun collisions", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => errorSpy.mockRestore());

    function Harness() {
      const [editing, setEditing] = useState(true);
      return (
        <PersonalTodoRow
          todo={makeTodo({ dueAt: "2026-12-20" })}
          editing={editing}
          onStartEdit={() => setEditing(true)}
          onStopEdit={() => setEditing(false)}
          onChanged={async () => {}}
          onDelete={() => {}}
          onHandedOff={() => {}}
          onReclaim={() => {}}
          close={() => {}}
        />
      );
    }

    // Thursday Dec 31: Tomorrow and Friday both resolve to 2027-01-01.
    const { container, calls, buttonByText } = await mountWithClock(
      new Date(2026, 11, 31, 23, 59, 0),
      () => <Harness />,
    );

    expect(container.textContent).toContain("Friday 1/1");

    // Make an unsaved draft change (Next Mon -> 2027-01-04) before midnight.
    await act(async () => {
      buttonByText(/^Next Mon/).click();
    });

    // Midnight rollover refreshes the Friday chip label while keeping the unsaved draft date intact.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    });
    expect(container.textContent).toContain("Friday 1/8");

    // Also advance to Sunday Jan 3 where Tomorrow and Next Monday both resolve to 2027-01-04.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 24 * 60 * 60 * 1000);
    });
    const duplicateKeyErrors = errorSpy.mock.calls.filter((args) =>
      args.some((arg) => typeof arg === "string" && arg.includes("same key")),
    );
    expect(duplicateKeyErrors).toHaveLength(0);

    // Save -> persists the unsaved pre-midnight draft choice (2027-01-04), not the original 2026-12-20.
    await act(async () => {
      buttonByText(/^Done/).click();
    });
    const firstUpdate = calls.find((entry) => entry.method === "personalTodos.update");
    expect(firstUpdate?.params).toMatchObject({ id: "todo-1", dueAt: "2027-01-04" });
  });

  it("recovers after system sleep via window focus even before timers catch up", async () => {
    function Harness() {
      const [editing, setEditing] = useState(true);
      return (
        <PersonalTodoRow
          todo={makeTodo()}
          editing={editing}
          onStartEdit={() => setEditing(true)}
          onStopEdit={() => setEditing(false)}
          onChanged={async () => {}}
          onDelete={() => {}}
          onHandedOff={() => {}}
          onReclaim={() => {}}
          close={() => {}}
        />
      );
    }

    const { container, window, calls, buttonByText } = await mountWithClock(
      new Date(2026, 11, 31, 23, 59, 0),
      () => <Harness />,
    );
    expect(container.textContent).toContain("Friday 1/1");

    // Simulate OS sleep: wall clock jumps forward without advancing timers, then window regains focus.
    vi.setSystemTime(new Date(2027, 0, 1, 9, 0, 0));
    await act(async () => {
      window.dispatchEvent(new window.Event("focus"));
    });

    expect(container.textContent).toContain("Friday 1/8");
    await act(async () => {
      buttonByText("Tomorrow").click();
    });
    await act(async () => {
      buttonByText(/^Done/).click();
    });
    const update = calls.find((entry) => entry.method === "personalTodos.update");
    expect(update?.params).toMatchObject({ id: "todo-1", dueAt: "2027-01-02" });
  });

  it("advances untouched calendar selection across midnight and saves live Tomorrow in the move menu", async () => {
    const { container, calls, buttonByText, dayButton } = await mountWithClock(
      new Date(2026, 11, 31, 23, 59, 0),
      () => <PersonalTodoList close={() => {}} onPendingOpenTodo={() => {}} />,
      { personalTodoView: "calendar", openRows: [makeTodo()] },
    );

    expect(dayButton("December 31").getAttribute("aria-pressed")).toBe("true");

    // Open the undated item's move menu before midnight.
    const moveBtn = container.querySelector('button[aria-label="Move to…"]');
    assert(moveBtn instanceof window.HTMLButtonElement);
    await act(async () => {
      moveBtn.click();
    });

    // Roll past midnight while the calendar and menu remain open.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    });

    // Untouched selection advanced directly to January 1, 2027.
    expect(dayButton("January 1").getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      buttonByText("Tomorrow").click();
    });

    const update = calls.find((entry) => entry.method === "personalTodos.update");
    expect(update?.params).toMatchObject({ id: "todo-1", dueAt: "2027-01-02" });
  });

  it("preserves a manually selected date across multiple midnights until Today is clicked", async () => {
    const { buttonByText, dayButton } = await mountWithClock(
      new Date(2026, 11, 22, 23, 59, 0),
      () => <PersonalTodoList close={() => {}} onPendingOpenTodo={() => {}} />,
      { personalTodoView: "calendar", openRows: [makeTodo()] },
    );

    // Manually select tomorrow (December 23).
    await act(async () => {
      dayButton("December 23").click();
    });
    expect(dayButton("December 23").getAttribute("aria-pressed")).toBe("true");

    // First midnight (Dec 23 becomes today) -> manual selection stays on December 23.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    });
    expect(dayButton("December 23").getAttribute("aria-pressed")).toBe("true");

    // Second midnight (Dec 24 becomes today) -> manual selection STILL stays on December 23.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    });
    expect(dayButton("December 23").getAttribute("aria-pressed")).toBe("true");

    // Clicking the Today pill re-enables following today (Dec 24 -> Dec 25 across the next midnight).
    await act(async () => {
      buttonByText("Today").click();
    });
    expect(dayButton("December 24").getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    });
    expect(dayButton("December 25").getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps an active calendar note editor open and preserves its unsaved draft across midnight", async () => {
    const { container, document, calls, buttonByText, dayButton } = await mountWithClock(
      new Date(2026, 11, 23, 23, 59, 0),
      () => <PersonalTodoList close={() => {}} onPendingOpenTodo={() => {}} />,
      {
        personalTodoView: "calendar",
        openRows: [makeTodo({ title: "Submit expenses", dueAt: "2026-12-23" })],
      },
    );

    // Open the December 23 note's action menu and enter Edit before midnight.
    const actionsBtn = container.querySelector('button[aria-label="To-do actions"]');
    assert(actionsBtn instanceof window.HTMLButtonElement);
    await act(async () => {
      actionsBtn.click();
    });
    await act(async () => {
      buttonByText("Edit to-do").click();
    });

    const dialog = document.querySelector("dialog");
    assert(dialog, "Expected PersonalTodoEditor dialog to be open");
    const mintSwatch = dialog.querySelector('button[data-todo-color="mint"]');
    assert(mintSwatch instanceof window.HTMLButtonElement);

    // Mutate the editor draft (change color from apricot -> mint) without saving yet.
    await act(async () => {
      mintSwatch.click();
    });
    expect(mintSwatch.getAttribute("aria-pressed")).toBe("true");

    // Cross midnight: calendar selection advances to Dec 24, but the open editor MUST stay mounted with its draft.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    });
    expect(dayButton("December 24").getAttribute("aria-pressed")).toBe("true");
    const stillOpenMint = document.querySelector('dialog button[data-todo-color="mint"]');
    assert(stillOpenMint instanceof window.HTMLButtonElement);
    expect(stillOpenMint.getAttribute("aria-pressed")).toBe("true");

    // Submitting saves the modified draft.
    const form = document.querySelector("dialog form");
    assert(form);
    await act(async () => {
      form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    });

    const update = calls.find((entry) => entry.method === "personalTodos.update");
    expect(update?.params).toMatchObject({
      id: "todo-1",
      title: "Submit expenses",
      color: "mint",
      dueAt: "2026-12-23",
    });
  });
});
