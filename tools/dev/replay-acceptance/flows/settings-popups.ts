import type { Page } from "../../cdp/page.ts";
import type { FlowScriptEnv, FlowStepFn } from "./routine-fixes.ts";

const dialog = "dialog[data-settings-screen][open]";
const target = "[data-settings-replay-target]";
type Input = "mouse" | "keyboard";

async function labelTarget(page: Page, selector: string, key: string, textSelector?: string) {
  const locate = `(() => {
    document.querySelector("${target}")?.removeAttribute("data-settings-replay-target");
    const texts = ${JSON.stringify(page.texts(key))};
    const option = [...document.querySelectorAll(${JSON.stringify(selector)})].find(el => {
      if (!el.getClientRects().length || el.matches(":disabled")) return false;
      const child = ${JSON.stringify(textSelector ?? null)};
      const rows = [el.getAttribute("aria-label"), document.getElementById(el.getAttribute("aria-labelledby"))?.textContent,
        child ? el.querySelector(child)?.textContent : el.innerText]
        .map(text => (text ?? "").replace(/\\s+/g, " ").trim());
      return rows.some(text => texts.includes(text));
    });
    if (!option) return false;
    option.setAttribute("data-settings-replay-target", "");
    return true;
  })()`;
  const until = Date.now() + 8_000;
  while (Date.now() < until) {
    if (await page.eval<boolean>(locate)) return;
    await page.settle(150);
  }
  const section = await page.eval<string | null>(
    `document.querySelector('[data-settings-section][aria-current="page"]')?.getAttribute("data-settings-section") ?? null`,
  );
  throw new Error(`Settings control missing: ${key} (active section: ${section})`);
}

