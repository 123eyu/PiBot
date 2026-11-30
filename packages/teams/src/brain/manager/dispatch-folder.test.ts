import { DatabaseSync } from "node:sqlite";
import type { CapabilityContext, ToolRunContext } from "@pibot/brain/kit";
import { expect, it } from "vitest";
import { personSuppliedFolder } from "./dispatch-folder.ts";

it("matches complete user-entered paths in this topic, not forwarded or model text", () => {
  using db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE messages (
    conversation_id TEXT, role TEXT, content TEXT, usage TEXT, import_id TEXT
  )`);
  const write = db.prepare("INSERT INTO messages VALUES (?,?,?,?,NULL)");
  write.run("here", "user", "请用 `~/Work folder`。", '{"inputOrigin":"user"}');
  write.run("here", "user", "/forwarded", '{"inputOrigin":"user","forward":{}}');
  write.run("here", "assistant", "/invented", '{"inputOrigin":"user"}');
  write.run("elsewhere", "user", "/elsewhere", '{"inputOrigin":"user"}');
  const ctx = {
    db,
    local: { deps: { platform: "darwin", userHome: "/fixture" } },
  } as unknown as CapabilityContext;
  const turn = { conversationId: "here" } as ToolRunContext;
  expect(personSuppliedFolder(ctx, turn, "/fixture/Work folder")).toBe("/fixture/Work folder");
  for (const rejected of ["/fixture/Work", "/forwarded", "/invented", "/elsewhere"])
    expect(personSuppliedFolder(ctx, turn, rejected)).toBeUndefined();
});
