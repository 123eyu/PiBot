import type { Page } from "../../cdp/page.ts";
import type { FlowStepFn } from "./routine-fixes.ts";

type Input = "mouse" | "keyboard";
type Placement = "center" | "anchor" | "inline" | "right";
type Popup = { selector: string; label?: string; placement: Placement };

const mark = "[data-replay-popup-control]";
const routineName = "巡检调度（不运行）";

async function markControl(page: Page, selector: string, label?: string) {
  const names = label ? page.texts(label) : null;
  const found = await page.eval<boolean>(`(() => {
    for (const el of document.querySelectorAll(${JSON.stringify(mark)}))
      el.removeAttribute("data-replay-popup-control");
    const labels = ${JSON.stringify(names)};
    const target = [...document.querySelectorAll(${JSON.stringify(selector)})].find((el) => {
      if (!el.getClientRects().length || el.matches(":disabled")) return false;
      const fromIds = (el.getAttribute("aria-labelledby") || "").split(" ")
        .map((id) => document.getElementById(id)?.textContent?.trim());
      return !labels || [...fromIds, el.getAttribute("aria-label"), el.innerText?.trim(),
        el.querySelector("strong")?.textContent?.trim(),
        el.closest("nav") ? el.querySelector(":scope > span")?.textContent?.trim() : null,
        el.matches('[role="tab"]') ? el.querySelector("span > span")?.textContent?.trim() : null]
        .some((value) => labels.includes(value));
    });
    if (!target) return false;
    target.scrollIntoView({ block: "center", inline: "nearest" });
    target.setAttribute("data-replay-popup-control", "");
    return true;
  })()`);
  if (!found) throw new Error(`popup control missing: ${label ?? selector}`);
}

async function activate(
  page: Page,
  input: Input,
  selector: string,
  label?: string,
  key: "Enter" | "ArrowDown" | "Space" = "Enter",
) {
  await markControl(page, selector, label);
  try {
    if (input === "mouse") await page.pointer(mark);
    else {
      const focused = await page.eval<boolean>(`(() => {
        const control = document.querySelector(${JSON.stringify(mark)});
        control?.focus({preventScroll:true});
        return control === document.activeElement;
      })()`);
      if (!focused) throw new Error("marked control did not receive focus");
      await page.key(key);
    }
  } catch (error) {
    throw new Error(`could not activate ${label ?? selector}: ${String(error)}`);
  }
}

function popupExpression(page: Page, popup: Popup) {
  return `[...document.querySelectorAll(${JSON.stringify(popup.selector)})].find((el) => {
    const labels = ${JSON.stringify(popup.label ? page.texts(popup.label) : null)};
    return el.getClientRects().length && getComputedStyle(el).visibility !== "hidden" &&
      (!labels || [el.getAttribute("aria-label"), ...[...el.querySelectorAll("h1,h2")]
        .map((h) => h.textContent.trim())].some((label) => labels.includes(label)));
  })`;
}

async function sample(page: Page, shot: string, popup: Popup) {
  const result = await page.eval<{ geometry: string } | { error: string }>(`(() => {
    try {
    const el = ${popupExpression(page, popup)};
    if (!el) throw new Error("popup missing");
    const rect = el.getBoundingClientRect();
    const anchor = document.querySelector(${JSON.stringify(mark)})?.getBoundingClientRect();
    const style = getComputedStyle(el);
    const width = window.innerWidth;
    const height = window.innerHeight;
    const slack = 3;
    if (rect.width < 90 || rect.height < 30 || rect.left < -slack || rect.top < -slack ||
      rect.right > width + slack || rect.bottom > height + slack || Number(style.opacity) < 0.9)
      throw new Error("popup clipped or invisible: " + JSON.stringify(rect.toJSON()));
    if (["transparent", "rgba(0, 0, 0, 0)"].includes(style.backgroundColor))
      throw new Error("popup has no surface");
    switch (${JSON.stringify(popup.placement)}) {
      case "center":
        if (Math.abs(rect.left + rect.width / 2 - width / 2) > 16 ||
            Math.abs(rect.top + rect.height / 2 - height / 2) > 24)
          throw new Error("dialog off center: " + JSON.stringify(rect.toJSON()));
        break;
      case "anchor": {
        if (!anchor) throw new Error("popup anchor missing");
        const gap = Math.max(rect.top - anchor.bottom, anchor.top - rect.bottom, 0);
        if (gap > 24 || rect.right < anchor.left - 16 || rect.left > anchor.right + 16)
          throw new Error("popup detached from control: " + JSON.stringify(rect.toJSON()));
        break;
      }
      case "inline":
        if (!el.closest("dialog[open]")) throw new Error("confirmation outside its routine dialog");
        break;
      case "right":
        if (Math.abs(width - rect.right) > 24) throw new Error("log drawer not on the right edge");
        break;
    }
    return { geometry: [rect.x, rect.y, rect.width, rect.height].map(Math.round).join(",") };
    } catch (error) {
      return { error: error.message };
    }
  })()`);
  if ("error" in result) throw new Error(`${popup.label ?? popup.selector}: ${result.error}`);
  await page.shot(shot);
  return result.geometry;
}

