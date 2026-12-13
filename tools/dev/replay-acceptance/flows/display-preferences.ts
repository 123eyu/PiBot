import type { Page } from "../../cdp/page.ts";

const trigger = "[data-app-menu-trigger]";
type Preference = "language" | "theme";

async function ensureMenu(page: Page) {
  if (await page.eval(`Boolean(document.querySelector('${trigger}[aria-expanded="true"]'))`))
    return;
  await page.pointer(trigger);
}

async function selected(page: Page, preference: Preference) {
  const labels = JSON.stringify(page.texts(`${preference}.label`));
  return page.eval<string | null>(`(() => {
    const field = [...document.querySelectorAll('[role="menu"]:popover-open fieldset')]
      .find(el => ${labels}.includes(el.querySelector("legend")?.textContent));
    return field?.querySelector('input:checked')?.value ?? null;
  })()`);
}

export async function readDisplayPreferences(page: Page) {
  await ensureMenu(page);
  const language = await selected(page, "language");
  const theme = await selected(page, "theme");
  if (!language || !theme) throw new Error("Cannot read language and theme from the avatar menu");
  return { language, theme };
}

export async function chooseDisplayPreference(page: Page, preference: Preference, value: string) {
  await ensureMenu(page);
  const labels = JSON.stringify(page.texts(`${preference}.label`));
  const clicked = await page.eval<boolean>(`(() => {
    const field = [...document.querySelectorAll('[role="menu"]:popover-open fieldset')]
      .find(el => ${labels}.includes(el.querySelector("legend")?.textContent));
    const radio = [...(field?.querySelectorAll('input') ?? [])]
      .find(el => el.value === ${JSON.stringify(value)});
    if (!radio || radio.matches(':disabled')) return false;
    radio.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Preference unavailable: ${preference}=${value}`);
  for (let attempt = 0; attempt < 20; attempt++) {
    await ensureMenu(page);
    const checked = await selected(page, preference);
    const expected = preference === "language" && value === "zh" ? "zh-CN" : value;
    const applied =
      !["zh", "en", "light", "dark"].includes(value) ||
      (await page.eval<boolean>(
        `document.documentElement.${preference === "language" ? "lang" : "dataset.theme"} === ${JSON.stringify(expected)}`,
      ));
    if (checked === value && applied) return;
    await page.settle(100);
  }
  throw new Error(`Preference not applied: ${preference}=${value}`);
}
