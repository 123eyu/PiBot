import type { Page } from "../../cdp/page.ts";
import type { FlowScriptEnv, FlowStepFn } from "./routine-fixes.ts";

export async function welcomePage(page: Page) {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    const view = await page.eval<"intro" | "model" | null>(`(() => {
      const routes = ${JSON.stringify(page.texts("welcome.model.route"))};
      const start = ${JSON.stringify(page.texts("welcome.start"))};
      if ([...document.querySelectorAll('fieldset[aria-label]')].some(el =>
        el.getClientRects().length && routes.includes(el.getAttribute("aria-label")))) return "model";
      if ([...document.querySelectorAll('button:not(:disabled)')].some(el =>
        el.getClientRects().length && start.includes(el.innerText.trim()))) return "intro";
      return null;
    })()`);
    if (view) return view;
    await page.settle(200);
  }
  throw new Error("Welcome did not reach the Start button or model routes");
}

export async function waitForEnabledButton(page: Page, labelKey: string) {
  const labels = JSON.stringify(page.texts(labelKey));
  const until = Date.now() + 35_000;
  while (Date.now() < until) {
    if (
      await page.eval<boolean>(`[...document.querySelectorAll('button:not(:disabled)')].some(el =>
      el.getClientRects().length && ${labels}.includes(el.innerText.trim()))`)
    )
      return;
    await page.settle(200);
  }
  throw new Error(`Welcome control never became available: ${labelKey}`);
}

export async function chooseRoute(page: Page, route: "recommended" | "local" | "provider") {
  const radio = `fieldset[aria-label] input[type="radio"][value="${route}"]`;
  const available = await page.eval<boolean>(`(() => {
    const radio = document.querySelector(${JSON.stringify(radio)});
    if (!radio || radio.disabled || !radio.getClientRects().length) return false;
    radio.closest("label")?.click();
    return true;
  })()`);
  if (!available) throw new Error(`model_route_missing:${route}`);
  await page.settle();
  if (!(await page.eval(`document.querySelector(${JSON.stringify(radio)})?.checked`)))
    throw new Error(`model_route_not_selected:${route}`);
}

async function openPicker(page: Page, labelKey: string) {
  const opened = await page.eval<boolean>(`(() => {
    const trigger = [...document.querySelectorAll('button[aria-haspopup="listbox"][aria-labelledby]')].find(button =>
      !button.disabled && button.getClientRects().length && ${JSON.stringify(page.texts(labelKey))}.includes(
        document.getElementById(button.getAttribute("aria-labelledby"))?.textContent.trim()));
    if (!trigger) return false;
    trigger.scrollIntoView({ block: "center" });
    trigger.click();
    return true;
  })()`);
  if (!opened) throw new Error(`model_picker_missing:${labelKey}`);
  await page.settle();
  const anchored = await page.eval<boolean>(`(() => {
    const trigger = document.querySelector('button[aria-haspopup="listbox"][aria-expanded="true"]');
    const list = trigger && document.getElementById(trigger.getAttribute("aria-controls"));
    if (!list?.getClientRects().length) return false;
    const from = trigger.getBoundingClientRect();
    const to = list.parentElement.getBoundingClientRect();
    const gap = from.bottom <= to.top ? to.top - from.bottom : from.top - to.bottom;
    return gap >= 0 && gap <= 12 && to.left < from.right && to.right > from.left &&
      to.left >= 0 && to.top >= 0 && to.right <= innerWidth + 1 && to.bottom <= innerHeight + 1;
  })()`);
  if (!anchored) throw new Error(`model_picker_not_anchored:${labelKey}`);
}

// Traverse the first-run model routes in an isolated copy. No login, key entry, or account changes.
export default async function welcomeModelCatalog(
  page: Page,
  step: FlowStepFn,
  env: FlowScriptEnv,
) {
  const phase = env.args[0] === "before" ? "before" : "after";
  const onModel = phase === "before" && (await page.has("welcome.model.route"));
  if (!onModel && (await welcomePage(page)) === "intro") {
    await step(`welcome-${phase}-intro`, async () => {
      if ((await welcomePage(page)) !== "intro") throw new Error("Welcome left Intro unexpectedly");
    });
    await page.click("welcome.start");
  }
  if (phase === "before") await page.waitFor("welcome.model.route", 30_000);
  else if ((await welcomePage(page)) !== "model")
    throw new Error("Start did not open model routes");
  if (phase === "before") {
    await step("welcome-before-recommended", () => page.click("welcome.model.recommended"));
    await step("welcome-before-local", () => page.click("welcome.model.local"));
    await page.click("welcome.model.connect");
    await step("welcome-before-provider-options", () => page.click("setup.chooseProvider"));
  } else {
    await step("welcome-after-recommended", async () => {
      await chooseRoute(page, "recommended");
      await waitForEnabledButton(page, "welcome.model.openrouterSignIn");
    });
    await step("welcome-after-local", async () => {
      await chooseRoute(page, "local");
      if (!(await page.has("welcome.model.installOllama")) && !(await page.has("models.model")))
        throw new Error("local_model_controls_missing");
    });
    await chooseRoute(page, "provider");
    await step("welcome-after-provider-options", async () => {
      await waitForEnabledButton(page, "welcome.model.keyFullList");
      await page.click("welcome.model.keyFullList");
      await openPicker(page, "models.provider");
    });
  }

  await step(`welcome-${phase}-moonshot`, async () => {
    if (phase === "after") {
      const searched = await page.eval<boolean>(`(() => {
        const input = document.querySelector('input[role="combobox"][aria-expanded="true"]');
        if (!input) return false;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Moonshot AI");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      })()`);
      if (!searched) throw new Error("provider_search_missing");
      await page.settle();
    }
    if (phase === "after") {
      await page.click("Moonshot AI");
      await page.waitFor("models.region");
    } else {
      const clicked = await page.eval<boolean>(`(() => {
        const option = [...document.querySelectorAll('[role="option"]')].find(el =>
          el.getClientRects().length && el.textContent.trim().startsWith("Moonshot AI"));
        if (!option) return false;
        option.click();
        return true;
      })()`);
      if (!clicked) throw new Error("moonshot_option_missing");
    }
  });
  if (phase === "after") {
    await step("welcome-after-moonshot-china", async () => {
      await openPicker(page, "models.region");
      await page.click("models.region.china");
      const selected =
        await page.eval<boolean>(`[...document.querySelectorAll('button[role="combobox"]')].some(button =>
        button.getClientRects().length && ${JSON.stringify(page.texts("models.region"))}.includes(
          document.getElementById(button.getAttribute("aria-labelledby"))?.textContent.trim()) &&
        ${JSON.stringify(page.texts("models.region.china"))}.includes(button.textContent.trim()))`);
      if (!selected) throw new Error("moonshot_region_not_selected");
      await page.waitFor("models.apiKey");
    });
  }
}
