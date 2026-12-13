import type { Page } from "../../cdp/page.ts";
import { memoryOwnership } from "./memory-ownership.ts";
import type { FlowScriptEnv as ScriptEnv, FlowStepFn as StepFn } from "./routine-fixes.ts";

/** Read-only screenshots on an isolated fixture; run in both languages and themes.
 * Default: About you dialog (user scope only). Run with each language/theme preset.
 * args[0]: retained placeholder for older commands; no scope picker remains.
 * args[1]: "edit" opens an inline draft (Escape cancels), "menu" opens row actions,
 * "empty" requires an empty user scope; default captures the populated list and history.
 * "undo" requires a retained automatic operation, including a deleted memory.
 * "ownership" instead checks the Bot panel and avatar entry; args[2] is the Bot name,
 * args[3] the known total user memory count (active + archived, positive).
 * No imports or mutations.
 */
export default async function memorySettings(page: Page, step: StepFn, env: ScriptEnv) {
  if (env.args[1] === "ownership") {
    await page.waitFor("workspace.inboxShort", 30_000);
    await memoryOwnership(page, step, env.args[2] ?? "", env.args[3] ?? "");
    await page.key("Escape");
    return;
  }
  await step("memory-settings-has-no-memory", async () => {
    await page.waitFor("workspace.inboxShort", 30_000);
    for (let index = 0; index < 3; index++) await page.key("Escape");
    await page.pointer("[data-settings-trigger]");
    const removed = await page.eval<boolean>(`(() => {
      const labels = ${JSON.stringify(page.texts("memorySettings.title"))};
      return ![...document.querySelectorAll('dialog[open] nav button')]
        .some(el => labels.includes(el.textContent.trim()));
    })()`);
    if (!removed) throw new Error("settings_memory_entry_still_present");
    await page.key("Escape");
    await page.settle(500);
  });
  await step("memory-about-you-menu", async () => {
    await page.click("appMenu.title");
    const positioned = await page.eval<boolean>(`(() => {
      const labels = ${JSON.stringify(page.texts("appMenu.aboutYou"))};
      const profile = ${JSON.stringify(page.texts("appMenu.profile"))};
      const items = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')];
      const at = items.findIndex(el => labels.includes(el.getAttribute('aria-label')));
      return at >= 0 && !!items[at].querySelector('svg')
        && !!items[at].querySelector('[role="status"]')
        && at === 1 && profile.some(name => items[0]?.textContent.trim().startsWith(name));
    })()`);
    if (!positioned) throw new Error("about_you_menu_position_or_icon_missing");
  });
  await step("memory-about-you-dialog", async () => {
    await page.click("appMenu.aboutYou");
    await page.waitFor("memorySettings.moreMenu");
    await page.settle(400);
    const scoped = await page.eval<boolean>(`(() => {
      const dialog = document.querySelector('dialog[open][data-app-dialog="about-you"]');
      if (!dialog) return false;
      const rect = dialog.getBoundingClientRect();
      if (Math.abs(rect.left + rect.width / 2 - innerWidth / 2) >= 4
        || Math.abs(rect.top + rect.height / 2 - innerHeight / 2) >= 4
        || parseFloat(getComputedStyle(dialog).borderTopLeftRadius) === 0) return false;
      return !!dialog.querySelector('[data-memory-scope="user"][data-memory-owner="user"]')
        && dialog.querySelectorAll('[data-memory-scope]').length === 1;
    })()`);
    if (!scoped) throw new Error("about_you_scope_or_dialog_frame_missing");
    await page.settle(500);
  });
  if (env.args[1] === "empty") {
    await step("memory-empty", async () => {
      await page.waitFor("memorySettings.emptyUser");
      await page.click("memorySettings.moreMenu");
      await page.settle(300);
    });
    await page.key("Escape");
    await page.key("Escape");
    return;
  }
  if (env.args[1] === "edit") {
    await step("memory-inline-edit", async () => {
      const opened = await page.eval<boolean>(
        `(() => { const button = document.querySelector('[data-app-dialog="about-you"] [data-memory-entry] > div > button'); if (!button) return false; button.click(); return true; })()`,
      );
      if (!opened) throw new Error("fixture_memory_entry_required");
      await page.waitFor("common.save");
    });
    await page.key("Escape");
    const stillOpen = await page.eval<boolean>(
      `!!document.querySelector('dialog[open][data-app-dialog="about-you"]') && !document.querySelector('[data-memory-editor]')`,
    );
    if (!stillOpen) throw new Error("escape_must_only_cancel_memory_edit");
    await page.key("Escape");
    return;
  }
  if (env.args[1] === "menu") {
    await step("memory-entry-menu", async () => {
      const opened = await page.eval<boolean>(
        `(() => { const summary = document.querySelector('[data-app-dialog="about-you"] [data-memory-entry] summary'); if (!summary) return false; summary.click(); return true; })()`,
      );
      if (!opened) throw new Error("fixture_memory_entry_required");
      await page.waitFor("memorySettings.archive");
    });
    await page.key("Escape");
    await page.key("Escape");
    return;
  }
  if (env.args[1] === "undo")
    await step("memory-persistent-undo", async () => {
      await page.click("memorySettings.moreMenu");
      await page.click("memorySettings.undoable");
      await page.waitFor("memorySettings.undoable");
      await page.waitFor("memorySettings.undo");
      const visible = await page.eval<boolean>(`(() => {
        const area = document.querySelector('[data-app-dialog="about-you"] [data-memory-undo]');
        if (!area?.querySelector('article button')) return false;
        area.scrollIntoView({block: 'center'}); return true;
      })()`);
      if (!visible) throw new Error("fixture_reversible_automatic_operation_required");
      await page.settle(500);
    });
  await step("memory-sources-and-history", async () => {
    const summary = await page.eval<boolean>(
      `(() => { const el = document.querySelector('[data-app-dialog="about-you"] [data-memory-entry] summary'); if (!el) return false; el.click(); return true; })()`,
    );
    if (!summary) throw new Error("fixture_memory_entry_required");
    const opened = await page.eval<boolean>(`(() => {
      const labels = ${JSON.stringify(page.texts("memorySettings.details"))};
      const button = [...document.querySelectorAll('[data-app-dialog="about-you"] [data-memory-entry] button')]
        .find(el => labels.includes(el.textContent.trim()));
      if (!button) return false;
      button.click(); return true;
    })()`);
    if (!opened) throw new Error("fixture_memory_entry_required");
    await page.waitFor("memorySettings.historyNote");
    await page.settle(500);
  });
  await page.key("Escape");
}
