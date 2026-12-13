import type { Page } from "../../cdp/page.ts";
import type { FlowScriptEnv, FlowStepFn } from "./routine-fixes.ts";
import { chooseRoute, waitForEnabledButton, welcomePage } from "./welcome-model-catalog.ts";

const marker = "data-welcome-picker-audit";
const trigger = `[${marker}]`;
type Input = "mouse" | "keyboard";

async function markPicker(page: Page, key: string) {
  const end = Date.now() + 8_000;
  const names = JSON.stringify(page.texts(key));
  while (Date.now() < end) {
    const found = await page.eval<boolean>(`(() => {
      document.querySelector("${trigger}")?.removeAttribute("${marker}");
      const el = [...document.querySelectorAll('button[aria-haspopup="listbox"][aria-labelledby]:not(:disabled)')]
        .find(button => button.getClientRects().length && ${names}.includes(
          document.getElementById(button.getAttribute("aria-labelledby"))?.textContent.trim()));
      if (!el) return false;
      el.setAttribute("${marker}", "");
      el.scrollIntoView({block:"center", inline:"nearest"});
      return true;
    })()`);
    if (found) return;
    await page.settle(150);
  }
  throw new Error(`Missing enabled welcome picker: ${key}`);
}

async function geometry(page: Page) {
  return page.eval<{ gap: number; placement: string; width: number } | null>(`(() => {
    const button = document.querySelector("${trigger}");
    const list = button && document.getElementById(button.getAttribute("aria-controls"));
    const popup = list?.parentElement;
    if (button?.getAttribute("aria-expanded") !== "true" || !popup?.getClientRects().length) return null;
    const anchor = button.getBoundingClientRect();
    const frame = popup.getBoundingClientRect();
    const style = getComputedStyle(popup);
    const above = frame.bottom <= anchor.top + 1;
    const gap = above ? anchor.top - frame.bottom : frame.top - anchor.bottom;
    if (style.visibility === "hidden" || frame.width <= 30 || frame.height <= 20 ||
      (parseFloat(style.borderTopWidth) <= 0 && style.boxShadow === "none") || gap < -1 || gap > 12 ||
      frame.left >= anchor.right || frame.right <= anchor.left ||
      frame.left < -1 || frame.top < -1 || frame.right > innerWidth + 1 || frame.bottom > innerHeight + 1) return null;
    const search = popup.querySelector('input[role="combobox"]');
    if (document.activeElement !== search || !popup.contains(document.elementFromPoint(
      frame.left + frame.width / 2, frame.top + Math.min(20, frame.height / 2)))) return null;
    return {gap, placement: above ? "above" : "below", width: frame.width};
  })()`);
}

async function openPicker(page: Page, key: string, input: Input) {
  await markPicker(page, key);
  if (input === "mouse") await page.pointer(trigger);
  else {
    await page.eval(`document.querySelector("${trigger}")?.focus({preventScroll: true})`);
    await page.key("ArrowDown");
  }
  const frame = await geometry(page);
  if (!frame) throw new Error(`Welcome ${key} is unfocused, unframed or detached from the trigger`);
  return `${frame.placement}, ${Math.round(frame.width)}px wide, ${Math.round(frame.gap)}px from trigger`;
}

async function pickMoonshot(page: Page, input: Input) {
  const filled = await page.eval<boolean>(`(() => {
    const search = document.activeElement;
    if (!search?.matches('input[role="combobox"][aria-expanded="true"]')) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(search,"Moonshot AI");
    search.dispatchEvent(new Event("input",{bubbles:true}));
    return true;
  })()`);
  if (!filled) throw new Error("Welcome provider query is unfocused");
  await page.settle(150);
  const option = await page.eval<string | null>(`(() => {
    const list = document.getElementById(document.activeElement?.getAttribute("aria-controls"));
    return [...(list?.querySelectorAll('[role="option"]:not(:disabled)') ?? [])]
      .find(el => el.textContent.trim() === "Moonshot AI")?.id ?? null;
  })()`);
  if (!option) throw new Error("Welcome provider search did not find Moonshot AI");
  if (input === "mouse") await page.pointer(`[id=${JSON.stringify(option)}]`);
  else {
    const active = await page.eval<string | null>(
      'document.activeElement?.getAttribute("aria-activedescendant") ?? null',
    );
    if (active !== option) throw new Error("Provider search did not select the Moonshot result");
    await page.key("Enter");
  }
}

// Runs against a fresh owned test app. The provider and region controls never receive a key.
export default async function welcomeModelPopups(
  page: Page,
  step: FlowStepFn,
  _env: FlowScriptEnv,
) {
  const original = await page.windowBounds();
  try {
    if (original) await page.setWindowBounds(original.windowId, { windowState: "normal" });
    if ((await welcomePage(page)) === "intro") await page.click("welcome.start");
    if ((await welcomePage(page)) !== "model") throw new Error("Welcome model step did not open");
    await chooseRoute(page, "provider");
    await waitForEnabledButton(page, "welcome.model.keyFullList");
    await page.click("welcome.model.keyFullList");
    for (const width of [1280, 960]) {
      await page.viewportWidth();
      await page.setWindowBounds(original?.windowId, { width, height: 800 });
      if (Math.abs((await page.eval<number>("innerWidth")) - width) > 2)
        await page.viewportWidth(width);
      if (Math.abs((await page.eval<number>("innerWidth")) - width) > 2)
        throw new Error(`Welcome fixture width did not reach ${width}`);
      for (const input of ["mouse", "keyboard"] as const) {
        await step(`welcome-${width}-${input}-provider-picker`, () =>
          openPicker(page, "models.provider", input),
        );
        await pickMoonshot(page, input);
        await step(`welcome-${width}-${input}-region-picker`, async () => {
          const placement = await openPicker(page, "models.region", input);
          const expected = ["global", "china"].map((region) =>
            page.texts(`models.region.${region}`),
          );
          const choices = await page.eval<boolean>(`(() => {
            const list = document.getElementById(document.querySelector("${trigger}")?.getAttribute("aria-controls"));
            const options = [...(list?.querySelectorAll('[role="option"]:not(:disabled)') ?? [])];
            return options.length === 2 && ${JSON.stringify(expected)}.every(names =>
              options.some(option => names.includes(option.textContent.trim())));
          })()`);
          if (!choices) throw new Error("Moonshot region picker does not show both regions");
          return placement;
        });
        await page.key("Escape");
        const closed = await page.eval<boolean>(`(() => {
          const el = document.querySelector("${trigger}");
          return el?.getAttribute("aria-expanded") === "false" && document.activeElement === el;
        })()`);
        if (!closed)
          throw new Error("Closing the welcome region picker did not restore trigger focus");
      }
    }
  } finally {
    await page.eval(`document.querySelector("${trigger}")?.removeAttribute("${marker}")`);
    await page.viewportWidth();
    if (original) {
      const { windowState, ...bounds } = original.bounds;
      await page.setWindowBounds(original.windowId, bounds);
      if (windowState) await page.setWindowBounds(original.windowId, { windowState });
    }
  }
}
