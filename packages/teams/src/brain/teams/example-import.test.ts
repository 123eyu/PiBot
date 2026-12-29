import { readFileSync } from "node:fs";
import { DEFAULT_PERMISSION_LEVELS } from "@pibot/protocol";
import { createRedactor } from "@pibot/secrets";
import { GroupsRepo, openDatabase, runMigrations } from "@pibot/storage";
import { expect, it } from "vitest";
import { TeamsRepo } from "../../store/teams.ts";
import { parseTeamBytes, tightenTemplate } from "./team-import.ts";

it.each(["code-review", "local-research", "ops-approval"])("imports the %s example", (slug) => {
  const bytes = readFileSync(
    new URL(`../../../../../examples/teams/${slug}/${slug}.pibot`, import.meta.url),
  );
  const db = openDatabase(":memory:");
  try {
    runMigrations(db);
    const repo = new TeamsRepo(db, (text) => text);
    for (const language of ["zh", "en"] as const) {
      const parsed = parseTeamBytes(bytes, language, createRedactor());
      const { template } = tightenTemplate(parsed.template, DEFAULT_PERMISSION_LEVELS);
      const preview = repo.preview(JSON.stringify(template), [], null);
      expect(preview.template.groups).toHaveLength(1);
      for (const bot of preview.template.bots) {
        expect(bot.permissionOverrides.send_out).toBe("never");
        expect(Object.values(bot.permissionOverrides)).not.toContain("always");
      }
      const result = repo.importPreview(preview.previewId, slug);
      const group = new GroupsRepo(db).get(result.groupIds[0] ?? "");
      expect(group?.members.map((m) => m.botId).sort()).toEqual([...result.botIds].sort());
      expect(group?.coordinatorBotId).toBe(result.botIds[0]);
      expect(result.botIds).toHaveLength(slug === "code-review" ? 3 : 2);
    }
  } finally {
    db.close();
  }
});
