import type { Page } from "../../cdp/page.ts";
import type { FlowScriptEnv as ScriptEnv, FlowStepFn as StepFn } from "./routine-fixes.ts";

/**
 * Run on a dedicated instance seeded with disposable inbox questions.
 * Repeat in zh/en × light/dark (set appearance in the app first):
 * --flow acceptance --script tools/dev/replay-acceptance/flows/inbox-context.ts --arg zh --arg light
 * Add --arg empty or --arg full for the empty/all-four-groups screenshot matrix.
 * Use an isolated fixture with the corresponding pending sources; this flow never seeds data.
 * Read-only capture: this flow does not answer, dismiss or approve any card.
 */
export default async function inboxContext(page: Page, step: StepFn, env: ScriptEnv) {
  const language = env.args[0] ?? "zh";
  const theme = env.args[1] ?? "light";
  const scenario = env.args[2] ?? "questions";
  if (!["questions", "empty", "full"].includes(scenario))
    throw new Error("Expected questions/empty/full scenario");
  if (!["zh", "en"].includes(language) || !["light", "dark"].includes(theme))
    throw new Error("Expected zh/en and light/dark arguments");
  await page.waitForApp();
  await page.click("workspace.inboxShort", { exact: false });
  await page.settle(500);
  const appearance = await page.eval<{ language: string; theme: string }>(
    `({language: document.documentElement.lang, theme: document.documentElement.dataset.theme})`,
  );
  if (appearance.language !== (language === "zh" ? "zh-CN" : "en") || appearance.theme !== theme)
    throw new Error("inbox_fixture_appearance_mismatch: set language/theme before running");
  await step(`inbox-${scenario}-${language}-${theme}-filters`, async () => {
    const labels = (key: string) => JSON.stringify(page.texts(key));
    const result = await page.eval<{ segments: string[]; chips: string[]; dark: boolean }>(`(() => {
      const tabs = (names) => [...document.querySelectorAll('[role="tablist"]')]
        .find(el => names.includes(el.getAttribute("aria-label")));
      const texts = el => [...(el?.querySelectorAll('[role="tab"]') ?? [])].map(
        tab => tab.innerText.replace(/\\s+/g, " ").trim(),
      );
      return {
        segments: texts(tabs(${labels("workspace.inboxView")})),
        chips: texts(tabs(${labels("workspace.inboxKinds")})),
        dark: getComputedStyle(document.documentElement).colorScheme.includes('dark'),
      };
    })()`);
    const localized = (key: string) =>
      page.texts(key)[language === "zh" ? 0 : 1] ?? page.texts(key)[0];
    const top = ["workspace.inboxPending", "nowView.tab", "personalTodos.tab"].map(localized);
    if (
      result.segments.length !== top.length ||
      !top.every(
        (label, index) =>
          label &&
          (result.segments[index] === label || result.segments[index]?.startsWith(`${label} `)),
      )
    )
      throw new Error("Inbox view labels or order are wrong");
    const keys = [
      "workspace.inboxAll",
      "workspace.inboxConfirmation",
      "workspace.inboxActionRequired",
      "workspace.inboxRoutines",
    ];
    const chips = keys.map(localized);
    if (!result.chips[0]?.startsWith(`${chips[0]} `)) throw new Error("All filter is missing");
    if (result.chips.slice(1).some((label) => /(?:^|\s)0$/.test(label)))
      throw new Error("A zero-count category is visible");
    if (!result.chips.every((label) => chips.some((name) => label.startsWith(`${name} `))))
      throw new Error("A legacy source category is still visible");
    if (scenario === "empty" && (result.chips.length !== 1 || !result.chips[0]?.endsWith(" 0")))
      throw new Error("Empty inbox must retain All (0) and the three view tabs");
    if (scenario === "full" && result.chips.length !== chips.length)
      throw new Error("Seed at least one pending item in each filter group");
    if (result.dark !== (theme === "dark"))
      throw new Error("Set the requested appearance before capture");
  });
  if (scenario === "empty") return;
  if (scenario === "full") {
    const groups = [
      {
        key: "workspace.inboxConfirmation",
        kinds: [
          "approval",
          "routine_approval",
          "group_plan",
          "group_plan_action",
          "user_question",
          "routine_proposal",
          "memory",
        ],
      },
      {
        key: "workspace.inboxActionRequired",
        kinds: ["connector_auth", "provider", "computer_handoff"],
      },
      {
        key: "workspace.inboxRoutines",
        kinds: ["routine_missed", "routines_paused_away", "routine_trigger_error"],
      },
    ];
    for (const group of groups) {
      await step(`inbox-full-${language}-${theme}-${group.key}`, async () => {
        await page.click(group.key, { exact: false });
        await page.settle(500);
        const kinds = await page.eval<string[]>(
          `[...document.querySelectorAll('[data-inbox-kind]')].map(el => el.getAttribute('data-inbox-kind'))`,
        );
        if (!kinds.length || kinds.some((kind) => !group.kinds.includes(kind)))
          throw new Error("A display group has missing or unrelated source cards");
      });
    }
    await page.click("workspace.inboxAll", { exact: false });
    return;
  }
  const cases = [
    { name: "new-question", title: "待确认最新问题", stale: false },
    { name: "old-question", title: "待确认历史问题", stale: true },
    { name: "group-question", title: "待确认群问题", stale: false },
  ];
  for (const { name, title, stale } of cases) {
    await step(`inbox-${language}-${theme}-${name}`, async () => {
      const found = await page.eval<boolean>(`(() => {
        const card = [...document.querySelectorAll('[data-inbox-kind="user_question"]')]
          .find(el => el.textContent.includes(${JSON.stringify(title)}));
        if (!card) return false;
        card.scrollIntoView({block:'center'});
        const origin = card.querySelector('footer');
        const button = [...(origin?.querySelectorAll('button') ?? [])]
          .find(el => el.textContent.includes(${JSON.stringify(language === "zh" ? "打开对话" : "Open chat")}));
        const stale = ${JSON.stringify(page.texts("workspace.inboxOldQuestion"))}.some(label => origin?.textContent.includes(label));
        return !!origin?.querySelector('time') && !!button && stale === ${stale};
      })()`);
      if (!found) throw new Error(`Missing source header or stale status: ${title}`);
    });
  }
}
