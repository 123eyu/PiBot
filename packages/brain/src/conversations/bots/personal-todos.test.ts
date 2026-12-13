import {
  type KernelMethodParams,
  type KernelMethodResults,
  PersonalTodoMethods,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol-base";
import { BotsRepo, openDatabase, PersonalTodosRepo, runMigrations } from "@pibot/storage";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KernelRegisterRpc } from "../../core/business-rpc.ts";
import type { LocalService } from "../../local-service.ts";
import { registerPersonalTodoRpc } from "./personal-todos.ts";

type MergeParams = KernelMethodParams["personalTodos.merge"];
type MergeResult = KernelMethodResults["personalTodos.merge"];

function createHarness() {
  const db = openDatabase(":memory:");
  runMigrations(db);
  new BotsRepo(db).create({
    name: "Pi",
    isMain: true,
    avatarShape: "circle",
    avatarColor: "orange",
    avatarEyes: "round",
    modelProvider: null,
    modelId: null,
    thinkingLevel: "off",
    systemPrompt: "",
  });
  const emit = vi.fn();
  const auditAppend = vi.fn();
  const local = {
    deps: {
      db,
      peer: { emit },
      redactor: { redact: (text: string) => text },
    },
    approvals: {
      audit: { append: auditAppend },
    },
  } as unknown as LocalService;

  const handlers = new Map<string, (params: unknown, context: unknown) => Promise<unknown>>();
  const register: KernelRegisterRpc = (method, action) => {
    handlers.set(method, action as (params: unknown, context: unknown) => Promise<unknown>);
  };
  registerPersonalTodoRpc(register, local);

  const callMerge = async (params: MergeParams): Promise<MergeResult> => {
    const handler = handlers.get("personalTodos.merge");
    if (!handler) throw new Error("missing personalTodos.merge handler");
    const raw = await handler(params, { signal: new AbortController().signal });
    return PersonalTodoMethods["personalTodos.merge"].result.parse(raw);
  };

  return {
    db,
    repo: new PersonalTodosRepo(db),
    emit,
    auditAppend,
    callMerge,
  };
}

function seedTodo(
  harness: ReturnType<typeof createHarness>,
  fields: {
    title: string;
    dueAt: string | null;
    endAt?: string | null;
    color?:
      | "coral"
      | "apricot"
      | "lemon"
      | "mint"
      | "sky"
      | "lavender"
      | "blossom"
      | "stone"
      | null;
    sticker?: "phone" | "cake" | "plane" | null;
    updatedAt: string;
  },
) {
  const created = harness.repo.create(
    {
      title: fields.title,
      dueAt: fields.dueAt,
      endAt: fields.endAt ?? null,
      color: fields.color ?? "sky",
      sticker: fields.sticker ?? null,
      sourceBotId: null,
      sourceConversationId: null,
    },
    "seed-1",
  );
  harness.db
    .prepare("UPDATE personal_todos SET updated_at=? WHERE id=?")
    .run(fields.updatedAt, created.id);
  const row = harness.repo.get(created.id);
  if (!row) throw new Error("seeded todo missing");
  return row;
}

const dbs: Array<{ close(): void }> = [];
afterEach(() => {
  while (dbs.length) dbs.pop()?.close();
});

