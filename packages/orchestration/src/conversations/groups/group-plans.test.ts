import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { GroupDynamicPlans } from "./group-plans.ts";
import type { GroupService } from "./group-service.ts";

it("rejects the old confirmation card and treats repeated Start on the current receipt as a read", async () => {
  using db = new DatabaseSync(":memory:");
  const group = { id: "group", conversationId: "topic", coordinatorBotId: "coordinator" };
  const plans = new GroupDynamicPlans({
    deps: { db },
    active: () => group,
    cycles: { get: () => ({ cycleId: "cycle" }) },
  } as unknown as GroupService);
  type Entry = NonNullable<ReturnType<typeof plans.repo.get>>;
  const entry = (id: string, status: Entry["card"]["status"]) =>
    ({
      message: { id, conversationId: group.conversationId, botId: group.coordinatorBotId },
      card: { id, groupId: group.id, cycleId: "cycle", status },
    }) as Entry;
  const old = entry("before-modify", "modify");
  const current = entry("after-modify", "started");
  vi.spyOn(plans.repo, "get").mockImplementation((id) =>
    id === old.message.id ? old : id === current.message.id ? current : undefined,
  );
  vi.spyOn(plans.repo, "forCycle").mockReturnValue(current);
  vi.spyOn(plans.repo, "attemptState").mockReturnValue(undefined);
  const update = vi.spyOn(plans.repo, "update");
  const signal = new AbortController().signal;
  const start = (messageId: string) =>
    plans.resolve({ groupId: group.id, messageId, decision: "start" }, signal);

  await expect(start(old.message.id)).rejects.toThrow("group_plan_stale");
  await expect(
    Promise.all([start(current.message.id), start(current.message.id)]),
  ).resolves.toEqual([current.card, current.card]);
  expect(update).not.toHaveBeenCalled();
});
