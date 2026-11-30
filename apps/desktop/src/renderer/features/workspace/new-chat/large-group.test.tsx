import { createTranslator } from "@pibot/i18n";
import { Methods } from "@pibot/protocol";
import { parseHTML } from "linkedom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { assert, expect, it, vi } from "vitest";
import { TransferRecipients } from "../../chat/messages/MessageTransferParts.tsx";
import { MemberPicker } from "./MemberPicker.tsx";
import { useNewGroup } from "./use-new-group.ts";

const t = createTranslator("en");
const bots = Array.from({ length: 8 }, (_, index) => ({
  id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  name: `Member ${index + 1}`,
  avatarColor: "violet",
}));
const ids = bots.map(({ id }) => id);
const call = vi.fn();
const workspace = { bots, groups: [], refresh: vi.fn() };
vi.mock("@pibot/renderer-kit", () => ({
  avatarColors: ["violet"],
  BotAvatar: () => null,
  useT: () => t,
  useRpc: () => ({ peer: { call } }),
  useNavigation: () => ({ navigate: vi.fn() }),
  useWorkspace: () => workspace,
  useAction: () => ({ busy: false, run: async (work: () => unknown) => work() }),
}));
vi.mock("../profile/catalog.ts", () => ({ useCatalog: () => ({ models: [] }) }));

async function withDom(
  run: (
    container: HTMLElement,
    root: ReturnType<typeof createRoot>,
    window: ReturnType<typeof parseHTML>["window"],
  ) => Promise<void>,
) {
  const { window, document } = parseHTML("<html><body><div></div></body></html>");
  const container = document.body.querySelector("div");
  assert(container);
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("Element", window.Element);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const getById = document.getElementById.bind(document);
  const scroll = vi.spyOn(document, "getElementById").mockImplementation((id) => {
    const element = getById(id);
    if (element && !element.scrollIntoView) element.scrollIntoView = () => {};
    return element;
  });
  const root = createRoot(container);
  try {
    await run(container, root, window);
  } finally {
    await act(async () => root.unmount());
    scroll.mockRestore();
    vi.unstubAllGlobals();
  }
}

it("submits all eight members after manual and keyboard selection", async () => {
  call.mockClear();
  function Picker() {
    const state = useNewGroup();
    return (
      <>
        <MemberPicker state={state} />
        <button type="button" onClick={state.createGroup}>
          Create test group
        </button>
      </>
    );
  }
  await withDom(async (container, root, window) => {
    await act(async () => root.render(<Picker />));
    const search = container.querySelector("input");
    assert(search);
    const options = [...container.querySelectorAll<HTMLButtonElement>("button[role=option]")];
    for (const option of options.slice(0, 6)) await act(async () => option.click());
    const keydown = async (key: string) => {
      const event = Object.assign(
        new window.Event("keydown", { bubbles: true, cancelable: true }),
        { key },
      );
      await act(async () => {
        search.dispatchEvent(event);
      });
    };
    for (let i = 0; i < 6; i++) await keydown("ArrowDown");
    await keydown("Enter");
    await keydown("ArrowDown");
    await keydown("Enter");
    expect(options.map((option) => option.getAttribute("aria-selected"))).toEqual(
      Array(8).fill("true"),
    );
    const create = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Create test group",
    );
    assert(create);
    await act(async () => create.click());
    expect(call).toHaveBeenCalledWith("groups.create", expect.objectContaining({ botIds: ids }));
  });
});

it("validates eight default transfer authors and keeps seventh and eighth recipients selectable", async () => {
  const selectionHash = "a".repeat(64);
  const { defaultBotIds } = Methods["messages.selection"].result.parse({
    hash: selectionHash,
    count: 8,
    preview: "Eight authors",
    defaultBotIds: ids,
    attachmentCount: 0,
  });
  const setPicked = vi.fn();
  const picker = (picked: string[]) => (
    <TransferRecipients
      data={workspace as unknown as Parameters<typeof TransferRecipients>[0]["data"]}
      createGroup
      busy={false}
      query=""
      setQuery={() => {}}
      picked={picked}
      setPicked={setPicked}
      target=""
      setTarget={() => {}}
    />
  );
  await withDom(async (container, root) => {
    await act(async () => root.render(picker(defaultBotIds)));
    const boxes = [...container.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(boxes).toHaveLength(8);
    expect(boxes.every((box) => box.checked && !box.disabled)).toBe(true);
    await act(async () => root.render(picker(defaultBotIds.slice(0, 6))));
    expect(boxes.slice(6).map((box) => [box.checked, box.disabled])).toEqual([
      [false, false],
      [false, false],
    ]);
  });
  const destination = {
    kind: "newGroup",
    name: "Forwarded",
    botIds: defaultBotIds,
    coordinatorBotId: ids[0],
  };
  const request = {
    conversationId: ids[0],
    messageIds: ids,
    requestId: ids[1],
    selectionHash,
    destination,
  };
  expect(Methods["messages.transfer"].params.parse(request).destination).toEqual(destination);
  expect(
    Methods["messages.transfer"].params.safeParse({
      ...request,
      destination: { ...destination, botIds: [...ids, ids[0]] },
    }).success,
  ).toBe(false);
});
