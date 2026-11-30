import { DatabaseSync } from "node:sqlite";
import type { CapabilityContext, ToolRunContext } from "@pibot/brain/kit";
import { BotsRepo, GroupsRepo, runMigrations } from "@pibot/storage";
import { expect, it, vi } from "vitest";
import { groupCard } from "./cards.ts";
import { groupManage } from "./manage.ts";

it("shows and persists the complete deduplicated roster without creating a second group on retry", async () => {
  using db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  runMigrations(db);
  const bots = new BotsRepo(db);
  const roster = Array.from({ length: 8 }, (_, index) =>
    bots.create({
      name: `Member ${index + 1}`,
      isMain: false,
      avatarShape: "blob",
      avatarColor: "orange",
      avatarEyes: "marks",
      modelProvider: null,
      modelId: null,
      thinkingLevel: "off",
      systemPrompt: "",
    }),
  );
  const describe = groupCard(db);
  const signal = new AbortController().signal;
  const context = { language: "en", signal } as ToolRunContext;
  const botIds = roster.map(({ id }) => id);
  const input = {
    action: "create",
    name: "Large group",
    members: [...botIds, roster[0]?.name],
  };
  const card = describe(context, input, "en");
  expect(card.invalid).toBeUndefined();
  expect(
    card.facts.filter((fact) => fact.label?.startsWith("Member ")).map(({ value }) => value),
  ).toEqual(roster.map(({ name }, index) => (index === 0 ? `${name} (coordinator)` : name)));
  const invalid = { ...input, members: [...input.members, "Missing"] };
  expect(describe(context, invalid, "en").invalid?.code).toBe("pi_member_unknown");

  const groups = new GroupsRepo(db);
  const create = vi.spyOn(groups, "create");
  const append = vi.fn();
  const ctx = {
    db,
    groups,
    local: { approvals: { audit: { append } } },
    redactor: { redact: (text: string) => text },
  } as unknown as CapabilityContext;
  expect((await groupManage(ctx, context, invalid)).isError).toBe(true);
  expect(groups.list()).toEqual([]);

  expect((await groupManage(ctx, context, input)).isError).toBeUndefined();
  expect((await groupManage(ctx, context, input)).isError).toBeUndefined();
  expect(create).toHaveBeenCalledTimes(1);
  expect(append).toHaveBeenCalledTimes(1);
  const persisted = new GroupsRepo(db).list();
  expect(persisted).toHaveLength(1);
  expect(persisted[0]?.members.map(({ botId }) => botId)).toEqual(botIds);
  const group = persisted[0];
  const last = roster.at(-1);
  if (!group || !last) throw new Error("Missing large-group fixture");
  groups.removeMember(group.id, last.id);
  expect(new GroupsRepo(db).list()[0]?.members.map(({ botId }) => botId)).toEqual(
    botIds.slice(0, 7),
  );
  groups.addMember(group.id, last.id);
  expect(new GroupsRepo(db).list()[0]?.members.map(({ botId }) => botId)).toEqual(botIds);
}, 30_000);
