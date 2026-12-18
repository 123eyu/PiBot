import type { Page } from "../../cdp/page.ts";
import type { FlowStepFn as StepFn } from "./routine-fixes.ts";

/** Isolated fixtures only: the user count must be known and nonzero to prove scope separation. */
export async function memoryOwnership(page: Page, step: StepFn, bot: string, count: string) {
  if (!bot || !/^[1-9]\d*$/.test(count))
    throw new Error(
      "ownership requires --arg <owner label> --arg ownership --arg <Bot name> --arg <positive user count>",
    );
  let botId: string | undefined;
  const wait = async (predicate: string) => {
    for (let index = 0; index < 60; index++) {
      if (await page.eval<boolean>(predicate)) return;
      await page.settle(250);
    }
    throw new Error("memory_ownership_state_not_ready");
  };
  await step("memory-bot-panel-only", async () => {
    for (let index = 0; index < 3; index++) await page.key("Escape");
    const opened = await page.eval<boolean>(`(() => {
      const sidebar = [...document.querySelectorAll('nav')].find(el =>
        ${JSON.stringify(page.texts("sidebar.chats"))}.includes(el.getAttribute('aria-label')));
      const button = [...(sidebar?.querySelectorAll('button[aria-haspopup="menu"]') ?? [])]
        .find(el => el.innerText.split('\\n').some(line => line.trim() === ${JSON.stringify(bot)}));
      if (!button) return false; button.click(); return true;
    })()`);
    if (!opened) throw new Error("fixture_bot_required");
    await wait(
      `document.querySelector('[data-bot-panel-trigger]')?.title === ${JSON.stringify(bot)}`,
    );
    await page.eval(`document.querySelector('[data-bot-panel-trigger]').click()`);
    await page.click("workspace.panel.memory");
    await wait(
      `!!document.querySelector('[data-memory-panel="bot"] [data-memory-summary="bot"] [data-memory-scope="bot"]')`,
    );
    botId = await page.eval<string>(
      `document.querySelector('[data-memory-summary="bot"]').dataset.memoryOwner`,
    );
    const separated = await page.eval<boolean>(`(() => {
      const panel = document.querySelector('[data-memory-panel="bot"]');
      const summaries = panel?.querySelectorAll('[data-memory-summary]');
      return summaries?.length === 1 && summaries[0].dataset.memorySummary === 'bot'
        && !${JSON.stringify(page.texts("memorySettings.user"))}.some(label => panel.innerText.includes(label))
        && !panel.querySelector('[data-memory-scope="user"]');
    })()`);
    if (!separated) throw new Error("bot_panel_contains_shared_memory");
  });
  await step("memory-bot-manage-target", async () => {
    if (!botId) throw new Error("bot_memory_owner_missing");
    await wait(
      `document.querySelector('[data-memory-scope="bot"]')?.getAttribute('data-memory-owner') === ${JSON.stringify(botId)}`,
    );
    await page.waitFor("memorySettings.moreMenu");
  });
  await step("memory-avatar-about-you-count", async () => {
    for (let index = 0; index < 3; index++) await page.key("Escape");
    await page.click("appMenu.title");
    await wait(`!!document.querySelector('[data-user-memory-count]')`);
    const matches = await page.eval<boolean>(`document.querySelector('[data-user-memory-count]')
      ?.getAttribute('data-user-memory-count') === ${JSON.stringify(count)}`);
    if (!matches) throw new Error("user_memory_count_mismatch");
  });
  await step("memory-avatar-opens-about-you", async () => {
    await page.click("appMenu.aboutYou");
    await page.waitFor("memorySettings.moreMenu");
    await wait(`!!document.querySelector('[data-memory-scope="user"][data-memory-owner="user"]')`);
    const isolated = await page.eval<boolean>(`(() => {
      const dialog = document.querySelector('dialog[open][data-app-dialog="about-you"]');
      return !!dialog?.querySelector('[data-memory-scope="user"][data-memory-owner="user"]')
        && dialog.querySelectorAll('[data-memory-scope]').length === 1;
    })()`);
    if (!isolated) throw new Error("about_you_must_only_show_user_memory");
  });
}