async function keyboardTarget(page: Page, selector: string) {
  const focused = await page.eval<boolean>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el || el.matches(":disabled")) return false;
    el.scrollIntoView({block: "nearest", inline: "nearest"});
    el.focus();
    return document.activeElement === el;
  })()`);
  if (!focused) throw new Error(`Settings control cannot receive keyboard focus: ${selector}`);
}

async function activate(
  page: Page,
  selector: string,
  input: Input,
  key: "Enter" | "ArrowDown" = "Enter",
) {
  if (input === "mouse") await page.pointer(selector);
  else {
    await keyboardTarget(page, selector);
    await page.key(key);
  }
}

async function waitForScene(page: Page) {
  const until = Date.now() + 8_000;
  while (Date.now() < until) {
    const settled = await page.eval<boolean>(`(() => {
      const scene = document.querySelector(${JSON.stringify(dialog)});
      return !!scene && getComputedStyle(scene).clipPath === "none" &&
        scene.getAnimations().every(animation => animation.playState !== "running" && !animation.pending);
    })()`);
    if (settled) return;
    await page.settle(150);
  }
  throw new Error("Settings scene reveal did not settle");
}

async function inspect(page: Page, selector: string, kind: "picker" | "search" | "app") {
  const inputSelector = kind === "app" ? 'input[type="search"]' : 'input[role="combobox"]';
  const measure = `(() => {
    const trigger = document.querySelector(${JSON.stringify(selector)});
    const controlled = trigger && document.getElementById(trigger.getAttribute("aria-controls"));
    if (trigger?.getAttribute("aria-expanded") !== "true") return "closed";
    if (!controlled?.getClientRects().length) return "hidden";
    const popup = ${JSON.stringify(kind)} === "picker" ? controlled.parentElement : controlled;
    const from = trigger.getBoundingClientRect();
    const to = popup.getBoundingClientRect();
    const style = getComputedStyle(popup);
    const gap = to.bottom <= from.top + 1 ? from.top - to.bottom : to.top - from.bottom;
    const position = to.width > 30 && to.height > 12 && style.visibility !== "hidden" &&
      (parseFloat(style.borderTopWidth) > 0 || style.boxShadow !== "none") &&
      gap >= -1 && gap <= 20 && to.left < from.right && to.right > from.left &&
      to.left >= -1 && to.top >= -1 && to.right <= innerWidth + 1 && to.bottom <= innerHeight + 1;
    if (!position) return "outside frame or detached from trigger (" +
      [from.top, from.bottom, to.left, to.top, to.right, to.bottom, innerWidth, innerHeight].map(Math.round).join(", ") + ")";
    if (!popup.contains(document.elementFromPoint(to.left + to.width / 2, to.top + Math.min(16, to.height / 2))))
      return "covered";
    if (${JSON.stringify(kind)} !== "search" && document.activeElement !== popup.querySelector(${JSON.stringify(inputSelector)}))
      return "search unfocused";
    return "ready";
  })()`;
  const end = Date.now() + 2_000;
  let status: string;
  do {
    status = await page.eval<string>(measure);
    if (status === "ready") return;
    await page.settle(100);
  } while (Date.now() < end);
  throw new Error(`Settings ${kind} at ${selector} is ${status}`);
}

async function closePopup(page: Page, selector: string, restoreFocus = false) {
  const focus = await page.eval<string | null>(`(() => {
    const owner = document.querySelector(${JSON.stringify(selector)});
    if (owner?.getAttribute("aria-expanded") !== "true") return null;
    const popup = owner && document.getElementById(owner.getAttribute("aria-controls"));
    const focused = document.activeElement;
    if (focused === owner) return "trigger";
    if (popup?.contains(focused) || popup?.parentElement?.querySelector('input[role="combobox"]') === focused)
      return "popup";
    return focused?.tagName ?? null;
  })()`);
  if (!focus) throw new Error(`Settings popup was already closed at ${selector}`);
  await page.key("Escape");
  const result = await page.eval<{
    expanded: string | null | undefined;
    settings: boolean;
    triggerFocused: boolean;
  }>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    return { expanded: el?.getAttribute("aria-expanded"), settings: Boolean(document.querySelector(${JSON.stringify(dialog)})),
      triggerFocused: document.activeElement === el };
  })()`);
  if (result.expanded !== "false" || !result.settings)
    throw new Error(
      `Escape did not dismiss only the popup (focus: ${focus}, expanded: ${result.expanded}, Settings open: ${result.settings})`,
    );
  if (restoreFocus && !result.triggerFocused)
    throw new Error("Escape did not restore picker focus");
}

async function auditPicker(
  page: Page,
  step: FlowStepFn,
  width: number,
  input: Input,
  key: string,
  scope = dialog,
) {
  await step(`${width}-${input}-${key}`, async () => {
    await labelTarget(page, `${scope} button[aria-haspopup="listbox"]`, key);
    await activate(page, target, input, "ArrowDown");
    await inspect(page, target, "picker");
  });
  await step(`${width}-${input}-${key}-dismiss`, () => closePopup(page, target));
}

async function waitForView(page: Page, selector: string) {
  const visible = `Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`;
  const end = Date.now() + 8_000;
  while (Date.now() < end) {
    if (await page.eval<boolean>(visible)) return;
    await page.settle(150);
  }
  throw new Error(`Settings view did not render: ${selector}`);
}

