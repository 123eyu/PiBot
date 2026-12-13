import type { Page } from "../../cdp/page.ts";
import type { FlowScriptEnv, FlowStepFn } from "./routine-fixes.ts";

// Browse the isolated settings catalog without entering or saving a key.
export default async function modelsCatalog(page: Page, step: FlowStepFn, env: FlowScriptEnv) {
  const phase = env.args[0] === "before" ? "before" : "after";
  await page.waitFor("workspace.inboxShort", 30_000);
  for (let index = 0; index < 3; index++) await page.key("Escape");
  if (phase === "before") {
    await page.click("appMenu.title");
    await page.click("settings.title");
    await page.click("settings.models");
  }

  const checkSubpage = async () => {
    const result = await page.eval<boolean>(`(async () => {
      const detail = [...document.querySelectorAll('[data-settings-subpage]')]
        .find(element => element.getClientRects().length);
      if (!detail) return false;
      await Promise.allSettled(detail.getAnimations().map(animation => animation.finished));
      return document.activeElement === detail && getComputedStyle(detail).outlineStyle === 'none';
    })()`);
    if (!result) throw new Error("Settings subpage needs focus without a page-wide outline");
  };

  if (phase === "after") {
    await step("models-after-overview", async () => {
      await page.pointer("[data-settings-trigger]");
      await page.waitFor("settings.models", 15_000);
      await page.eval(`(async () => {
        const scene = document.querySelector('dialog[data-settings-screen][open]');
        await Promise.allSettled(scene.getAnimations().map(animation => animation.finished));
      })()`);
      await page.pointer('dialog[open] [data-settings-section="models"]');
      await page.waitFor("models.defaultModel");
      await page.waitFor("models.configured");
      if (await page.has("models.search")) throw new Error("catalog_search_on_overview");
      const focusedPage = await page.eval(
        `document.activeElement?.getAttribute("data-settings-section")`,
      );
      if (focusedPage !== "models") throw new Error("models_sidebar_kept_previous_focus");
      const visibleName =
        await page.eval<boolean>(`[...document.querySelectorAll("button strong")].some(node =>
        node.textContent === "Replay Fake LLM" && node.clientWidth && node.scrollWidth <= node.clientWidth + 1)`);
      if (!visibleName) throw new Error("configured_provider_name_clipped");
    });
    await step("models-after-auxiliary-info", async () => {
      await page.waitFor("models.auxiliarySummary");
      if (await page.has("models.auxiliaryNote"))
        throw new Error("auxiliary_details_open_by_default");
      const opened = await page.eval<boolean>(`(() => {
        const button = document.querySelector("#settings-auxiliary button[aria-controls]");
        if (!button) return false;
        button.scrollIntoView({block: "center"});
        button.click();
        return true;
      })()`);
      if (!opened) throw new Error("auxiliary_info_missing");
      await page.waitFor("models.auxiliaryNote");
    });
    await page.click("settings.modelCatalog");
  }

  await page.waitFor("models.search");
  await step(`models-${phase}-catalog`, async () => {
    if (phase === "after") await checkSubpage();
    await page.click("models.groupShort.all");
    if (phase === "after") {
      const expected = ["all", "common", "fast", "subscription", "local", "other"].map((id) =>
        page.texts(`models.groupShort.${id}`),
      );
      const correctGroups = await page.eval<boolean>(`(() => {
        const field = [...document.querySelectorAll("fieldset[aria-label]")].find(el =>
          el.getClientRects().length && ${JSON.stringify(page.texts("models.groups"))}.includes(el.getAttribute("aria-label")));
        const buttons = [...(field?.querySelectorAll("button") ?? [])];
        return buttons.length === ${expected.length} && buttons[0].getAttribute("aria-pressed") === "true" &&
          ${JSON.stringify(expected)}.every((texts, index) => texts.includes(buttons[index].textContent.trim()));
      })()`);
      if (!correctGroups) throw new Error("unexpected_catalog_groups");
    }
  });
  for (const name of ["OpenAI", phase === "before" ? "Z.AI" : "Z.ai GLM Coding Plan"]) {
    await step(`models-${phase}-${name}`, async () => {
      await page.fill("models.search", name);
      const chosen = await page.eval<boolean>(`(() => {
        const buttons = [...document.querySelectorAll("button")].filter(el =>
          el.getClientRects().length && !el.disabled && el.querySelector("strong")?.textContent.trim() === ${JSON.stringify(name)});
        const tile = buttons.at(-1);
        if (!tile) return false;
        tile.click();
        return true;
      })()`);
      if (!chosen) throw new Error(`provider_tile_missing:${name}`);
      await page.waitFor("models.providerSettings");
      if (phase === "after" && name === "Z.ai GLM Coding Plan") await page.waitFor("models.region");
      if (phase === "after") await checkSubpage();
    });
    await page.click(phase === "after" ? "settings.modelCatalog" : "models.backToProviders");
    await page.waitFor("models.search");
  }
  await page.key("Escape");
}