async function requireClosed(page: Page, popup: Popup) {
  if (await page.eval<boolean>(`Boolean(${popupExpression(page, popup)})`))
    throw new Error(`popup did not close: ${popup.label ?? popup.selector}`);
}

async function resetOverlays(page: Page) {
  const overlay = [
    "dialog[open]",
    "[popover]:popover-open",
    "#sidebar-new-menu",
    "main aside[aria-label]",
    '[role="dialog"][aria-label]',
    'div:has(> input[role="combobox"]):has(> [role="listbox"])',
  ].join(",");
  for (let attempts = 0; attempts < 5; attempts += 1) {
    if (
      !(await page.eval<boolean>(`[...document.querySelectorAll(${JSON.stringify(overlay)})]
      .some((el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden")`))
    )
      return;
    if (await page.has("routines.discard")) {
      await activate(page, "keyboard", "dialog[open] button", "routines.discard");
    } else {
      await page.key("Escape");
    }
  }
  throw new Error("could not dismiss the previous popup");
}

export default async function routinePopupMatrix(page: Page, step: FlowStepFn) {
  await page.waitForApp();
  const check: FlowStepFn = (name, run) =>
    step(name, async () => {
      await resetOverlays(page);
      return run();
    });
  const dialog = (label: string): Popup => ({
    selector: "dialog[open]",
    label,
    placement: "center",
  });
  const datePicker = (label: string): Popup => ({
    selector: '[role="dialog"][aria-label]',
    label,
    placement: "anchor",
  });
  const newMenu: Popup = { selector: "#sidebar-new-menu", placement: "anchor" };
  const drawer: Popup = {
    selector: "main aside[aria-label]",
    label: "activity.drawerTitle",
    placement: "right",
  };
  const confirm: Popup = {
    selector: 'dialog[open] [role="alertdialog"]',
    label: "routines.detail.deleteTask",
    placement: "inline",
  };
  try {
    for (const width of [1280, 960]) {
      await page.viewportWidth(width);
      if ((await page.eval<number>("window.innerWidth")) !== width)
        throw new Error(`requested viewport width was not applied: ${width}`);
      for (const input of ["mouse", "keyboard"] as const) {
        const prefix = `${width}-${input}`;
        await check(`${prefix}-todo-date-fields`, async () => {
          await activate(page, input, "nav button", "workspace.inboxShort");
          await activate(page, input, "main [role=tab]", "personalTodos.tab");
          await activate(page, input, "main button", "personalTodos.list");
          const title = `回放日历 ${prefix}`;
          await page.fill("personalTodos.new", `明天 ${title}`);
          await activate(page, input, "main form button[type=submit]", "personalTodos.doneButton");
          await page.waitFor(title);
          await activate(page, input, "main article button", title);
          // The title auto-focuses on edit. Space activates the date toggle without accidentally
          // submitting the inline form if a list refresh briefly moves focus to the title.
          await activate(page, input, "main form button", "personalTodos.pickDate", "Space");
          for (const key of ["personalTodos.date", "personalTodos.end", "personalTodos.time"]) {
            await activate(
              page,
              input,
              'main form button[aria-haspopup="dialog"]',
              key,
              "ArrowDown",
            );
            await sample(page, `${prefix}-${key}`, datePicker(key));
            if (input === "mouse") await page.pointer(mark);
            else await page.key("Escape");
            await requireClosed(page, datePicker(key));
          }
          await activate(page, input, "main form button", "personalTodos.deleteShort");
          await page.waitFor("personalTodos.undo");
          return "framed start date, end date, and time popups on a disposable to-do";
        });
        await check(`${prefix}-routine-form-and-date-fields`, async () => {
          await activate(page, input, "[data-audit-trigger]");
          await activate(page, input, "[data-routines-trigger]");
          await page.waitFor("routines.title");
          const headingFocused = await page.eval<boolean>(`(() => {
            const title = document.querySelector("main h1[tabindex='-1']");
            return title === document.activeElement && getComputedStyle(title).outlineStyle === "none";
          })()`);
          if (!headingFocused)
            throw new Error("routine heading focus is missing or visibly outlined");
          await activate(page, input, "main button", "routines.new");
          await page.waitFor("routines.bot");
          await sample(page, `${prefix}-new-routine`, dialog("routines.new"));
          const dateControl = 'dialog[open] button[aria-haspopup="dialog"]';
          for (const key of ["routines.time", "routines.once.time"]) {
            if (key === "routines.once.time")
              await activate(page, input, "dialog[open] button", "routines.once");
            await activate(page, input, dateControl, key, "ArrowDown");
            await sample(page, `${prefix}-${key}`, datePicker(key));
            if (input === "mouse") await page.pointer(mark);
            else await page.key("Escape");
            await requireClosed(page, datePicker(key));
          }
          if (input === "mouse")
            await activate(page, input, "dialog[open] button", "workspace.close");
          else await page.key("Escape");
          if (await page.has("routines.discard"))
            await activate(page, input, "dialog[open] button", "routines.discard");
          await requireClosed(page, dialog("routines.new"));
          return "new routine, recurring time, and one-time date picker";
        });
        await check(`${prefix}-routine-detail-and-confirmation`, async () => {
          await activate(page, input, "[data-routines-trigger]");
          await activate(page, input, "main button", routineName);
          await page.waitFor("routines.detail.recentRuns");
          await sample(page, `${prefix}-routine-detail`, dialog(routineName));
          await activate(page, input, "dialog[open] button", "routines.detail.deleteTask");
          await sample(page, `${prefix}-routine-confirm`, confirm);
          if (
            !(await page.eval<boolean>(
              `document.activeElement?.matches('dialog[open] [role="alertdialog"] button')`,
            ))
          )
            throw new Error("routine delete confirmation did not receive focus");
          if (input === "mouse")
            await activate(
              page,
              input,
              'dialog[open] [role="alertdialog"] button',
              "common.cancel",
            );
          else await page.key("Escape");
          await requireClosed(page, confirm);
          if (input === "mouse")
            await activate(page, input, "dialog[open] button", "workspace.close");
          else await page.key("Escape");
          await requireClosed(page, dialog(routineName));
          return "routine detail opened, then in-place deletion confirmation cancelled";
        });
        await check(`${prefix}-new-menu-bot-and-group`, async () => {
          for (const [item, title] of [
            ["bot", "workspace.newBot"],
            ["group", "workspace.newGroup"],
          ] as const) {
            await activate(page, input, "[data-new-menu-trigger]");
            await sample(page, `${prefix}-new-menu-${item}`, newMenu);
            await activate(page, input, `[data-new-menu=${item}]`);
            await page.waitFor(title);
            await sample(page, `${prefix}-new-${item}`, dialog(title));
            if (item === "bot") {
              await activate(
                page,
                input,
                "dialog[open] button",
                "builtin.custom.createByDescription",
              );
              await page.waitFor("builtin.custom.byDescriptionTitle");
              await sample(page, `${prefix}-custom-bot`, dialog(title));
            }
            if (input === "mouse")
              await activate(page, input, "dialog[open] button", "workspace.close");
            else await page.key("Escape");
            await requireClosed(page, dialog(title));
          }
          return "anchored New menu and centred Bot, custom Bot and group forms";
        });
        await check(`${prefix}-records-filters-and-drawer`, async () => {
          await activate(page, input, "[data-audit-trigger]");
          await page.waitFor("activity.searchPlaceholder");
          for (const label of ["audit.bot", "activity.time", "activity.moreTypes"]) {
            await activate(page, input, 'main button[role="combobox"]', label);
            const list: Popup = {
              selector: 'div:has(> input[role="combobox"]):has(> [role="listbox"])',
              placement: "anchor",
            };
            await sample(page, `${prefix}-${label}`, list);
            if (input === "mouse") await page.pointer(mark);
            else await page.key("Escape");
            await requireClosed(page, list);
          }
          await activate(page, input, 'main article button[aria-expanded="false"]');
          await activate(page, input, "main article button", "activity.openLog");
          await sample(page, `${prefix}-records-drawer`, drawer);
          if (input === "mouse")
            await activate(page, input, "main aside button", "workspace.close");
          else await page.key("Escape");
          await requireClosed(page, drawer);
          return "three anchored comboboxes and a right-aligned execution log";
        });
      }
    }
  } finally {
    await page.viewportWidth();
  }
}
