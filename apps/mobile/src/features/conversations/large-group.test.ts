import { mentionOptions, pickedMentions } from "@pibot/client-core";
import type { Bot, Group } from "@pibot/protocol";
import { expect, it } from "vitest";
import { PhoneStore, storeKeys } from "../../storage/phone-store.ts";
import type { LocalData } from "../../storage/types.ts";
import { CachedConversationsSchema, groupRow } from "./model.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = "2026-11-30T00:00:00.000Z";

it("round-trips an ordered eight-member roster across a cold cache read and membership refresh", async () => {
  const bots = Array.from(
    { length: 8 },
    (_, i) =>
      ({
        id: uuid(i + 1),
        name: `Member ${i + 1}`,
        avatarShape: "blob",
        avatarColor: "orange",
        avatarEyes: "marks",
      }) as Bot,
  );
  const ids = bots.map(({ id }) => id);
  const directory = new Map(bots.map((bot) => [bot.id, bot]));
  const group = {
    id: uuid(10),
    name: "Large group",
    conversationId: uuid(11),
    updatedAt: at,
    members: ids.map((botId, position) => ({ botId, position, joinedAt: at })).reverse(),
  } as Group;
  const rows = new Map<string, string>();
  const data: LocalData = {
    async get(key) {
      const json = rows.get(key);
      return json === undefined ? undefined : JSON.parse(json);
    },
    async put(key, value) {
      rows.set(key, JSON.stringify(value));
    },
    async removePrefix(prefix) {
      for (const key of rows.keys()) if (key.startsWith(prefix)) rows.delete(key);
    },
    async close() {},
  };
  const key = storeKeys.conversations(uuid(12));
  const writer = new PhoneStore(data);
  const save = async (group: Group, byId = directory) => {
    await writer.write(key, CachedConversationsSchema.parse([groupRow(group, byId)]));
    const reader = new PhoneStore(data);
    expect(reader.peek(key, CachedConversationsSchema)).toBeUndefined();
    return (await reader.read(key, CachedConversationsSchema))?.[0];
  };
  const cached = await save(group);
  expect(cached?.memberIds).toEqual(ids);
  expect(cached?.looks.map(({ name }) => name)).toEqual(bots.slice(0, 4).map(({ name }) => name));
  const members = (cached?.memberIds ?? []).flatMap((id) => directory.get(id) ?? []);
  for (const bot of bots.slice(6)) {
    const picks = mentionOptions(bot.name, members).slice(0, 6);
    expect(picks.map(({ id }) => id)).toEqual([bot.id]);
    expect(pickedMentions(`@${bot.name}`, picks, members)).toEqual([bot.id]);
  }
  const reduced = { ...group, members: group.members.filter((member) => member.botId !== ids[7]) };
  expect((await save(reduced))?.memberIds).toEqual(ids.slice(0, 7));
  expect((await save(group, new Map()))?.memberIds).toEqual(ids);
  expect(
    CachedConversationsSchema.safeParse([{ ...cached, memberIds: ["not-a-uuid"] }]).success,
  ).toBe(false);
});