describe("personalTodos.merge", () => {
  it("merges non-conflicting fields and compatible date edits", async () => {
    const harness = createHarness();
    dbs.push(harness.db);
    const current = seedTodo(harness, {
      title: "Trip",
      dueAt: "2026-12-10",
      endAt: "2026-12-16",
      color: "mint",
      updatedAt: "2026-12-10T10:00:00.000Z",
    });

    const result = await harness.callMerge({
      id: current.id,
      before: {
        title: "Trip",
        dueAt: "2026-12-10",
        endAt: "2026-12-15",
        color: "sky",
        sticker: null,
      },
      fields: {
        title: "Kyoto Trip",
        dueAt: "2026-12-08",
        endAt: "2026-12-15",
        color: "sky",
        sticker: "plane",
      },
      editedAt: "2026-12-10T09:00:00.000Z",
    });

    expect(result.conflicts).toEqual([]);
    expect(result.todo).toMatchObject({
      title: "Kyoto Trip",
      dueAt: "2026-12-08",
      endAt: "2026-12-16",
      color: "mint",
      sticker: "plane",
    });
  });

  it("resolves crossed dueAt/endAt edits in favour of the phone when the phone edit is later", async () => {
    const harness = createHarness();
    dbs.push(harness.db);
    // Computer shortened endAt 15 -> 12; phone moved dueAt 10 -> 14 and renamed the title.
    const current = seedTodo(harness, {
      title: "Trip",
      dueAt: "2026-12-10",
      endAt: "2026-12-12",
      color: "mint",
      updatedAt: "2026-12-10T10:00:00.000Z",
    });

    const result = await harness.callMerge({
      id: current.id,
      before: {
        title: "Trip",
        dueAt: "2026-12-10",
        endAt: "2026-12-15",
        color: "sky",
        sticker: null,
      },
      fields: {
        title: "Kyoto Trip",
        dueAt: "2026-12-14",
        endAt: "2026-12-15",
        color: "sky",
        sticker: null,
      },
      editedAt: "2026-12-10T11:00:00.000Z",
    });

    expect(result.todo).toMatchObject({
      title: "Kyoto Trip",
      dueAt: "2026-12-14",
      endAt: "2026-12-15",
      color: "mint",
    });
    expect(result.conflicts).toEqual([{ field: "endAt", kept: "phone", other: "2026-12-12" }]);
  });

  it("resolves crossed dueAt/endAt edits in favour of the computer when the computer edit is later", async () => {
    const harness = createHarness();
    dbs.push(harness.db);
    const current = seedTodo(harness, {
      title: "Trip",
      dueAt: "2026-12-10",
      endAt: "2026-12-12",
      color: "mint",
      updatedAt: "2026-12-10T12:00:00.000Z",
    });

    const result = await harness.callMerge({
      id: current.id,
      before: {
        title: "Trip",
        dueAt: "2026-12-10",
        endAt: "2026-12-15",
        color: "sky",
        sticker: null,
      },
      fields: {
        title: "Kyoto Trip",
        dueAt: "2026-12-14",
        endAt: "2026-12-15",
        color: "sky",
        sticker: null,
      },
      editedAt: "2026-12-10T11:00:00.000Z",
    });

    expect(result.todo).toMatchObject({
      title: "Kyoto Trip",
      dueAt: "2026-12-10",
      endAt: "2026-12-12",
      color: "mint",
    });
    expect(result.conflicts).toEqual([{ field: "dueAt", kept: "computer", other: "2026-12-14" }]);
  });

  it("does not rewrite the row when a losing date-range edit leaves every field unchanged", async () => {
    const harness = createHarness();
    dbs.push(harness.db);
    const current = seedTodo(harness, {
      title: "Trip",
      dueAt: "2026-12-10",
      endAt: "2026-12-12",
      updatedAt: "2026-12-10T12:00:00.000Z",
    });

    const result = await harness.callMerge({
      id: current.id,
      before: {
        title: "Trip",
        dueAt: "2026-12-10",
        endAt: "2026-12-15",
        color: "sky",
        sticker: null,
      },
      fields: {
        title: "Trip",
        dueAt: "2026-12-14",
        endAt: "2026-12-15",
        color: "sky",
        sticker: null,
      },
      editedAt: "2026-12-10T11:00:00.000Z",
    });

    expect(result.todo.updatedAt).toBe("2026-12-10T12:00:00.000Z");
    expect(result.conflicts).toEqual([{ field: "dueAt", kept: "computer", other: "2026-12-14" }]);
  });

  it("handles clearing dueAt on the phone while the computer added endAt", async () => {
    const harness = createHarness();
    dbs.push(harness.db);
    const current = seedTodo(harness, {
      title: "Trip",
      dueAt: "2026-12-10",
      endAt: "2026-12-12",
      updatedAt: "2026-12-10T10:00:00.000Z",
    });

    const computerWins = await harness.callMerge({
      id: current.id,
      before: { title: "Trip", dueAt: "2026-12-10", endAt: null, color: "sky", sticker: null },
      fields: { title: "Trip", dueAt: null, endAt: null, color: "sky", sticker: null },
      editedAt: "2026-12-10T09:00:00.000Z",
    });
    expect(computerWins.todo).toMatchObject({ dueAt: "2026-12-10", endAt: "2026-12-12" });
    expect(computerWins.conflicts).toEqual([{ field: "dueAt", kept: "computer", other: null }]);

    const phoneWins = await harness.callMerge({
      id: current.id,
      before: { title: "Trip", dueAt: "2026-12-10", endAt: null, color: "sky", sticker: null },
      fields: { title: "Trip", dueAt: null, endAt: null, color: "sky", sticker: null },
      editedAt: "2026-12-10T11:00:00.000Z",
    });
    expect(phoneWins.todo).toMatchObject({ dueAt: null, endAt: null });
    expect(phoneWins.conflicts).toEqual([{ field: "endAt", kept: "phone", other: "2026-12-12" }]);
  });

  it("avoids duplicate conflict entries when both date fields conflict with a shifted range", async () => {
    const harness = createHarness();
    dbs.push(harness.db);
    // Computer moved the whole range 10..15 -> 18..20; phone only shortened endAt 15 -> 14 later.
    const current = seedTodo(harness, {
      title: "Trip",
      dueAt: "2026-12-18",
      endAt: "2026-12-20",
      updatedAt: "2026-12-10T10:00:00.000Z",
    });

    const result = await harness.callMerge({
      id: current.id,
      before: {
        title: "Trip",
        dueAt: "2026-12-10",
        endAt: "2026-12-15",
        color: "sky",
        sticker: null,
      },
      fields: {
        title: "Trip",
        dueAt: "2026-12-10",
        endAt: "2026-12-14",
        color: "sky",
        sticker: null,
      },
      editedAt: "2026-12-10T11:00:00.000Z",
    });

    expect(result.todo).toMatchObject({ dueAt: "2026-12-10", endAt: "2026-12-14" });
    expect(result.conflicts).toEqual([
      { field: "dueAt", kept: "phone", other: "2026-12-18" },
      { field: "endAt", kept: "phone", other: "2026-12-20" },
    ]);
  });

  it("handles computer clearing dueAt and endAt while phone extends endAt later", async () => {
    const harness = createHarness();
    dbs.push(harness.db);
    const current = seedTodo(harness, {
      title: "Trip",
      dueAt: null,
      endAt: null,
      updatedAt: "2026-12-10T10:00:00.000Z",
    });

    const result = await harness.callMerge({
      id: current.id,
      before: {
        title: "Trip",
        dueAt: "2026-12-10",
        endAt: "2026-12-15",
        color: "sky",
        sticker: null,
      },
      fields: {
        title: "Trip",
        dueAt: "2026-12-10",
        endAt: "2026-12-18",
        color: "sky",
        sticker: null,
      },
      editedAt: "2026-12-10T11:00:00.000Z",
    });

    expect(result.todo).toMatchObject({ dueAt: "2026-12-10", endAt: "2026-12-18" });
    expect(result.conflicts).toEqual([
      { field: "dueAt", kept: "phone", other: null },
      { field: "endAt", kept: "phone", other: null },
    ]);
  });

  it("handles ISO datetime dueAt crossing a computer-shortened endAt", async () => {
    const harness = createHarness();
    dbs.push(harness.db);
    const current = seedTodo(harness, {
      title: "Trip",
      dueAt: "2026-12-10T09:00:00Z",
      endAt: "2026-12-11",
      updatedAt: "2026-12-10T10:00:00.000Z",
    });

    const result = await harness.callMerge({
      id: current.id,
      before: {
        title: "Trip",
        dueAt: "2026-12-10T09:00:00Z",
        endAt: "2026-12-15",
        color: "sky",
        sticker: null,
      },
      fields: {
        title: "Trip",
        dueAt: "2026-12-12T09:00:00Z",
        endAt: "2026-12-15",
        color: "sky",
        sticker: null,
      },
      editedAt: "2026-12-10T11:00:00.000Z",
    });

    expect(result.todo).toMatchObject({
      dueAt: "2026-12-12T09:00:00Z",
      endAt: "2026-12-15",
    });
    expect(result.conflicts).toEqual([{ field: "endAt", kept: "phone", other: "2026-12-11" }]);
  });

  it("rejects an invalid phone date range with invalidParams instead of an internal error", async () => {
    const harness = createHarness();
    dbs.push(harness.db);
    const current = seedTodo(harness, {
      title: "Trip",
      dueAt: "2026-12-10",
      endAt: "2026-12-15",
      updatedAt: "2026-12-10T10:00:00.000Z",
    });

    await expect(
      harness.callMerge({
        id: current.id,
        before: {
          title: "Trip",
          dueAt: "2026-12-10",
          endAt: "2026-12-15",
          color: "sky",
          sticker: null,
        },
        fields: {
          title: "Trip",
          dueAt: "2026-12-16",
          endAt: "2026-12-12",
          color: "sky",
          sticker: null,
        },
        editedAt: "2026-12-10T11:00:00.000Z",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof RpcError &&
        error.code === RpcErrorCodes.invalidParams &&
        error.message === "invalid_date_range",
    );

    expect(harness.repo.get(current.id)).toEqual(current);
    expect(harness.emit).not.toHaveBeenCalled();
    expect(harness.auditAppend).not.toHaveBeenCalled();
  });
});
