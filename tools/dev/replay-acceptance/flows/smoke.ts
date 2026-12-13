import type { Page } from "../../cdp/page.ts";
import type { FlowStep } from "./routine-fixes.ts";

/**
 * Opens the routine editor and its folder picker, inbox, app menu, and settings including the
 * installed-app picker. Read-only: dialogs are closed without saving.
 */
export async function smoke(page: Page): Promise<FlowStep[]> {
  const steps: FlowStep[] = [];
  const step = async (name: string, run: () => Promise<unknown>) => {
    try {
      const result = await run();
      const detail = typeof result === "string" ? result : undefined;
      steps.push({ name, ok: true, ...(detail ? { detail } : {}), shot: await page.shot(name) });
    } catch (error) {
      steps.push({
        name,
        ok: false,
        detail: (error as Error).message,
        shot: await page.shot(`${name}-failed`),
      });
    }
  };

  // Start from the plain window: an earlier run or the user may have left a dialog open.
  await step("reset", async () => {
    for (let i = 0; i < 3; i++) {
      if (await page.has("routines.leave")) await page.click("routines.discard");
      await page.key("Escape");
    }
  });
  await step("home", () => page.waitFor("workspace.inboxShort"));
  await step("routines-page", async () => {
    await page.click("workspace.routinesShort");
    await page.waitFor("routines.title");
  });
  await step("routine-editor", async () => {
    await page.click("routines.new");
    await page.waitFor("routines.bot");
    return `bot: ${await page.selectIndex("routines.bot", 1)}`;
  });
  await step("app-picker", async () => {
    await page.click("routines.computerPreauth.chooseApps");
    await page.click("computerUse.profile.add");
    await page.waitFor("computerUse.picker.search", 15_000);
    await page.fill("computerUse.picker.search", "pibot-smoke-no-matching-app");
    await page.waitFor("computerUse.picker.noMatch", 15_000);
    await page.shot("app-picker-open");
    const closed = await page.eval<boolean>(`(() => {
      const done = ${JSON.stringify(page.texts("computerUse.picker.done"))};
      const disclosure = [...document.querySelectorAll("dialog[open] button[aria-expanded=true]")]
        .find((button) => done.includes(button.textContent.trim()) && !button.disabled);
      disclosure?.click();
      return !!disclosure;
    })()`);
    await page.settle();
    if (
      !closed ||
      !(await page.has("routines.computerPreauth.chooseApps")) ||
      (await page.has("computerUse.picker.search"))
    )
      throw new Error("Done did not close the routine app picker");
  });
  await step("folder-picker", async () => {
    await page.click("routines.moreSettings.expand");
    const selector = "dialog[open] button[data-folder-picker=field]:enabled";
    const until = Date.now() + 8000;
    while (!(await page.eval(`!!document.querySelector(${JSON.stringify(selector)})`))) {
      if (Date.now() >= until) throw new Error("routine folder picker never became ready");
      await page.settle(100);
    }
    // Its row can already be in view but occluded by the editor's footer.
    await page.eval(
      `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: "center", behavior: "instant" })`,
    );
    await page.pointer(selector);
    await page.waitFor("routines.folders.title");
    await page.waitFor("folders.pickOther");
    const visible = await page.eval<boolean>(`(() => {
      const id = document.querySelector(${JSON.stringify(selector)}).getAttribute("aria-controls");
      const panel = id && document.getElementById(id);
      const option = panel?.querySelector("button:enabled");
      if (!option || !panel.closest("dialog[open]")) return false;
      const r = option.getBoundingClientRect();
      return option.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })()`);
    if (!visible) throw new Error("Routine folder picker is not reachable inside the editor");
    await page.shot("folder-picker-open");
    await page.key("Escape");
    if (!(await page.has("routines.bot")) || (await page.has("folders.pickOther")))
      throw new Error("Escape did not close just the routine folder picker");
  });
  // The routine editor offers both connection-event and calendar triggers.
  await step("app-triggers", async () => {
    const states: string[] = [];
    for (const key of ["routines.connection", "routines.calendar"]) {
      const names = JSON.stringify(page.texts(key));
      const state = await page.eval<string>(
        `(() => { const names = ${names}; const b = [...document.querySelectorAll("button")].find((x) => names.includes(x.innerText.trim())); return b ? (b.disabled ? "disabled" : "enabled") : "missing"; })()`,
      );
      if (state === "missing") throw new Error(`${key} trigger button missing`);
      states.push(`${key}:${state}`);
    }
    return states.join(" ");
  });
  await step("close-editor", async () => {
    await page.key("Escape");
    const deadline = Date.now() + 8000;
    while (await page.has("routines.bot")) {
      if (await page.has("routines.leave")) await page.click("routines.discard");
      if (Date.now() >= deadline) throw new Error("editor still open");
      await page.settle(100);
    }
  });
  await step("inbox", async () => {
    // The sidebar entry reads "Inbox 3": match the label, not the whole text.
    await page.click("workspace.inboxShort", { exact: false });
    await page.settle(800);
  });
  await step("app-menu", async () => {
    await page.click("appMenu.title");
    await page.waitFor("settings.title");
  });
  await step("settings-routines", async () => {
    await page.click("settings.title");
    await page.click("settings.routines");
    await page.waitFor("routines.globalSettings");
  });
  await step("settings-close", async () => {
    await page.key("Escape");
  });
  return steps;
}
