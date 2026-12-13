import type { Page } from "../../cdp/page.ts";
import { chooseDisplayPreference, readDisplayPreferences } from "./display-preferences.ts";
import type { FlowScriptEnv as ScriptEnv, FlowStepFn as StepFn } from "./routine-fixes.ts";

/** Run on two isolated fixtures with --arg empty / present; never mutates archive data. Present fixture needs active non-main Bot/group and archived Bot/group. */
export default async function run(page: Page, step: StepFn, env: ScriptEnv) {
  const mode = env.args[0];
  if (mode !== "empty" && mode !== "present")
    throw new Error(
      "archive_fixture_required: use --arg empty or --arg present on matching isolated data",
    );
  await page.waitForApp();
  await page.waitFor("workspace.inboxShort", 60_000);
  const { language, theme } = await readDisplayPreferences(page);
  await page.key("Escape");
  try {
    for (const lang of ["zh", "en"]) {
      for (const appearance of ["light", "dark"]) {
        await chooseDisplayPreference(page, "language", lang);
        await chooseDisplayPreference(page, "theme", appearance);
        const oldEntry =
          await page.eval<boolean>(`[...document.querySelectorAll('[role="menuitem"]')]
          .some(el => ${JSON.stringify(page.texts("workspace.archivedBots"))}.includes(el.textContent.trim()))`);
        if (oldEntry) throw new Error("Archive remains in avatar menu");
        await page.key("Escape");
        if (mode === "present") {
          for (const kind of ["dm", "group"]) {
            await page.pointer(`[data-sidebar-key^="${kind}:"]:not([data-main-bot])`, "right");
            await step(`archive-menu-${kind}-${lang}-${appearance}`, async () => {
              const labels = await page.eval<string[]>(
                `[...document.querySelectorAll('[role="menuitem"]')].map(el => el.textContent.trim())`,
              );
              if (!labels.some((label) => page.texts("workspace.archiveBot").includes(label)))
                throw new Error("Archive action missing");
              if (
                ["common.delete", "group.dissolve", "workspace.deletePermanently"].some((key) =>
                  labels.some((label) => page.texts(key).includes(label)),
                )
              )
                throw new Error("Active sidebar exposes permanent deletion");
              return "Only reversible archive action";
            });
            await page.key("Escape");
          }
        }
        await step(`archive-sidebar-${mode}-${lang}-${appearance}`, async () => {
          const label = await page.eval<string | null>(
            'document.querySelector("[data-sidebar-archive]")?.textContent ?? null',
          );
          if (mode === "empty" ? label !== null : !label || !/[1-9]\d*/u.test(label))
            throw new Error("Archive presence/count does not match fixture");
          return mode === "empty" ? "No archive row" : "Archive count visible";
        });
        if (mode === "present") {
          await page.pointer("[data-sidebar-archive]");
          await page.settle(400);
          await step(`archive-sections-${lang}-${appearance}`, async () => {
            const framed = await page.eval<boolean>(`(() => {
            const dialog = [...document.querySelectorAll("dialog[open]")].at(-1);
            if (!dialog) return false;
            const rect = dialog.getBoundingClientRect();
            return Math.abs(rect.left + rect.width / 2 - innerWidth / 2) < 4
              && Math.abs(rect.top + rect.height / 2 - innerHeight / 2) < 4
              && parseFloat(getComputedStyle(dialog).borderTopLeftRadius) > 0;
          })()`);
            if (!framed) throw new Error("Archive list is not centred with its dialog frame");
            await page.waitFor("workspace.archivedBots");
            await page.waitFor("workspace.deletePermanently", 15000);
            await page.waitFor("workspace.dissolveArchived", 15000);
            if (!(await page.has("group.archived"))) throw new Error("Group section missing");
            if (
              !(await page.has("workspace.deletePermanently")) ||
              !(await page.has("workspace.dissolveArchived"))
            )
              throw new Error("Permanent archive actions missing");
            const countdown = await page.eval<string>(
              `document.querySelector('[data-archived-bot] small')?.textContent ?? ''`,
            );
            if (!/\d+/u.test(countdown))
              throw new Error("Bot automatic deletion countdown missing");
            return "Bot/group actions and automatic deletion countdown";
          });
          for (const [selector, key] of [
            ["[data-archived-bot]", "workspace.deletePermanently"],
            ["[data-archived-group]", "workspace.dissolveArchived"],
          ] as const) {
            const clicked = await page.eval<boolean>(`(() => {
              const row = document.querySelector(${JSON.stringify(selector)});
              const button = [...(row?.querySelectorAll('button') ?? [])].find(el => ${JSON.stringify(page.texts(key ?? ""))}.includes(el.textContent.trim()));
              if (!button) return false; button.click(); return true;
            })()`);
            if (!clicked) throw new Error("Archive fixture row missing");
            await page.waitFor("workspace.confirmPermanent");
            await step(
              `archive-confirm-${selector.includes("bot") ? "bot" : "group"}-${lang}-${appearance}`,
              async () => "Irreversible deletion requires confirmation",
            );
            await page.click("common.cancel");
            await page.settle(400);
          }
          await page.key("Escape");
          await page.settle(400);
        }
      }
    }
  } finally {
    await chooseDisplayPreference(page, "language", language);
    await chooseDisplayPreference(page, "theme", theme);
    await page.key("Escape");
  }
}