// Run only on the owned test instance; no model, account, application or permission is changed.
export default async function settingsPopups(page: Page, step: FlowStepFn, _env: FlowScriptEnv) {
  await page.waitForApp();
  const original = await page.windowBounds();
  const search = `${dialog} [data-settings-search]`;
  const settingsTab = async (section: string) => {
    const item = `${dialog} [data-settings-section="${section}"]`;
    await page.pointer(item);
    await waitForView(page, `${item}[aria-current="page"]`);
  };
  try {
    if (original) await page.setWindowBounds(original.windowId, { windowState: "normal" });
    for (const width of [1280, 960]) {
      await page.viewportWidth();
      await page.setWindowBounds(original?.windowId, { width, height: 800 });
      if (Math.abs((await page.eval<number>("innerWidth")) - width) > 2)
        await page.viewportWidth(width);
      if (Math.abs((await page.eval<number>("innerWidth")) - width) > 2)
        throw new Error(`Settings fixture width did not reach ${width}`);
      for (const input of ["mouse", "keyboard"] as const) {
        await step(`${width}-${input}-settings-scene`, async () => {
          await activate(page, "[data-settings-trigger]", input);
          await waitForScene(page);
          const filled = await page.eval<boolean>(`(() => {
            const scene = document.querySelector(${JSON.stringify(dialog)});
            const box = scene?.getBoundingClientRect();
            return box && Math.abs(box.left) <= 2 && Math.abs(box.top) <= 2 &&
              Math.abs(box.width - innerWidth) <= 2 && Math.abs(box.height - innerHeight) <= 2;
          })()`);
          if (!filled) throw new Error("Settings no longer opens as a full-window scene");
        });
        await step(`${width}-${input}-settings-search`, async () => {
          if (input === "mouse") await page.pointer(search);
          else await keyboardTarget(page, search);
          const language = await page.eval<string>("document.documentElement.lang");
          const words = page.texts("models.defaultModel");
          await page.fill(
            "settings.search.label",
            language.startsWith("zh") ? (words[0] ?? "") : (words.at(-1) ?? ""),
          );
          if (input === "keyboard") await page.key("ArrowDown");
          await inspect(page, search, "search");
        });
        await step(`${width}-${input}-settings-search-dismiss`, () => closePopup(page, search));
        await settingsTab("models");
        await auditPicker(
          page,
          step,
          width,
          input,
          "models.defaultModel",
          `${dialog} #settings-default-model`,
        );
        await auditPicker(
          page,
          step,
          width,
          input,
          "models.auxiliaryModel",
          `${dialog} #settings-auxiliary`,
        );
        await labelTarget(page, `${dialog} main button`, "settings.modelCatalog");
        await activate(page, target, input);
        await waitForView(page, `${dialog} [data-settings-subpage]`);
        await page.waitFor("models.search");
        await page.fill("models.search", "Z.ai GLM Coding Plan");
        await labelTarget(
          page,
          `${dialog} [data-settings-subpage] button[aria-pressed]`,
          "Z.ai GLM Coding Plan",
          "strong",
        );
        await activate(page, target, input);
        await waitForView(
          page,
          `${dialog} [data-settings-subpage][aria-label="Z.ai GLM Coding Plan"]`,
        );
        await page.waitFor("models.region");
        await auditPicker(page, step, width, input, "models.region");
        await settingsTab("routines");
        await page.waitFor("routines.missed");
        await auditPicker(page, step, width, input, "routines.missed");
        await settingsTab("computer");
        await page.waitFor("computerUse.blocklist.add");
        await labelTarget(
          page,
          `${dialog} main button[aria-expanded]`,
          "computerUse.blocklist.add",
        );
        await step(`${width}-${input}-computer-application-picker`, async () => {
          await activate(page, target, input);
          await inspect(page, target, "app");
        });
        await step(`${width}-${input}-computer-application-picker-dismiss`, () =>
          closePopup(page, target, true),
        );
        await page.key("Escape");
      }
    }
  } catch (error) {
    // Retain earlier step diagnostics when a later navigation dependency fails.
    await step("settings-popup-navigation", async () => {
      throw error;
    });
  } finally {
    for (
      let attempt = 0;
      attempt < 3 && (await page.eval(`!!document.querySelector(${JSON.stringify(dialog)})`));
      attempt++
    )
      await page.key("Escape");
    await page.eval(
      `document.querySelector("${target}")?.removeAttribute("data-settings-replay-target")`,
    );
    await page.viewportWidth();
    if (original) {
      const { windowState, ...bounds } = original.bounds;
      await page.setWindowBounds(original.windowId, bounds);
      if (windowState) await page.setWindowBounds(original.windowId, { windowState });
    }
  }
}
