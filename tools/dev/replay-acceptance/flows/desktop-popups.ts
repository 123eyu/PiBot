import type { Page } from "../../cdp/page.ts";
import { chooseDisplayPreference, readDisplayPreferences } from "./display-preferences.ts";
import type { FlowScriptEnv, FlowStepFn } from "./routine-fixes.ts";

type Input = "pointer" | "keyboard";
type Frame = "dialog" | "drawer" | "popup";

export default async function desktopPopups(page: Page, step: FlowStepFn, _env: FlowScriptEnv) {
  const menu = "[data-app-menu-trigger]";
  const show = async (selector: string, input: Input) => {
    if (input === "pointer") {
      await page.pointer(selector);
    } else {
      const focused = await page.eval<boolean>(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el || el.matches(':disabled')) return false;
        el.focus();
        return document.activeElement === el;
      })()`);
      if (!focused) throw new Error(`Keyboard could not focus ${selector}`);
      await page.key("Enter");
    }
  };
  const button = async (scope: string, keys: string | readonly string[]) => {
    const names = typeof keys === "string" ? page.texts(keys) : keys;
    const found = await page.eval<boolean>(`(() => {
      document.querySelector('[data-popup-audit-target]')?.removeAttribute('data-popup-audit-target');
      const triggers = [...document.querySelectorAll(${JSON.stringify(scope)})];
      const found = triggers.find(el =>
        el.getClientRects().length && !el.matches(':disabled') && ${JSON.stringify(names)}.some(name =>
          el.getAttribute('aria-label') === name || el.textContent.trim().startsWith(name)));
      if (!found) return false;
      found.setAttribute('data-popup-audit-target', '');
      return true;
    })()`);
    if (!found) throw new Error(`Popup opener missing: ${names.join(" / ")}`);
    return "[data-popup-audit-target]";
  };
  const frame = async (selector: string, kind: Frame, width: number) => {
    await page.settle(180);
    const measured = await page.eval<{
      visible: boolean;
      actualWidth?: number;
      bounded?: boolean;
      centred?: boolean;
      right?: boolean;
      framed?: boolean;
      hittable?: boolean;
    }>(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .filter(el => el.getClientRects().length && getComputedStyle(el).visibility === "visible").at(-1);
      if (!el) return { visible: false };
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        visible: true,
        actualWidth: innerWidth,
        bounded: rect.left >= -2 && rect.top >= -2 && rect.width > 0 && rect.height > 0
          && rect.right <= innerWidth + 2 && rect.bottom <= innerHeight + 2,
        centred: Math.abs(rect.left + rect.width / 2 - innerWidth / 2) < 4
          && Math.abs(rect.top + rect.height / 2 - innerHeight / 2) < 4,
        right: Math.abs(rect.right - innerWidth) < 24 && rect.left > 0 && rect.top >= -1,
        framed: Math.max(parseFloat(style.borderTopRightRadius), parseFloat(style.borderTopLeftRadius)) > 0
          && Number(style.opacity) > 0.9,
        hittable: el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)),
      };
    })()`);
    if (
      !measured.visible ||
      measured.actualWidth !== width ||
      !measured.bounded ||
      !measured.hittable ||
      (kind === "dialog" && (!measured.centred || !measured.framed)) ||
      (kind === "drawer" && (!measured.right || !measured.framed)) ||
      (kind === "popup" && !measured.framed)
    ) {
      throw new Error(`Misplaced ${kind}: ${selector} ${JSON.stringify(measured)}`);
    }
    return `${kind}, fully visible at ${width}px`;
  };
  const close = () => page.key("Escape");
  const fromAvatar = async (key: string, input: Input) => {
    await show(menu, input);
    await show(await button('[role="menu"]:popover-open [role="menuitem"]', key), input);
  };
  const closeAll = async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const open = await page.eval(
        `Boolean(document.querySelector('dialog[open], [role="menu"], :popover-open'))`,
      );
      if (!open) break;
      await close();
    }
  };
  await page.waitFor("workspace.inboxShort", 60_000);
  const prior = await readDisplayPreferences(page);
  await close();
  try {
    for (const width of [1280, 960]) {
      await page.viewportWidth(width);
      await chooseDisplayPreference(page, "language", width === 1280 ? "zh" : "en");
      await chooseDisplayPreference(page, "theme", width === 1280 ? "light" : "dark");
      await close();
      for (const input of ["pointer", "keyboard"] as const) {
        const check = async (name: string, run: () => Promise<unknown>) => {
          await step(`${width}-${input}-${name}`, run);
          await closeAll();
        };
        await check("avatar-menu", async () => {
          await show(menu, input);
          const result = await frame('[role="menu"]:popover-open', "popup", width);
          const state = await page.eval<{
            fits: boolean;
            focusVisible: boolean;
            textFits: boolean;
            connectionsFits: boolean;
          }>(`(() => {
            const popup = document.querySelector('[role="menu"]:popover-open');
            const rect = popup.getBoundingClientRect();
            const labels = [...popup.querySelectorAll('fieldset > label')];
            const size = labels.find(label => label.textContent.trim() === 'Medium')?.querySelector('span');
            const connections = document.querySelector('[data-connectors-trigger]');
            const name = [...(connections?.querySelectorAll('span') ?? [])]
              .find(el => el.textContent.trim() === 'Connections' && el.children.length === 0);
            const english = document.documentElement.lang === 'en';
            const text = document.createRange();
            if (size) text.selectNodeContents(size);
            return {
              fits: labels.every(label => {
                const item = label.getBoundingClientRect();
                return item.right <= rect.right && item.left >= rect.left;
              }),
              focusVisible: document.activeElement?.matches(':focus-visible') ?? false,
              textFits: !english || Boolean(size && text.getClientRects().length === 1),
              connectionsFits: !english || Boolean(name && name.scrollWidth <= name.clientWidth + 1),
            };
          })()`);
          if (!state.fits) throw new Error("Avatar preferences overflow their menu");
          if (!state.textFits || !state.connectionsFits)
            throw new Error("The compact layout splits or truncates a primary English label");
          if (state.focusVisible !== (input === "keyboard"))
            throw new Error("Avatar menu focus ring does not match how it was opened");
          return result;
        });
        for (const name of ["profile", "aboutYou", "about", "updates", "feedback"]) {
          await check(`avatar-${name}`, async () => {
            await fromAvatar(`appMenu.${name}`, input);
            return frame("dialog[open]", "dialog", width);
          });
        }
        await check("memory-more", async () => {
          await fromAvatar("appMenu.aboutYou", input);
          await show(
            await button("dialog[open] button, dialog[open] summary", "memorySettings.moreMenu"),
            input,
          );
          return frame(
            "dialog[open] details[open] > fieldset, dialog[open] :popover-open",
            "popup",
            width,
          );
        });
        await check("archive-list", async () => {
          await show("[data-sidebar-archive]", input);
          return frame("dialog[open]", "dialog", width);
        });
        for (const [item, key] of [
          ["bot", "workspace.deletePermanently"],
          ["group", "workspace.dissolveArchived"],
        ] as const) {
          await check(`archive-confirm-${item}`, async () => {
            await show("[data-sidebar-archive]", input);
            await page.waitFor(key);
            await show(await button(`[data-archived-${item}] button`, key), input);
            await page.waitFor("workspace.confirmPermanent");
            return frame("dialog[open]", "dialog", width);
          });
        }
        for (const [name, key] of [
          ["message-retry", "messages.retry"],
          ["message-forward", "messages.forward"],
          ["message-create-group", "messages.createGroup"],
        ] as const) {
          await check(name, async () => {
            await page.pointer('nav [data-sidebar-key^="dm:"][data-main-bot]');
            const message = 'main article[data-message-id][tabindex="0"]';
            if (input === "pointer") await page.pointer(message, "right");
            else {
              await page.eval(`document.querySelector(${JSON.stringify(message)})?.focus()`);
              await page.key("F10", true);
            }
            await show(await button('[role="menu"]:popover-open [role="menuitem"]', key), input);
            return frame("dialog[open]", "dialog", width);
          });
        }
        if (!(await page.has("connections.subtitle")))
          await show("[data-connectors-trigger]", input);
        await page.waitFor("connections.subtitle");
        const add = () => button('button[aria-haspopup="menu"]', "connections.add");
        await check("connections-add", async () => {
          await show(await add(), input);
          return frame('[role="menu"]', "popup", width);
        });
        for (const [name, key] of [
          ["plugin-import", "connections.add.plugin"],
          ["custom-mcp", "connections.add.mcp"],
          ["skill-import", "connections.add.skill"],
          ["plugin-link", "skills.link.title"],
        ] as const) {
          await check(name, async () => {
            await show(await add(), input);
            await show(await button('[role="menu"] [role="menuitem"]', key), input);
            return frame("dialog[open]", "drawer", width);
          });
        }
        await check("connection-tokens", async () => {
          await show(await add(), input);
          await show(
            await button('[role="menu"] [role="menuitem"]', "connections.tokens.title"),
            input,
          );
          return frame("dialog[open]", "dialog", width);
        });
      }
    }
  } finally {
    await closeAll();
    await chooseDisplayPreference(page, "language", prior.language);
    await chooseDisplayPreference(page, "theme", prior.theme);
    await close();
    await page.viewportWidth();
  }
}
