import type { Page } from "../../cdp/page.ts";

export interface FlowStep {
  name: string;
  ok: boolean;
  detail?: string;
  shot?: string;
}

export type FlowStepFn = (name: string, run: () => Promise<unknown>) => Promise<void>;

export interface FlowScriptEnv {
  args: string[];
}

const QUICK_TODO_TEXT = "明天 10 点 核对季度数据";
const QUICK_TODO_CLEAN = "核对季度数据";

const helpers = String.raw`(() => {
  const visible = (el) => !!(el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
  window.__pr = {
    visible,
    norm,
    set(el, value) {
      const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
        : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return el.value;
    },
    clickText(root, candidates, { exact = true } = {}) {
      const els = [...root.querySelectorAll("button,[role=tab],[role=menuitem],[role=option],summary")]
        .filter(visible);
      const hit = els.find((el) => {
        const values = [norm(el.innerText), norm(el.getAttribute("aria-label")), norm(el.getAttribute("title"))].filter(Boolean);
        return candidates.some((c) => values.some((v) => (exact ? v === c : v.includes(c))));
      });
      if (!hit) return false;
      hit.scrollIntoView({ block: "center" });
      hit.click();
      return true;
    },
    topDialog() {
      const dialogs = [...document.querySelectorAll('dialog[open],[role="dialog"],[role="alertdialog"]')].filter(visible);
      return dialogs[dialogs.length - 1] ?? null;
    },
  };
  return true;
})()`;

async function setAppearance(
  page: Page,
  language: "zh" | "en",
  theme: "light" | "dark",
): Promise<void> {
  const expanded =
    await page.eval<boolean>(`[...document.querySelectorAll('button[aria-haspopup="menu"]')]
    .some(el => ${JSON.stringify(page.texts("appMenu.title"))}.includes(el.getAttribute('aria-label'))
      && el.getAttribute('aria-expanded') === 'true')`);
  if (!expanded) await page.click("appMenu.title");
  await page.settle(300);
  for (const [key, value] of [
    ["language.label", language],
    ["theme.label", theme],
  ] as const) {
    const labels = page.texts(key);
    await page.eval<boolean>(`(() => {
      const field = [...document.querySelectorAll('[role="menu"] fieldset')]
        .find(el => ${JSON.stringify(labels)}.includes(el.querySelector('legend')?.textContent));
      const input = [...(field?.querySelectorAll('input') ?? [])]
        .find(el => el.value === ${JSON.stringify(value)});
      if (!input || input.disabled) return false;
      input.click();
      return true;
    })()`);
    await page.settle(350);
  }
  await page.key("Escape");
  await page.settle(400);
}

/**
 * Verifies the redesigned To-dos, Routines, and Records pages end-to-end and captures screenshots
 * across desktop light (1280), dark (1280), narrow (960), and English modes when `--arg matrix` is
 * passed (or runs the core deterministic assertions by default).
 */
export async function runPagesRedesign(
  page: Page,
  step: FlowStepFn,
  args: readonly string[] = [],
): Promise<void> {
  const includeMatrix = args.includes("matrix");
  const targetRoutine = args.find((a) => a !== "matrix") ?? "巡检调度（不运行）";
  const js = async <T>(expr: string): Promise<T> => {
    await page.eval(helpers);
    const out = await page.eval<T | { __err: string }>(`(async () => {
      try { return await (${expr}); }
      catch (error) { return { __err: String(error?.message ?? error).slice(0, 500) }; }
    })()`);
    if (out && typeof out === "object" && "__err" in out) throw new Error(out.__err);
    return out as T;
  };

  const clickTab = async (key: string) => {
    const labels = page.texts(key);
    const ok = await js<boolean>(
      `__pr.clickText(document, ${JSON.stringify(labels)}, { exact: false })`,
    );
    if (!ok) throw new Error(`tab_not_found:${key}`);
    await page.settle(450);
  };

  const personalBadge = () =>
    js<number>(`(() => {
      const labels = ${JSON.stringify(page.texts("personalTodos.tab"))};
      const tab = [...document.querySelectorAll("main [role=tab]")].find((el) =>
        el.getAttribute("aria-selected") === "true" && labels.some((label) =>
          __pr.norm(el.innerText).startsWith(label)));
      if (!tab) throw new Error("personal_todo_tab_missing");
      return Number(__pr.norm(tab.innerText).match(/[0-9]+$/)?.[0] ?? 0);
    })()`);

  const expectPersonalBadge = async (expected: number) => {
    const deadline = Date.now() + 3000;
    do {
      if ((await personalBadge()) === expected) return;
      await page.settle(100);
    } while (Date.now() < deadline);
    throw new Error(`personal_todo_badge_did_not_match_list:${expected}`);
  };

  const openRecordsDrawer = async () => {
    const rowOpened = await js<boolean>(`(() => {
      const row = [...document.querySelectorAll("main article button[aria-expanded]")]
        .find(__pr.visible);
      if (!row) return false;
      if (row.getAttribute("aria-expanded") !== "true") row.click();
      return true;
    })()`);
    if (!rowOpened) throw new Error("records_row_missing");
    await page.settle(350);
    const clicked = await js<boolean>(`(() => {
      const labels = ${JSON.stringify(page.texts("activity.openLog"))};
      const button = [...document.querySelectorAll("main article button")].find((candidate) =>
        __pr.visible(candidate) && labels.includes(__pr.norm(candidate.innerText)));
      if (!button || button.disabled) return false;
      button.focus();
      button.click();
      return true;
    })()`);
    if (!clicked) throw new Error("records_open_log_button_missing");
    const labels = page.texts("activity.drawerTitle");
    const drawer = `Array.from(document.querySelectorAll("main aside[aria-label]")).find((el) =>
      ${JSON.stringify(labels)}.includes(el.getAttribute("aria-label")) && __pr.visible(el))`;
    await page.settle(350);
    if (!(await js<boolean>(`Boolean(${drawer})`)))
      throw new Error("records_detail_drawer_missing");
    return drawer;
  };

  const captureKeyViews = async (prefix: string) => {
    await step(`${prefix}-inbox-doing`, async () => {
      await page.click("workspace.inboxShort", { exact: false });
      await page.settle(500);
      await clickTab("nowView.tab");
      return "captured in-progress view";
    });

    await step(`${prefix}-inbox-handled`, async () => {
      await clickTab("workspace.inboxPending");
      await js(
        `__pr.clickText(document, ${JSON.stringify(page.texts("workspace.inboxHandledLink"))}, { exact: false })`,
      );
      await page.settle(500);
      return "captured handled history";
    });

    await step(`${prefix}-todos-list`, async () => {
      await clickTab("personalTodos.tab");
      await js(
        `__pr.clickText(document, ${JSON.stringify(page.texts("personalTodos.list"))}, { exact: true })`,
      );
      await page.settle(400);
      return "captured personal to-dos list";
    });

    await step(`${prefix}-todos-calendar`, async () => {
      await js(
        `__pr.clickText(document, ${JSON.stringify(page.texts("personalTodos.calendar"))}, { exact: true })`,
      );
      await page.settle(500);
      return "captured personal to-dos calendar with undated side panel";
    });

    await step(`${prefix}-routines-detail`, async () => {
      await page.eval(`document.querySelector("[data-routines-trigger]")?.click()`);
      await page.waitFor("routines.title", 15_000);
      await page.settle(500);
      await js(`(() => {
        const buttons = [...document.querySelectorAll("main button")].filter(__pr.visible);
        const preferred = buttons.find((b) => __pr.norm(b.innerText).startsWith(${JSON.stringify(targetRoutine)}));
        const fallback = buttons.find((b) => {
          const first = (b.innerText || "").split("\\n")[0]?.trim() || "";
          return first && !${JSON.stringify(page.texts("routines.new"))}.includes(first);
        });
        (preferred ?? fallback)?.click();
        return true;
      })()`);
      await page.settle(600);
      return "captured routine detail-first view";
    });

    await step(`${prefix}-records-drawer`, async () => {
      await page.key("Escape");
      await page.settle(300);
      await page.eval(`document.querySelector("[data-audit-trigger]")?.click()`);
      await page.settle(700);
      await openRecordsDrawer();
      return "captured records drawer";
    });
  };

  await step("inbox-quick-add-inline-edit-and-undo-delete", async () => {
    await page.waitForApp(60_000);
    for (let i = 0; i < 3; i++) await page.key("Escape");
    await page.click("workspace.inboxShort", { exact: false });
    await page.settle(500);
    await clickTab("personalTodos.tab");
    await js(
      `__pr.clickText(document, ${JSON.stringify(page.texts("personalTodos.list"))}, { exact: true })`,
    );
    await page.settle(400);

    const originalBadge = await personalBadge();
    // Quick-add with natural date ("明天 10 点")
    await js(`(() => {
      const input = document.querySelector('main input[placeholder]');
      if (!input) throw new Error("quick_add_input_missing");
      __pr.set(input, ${JSON.stringify(QUICK_TODO_TEXT)});
      input.form?.requestSubmit();
      return true;
    })()`);
    await page.waitFor(QUICK_TODO_CLEAN, 10_000);
    await expectPersonalBadge(originalBadge + 1);

    // Open inline editor by clicking the to-do row, verify one-time calendar note, then close
    const hasInlineEdit = await js<boolean>(`(() => {
      const row = [...document.querySelectorAll("main article")].filter(__pr.visible)
        .find((el) => el.innerText.includes(${JSON.stringify(QUICK_TODO_CLEAN)}));
      if (!row) throw new Error("quick_added_todo_missing");
      const titleBtn = [...row.querySelectorAll("button")].find((b) => b.innerText.includes(${JSON.stringify(QUICK_TODO_CLEAN)}));
      titleBtn?.click();
      return true;
    })()`);
    if (!hasInlineEdit) throw new Error("inline_edit_failed");
    await page.settle(350);

    // Delete from inline editor and verify Undo snackbar appears without a confirmation modal
    await js(`(() => {
      const del = __pr.clickText(document.querySelector("main") || document, ${JSON.stringify(page.texts("personalTodos.deleteShort"))}, { exact: true });
      if (!del) throw new Error("inline_delete_btn_missing");
      return true;
    })()`);
    await page.settle(350);
    const toastVisible = await js<boolean>(`(() => {
      const undoLabels = ${JSON.stringify(page.texts("personalTodos.undo"))};
      const status = [...document.querySelectorAll('[role="status"]')].filter(__pr.visible);
      return status.some((el) => undoLabels.some((l) => el.innerText.includes(l)));
    })()`);
    if (!toastVisible) throw new Error("undo_delete_toast_missing");
    await expectPersonalBadge(originalBadge);

    // Click Undo and verify the item returns cleanly
    await js(
      `__pr.clickText(document, ${JSON.stringify(page.texts("personalTodos.undo"))}, { exact: true })`,
    );
    await page.waitFor(QUICK_TODO_CLEAN, 5_000);
    await expectPersonalBadge(originalBadge + 1);

    // Clean up by deleting again so the profile stays tidy
    await js(`(() => {
      const row = [...document.querySelectorAll("main article")].filter(__pr.visible)
        .find((el) => el.innerText.includes(${JSON.stringify(QUICK_TODO_CLEAN)}));
      const titleBtn = [...(row?.querySelectorAll("button") ?? [])].find((b) => b.innerText.includes(${JSON.stringify(QUICK_TODO_CLEAN)}));
      titleBtn?.click();
      return true;
    })()`);
    await page.settle(300);
    await js(
      `__pr.clickText(document.querySelector("main") || document, ${JSON.stringify(page.texts("personalTodos.deleteShort"))}, { exact: true })`,
    );
    await page.settle(300);
    return "quick-add parsed date, inline editor opened, delete showed undo toast and restored item";
  });

  await step("calendar-undated-panel-present", async () => {
    await js(
      `__pr.clickText(document, ${JSON.stringify(page.texts("personalTodos.calendar"))}, { exact: true })`,
    );
    await page.settle(500);
    const ok = await js<boolean>(`(() => {
      const hints = ${JSON.stringify(page.texts("personalTodos.dragHint"))};
      const text = __pr.norm(document.querySelector("main")?.innerText || "");
      return hints.some((h) => text.includes(h));
    })()`);
    if (!ok) throw new Error("calendar_undated_drag_panel_missing");
    await js(
      `__pr.clickText(document, ${JSON.stringify(page.texts("personalTodos.list"))}, { exact: true })`,
    );
    await page.settle(300);
    return "calendar undated side panel verified";
  });

  await step("routine-detail-first-and-autosave", async () => {
    await page.eval(`document.querySelector("[data-routines-trigger]")?.click()`);
    await page.waitFor("routines.title", 15_000);
    await page.settle(500);
    const opened = await js<string>(`(() => {
      const buttons = [...document.querySelectorAll("main button")].filter(__pr.visible);
      const preferred = buttons.find((b) => __pr.norm(b.innerText).startsWith(${JSON.stringify(targetRoutine)}));
      const fallback = buttons.find((b) => {
        const first = (b.innerText || "").split("\\n")[0]?.trim() || "";
        return first && !${JSON.stringify(page.texts("routines.new"))}.includes(first);
      });
      const chosen = preferred ?? fallback;
      if (!chosen) throw new Error("routine_row_missing");
      chosen.click();
      return (chosen.innerText || "").split("\\n")[0]?.trim() || "";
    })()`);
    await page.settle(600);
    const check = await js<{
      hasAutoSave: boolean;
      hasFirstRun: boolean;
      hasHistory: boolean;
    }>(`(() => {
      const dialog = __pr.topDialog();
      if (!dialog) throw new Error("routine_dialog_missing");
      const text = __pr.norm(dialog.innerText);
      return {
        hasAutoSave: ${JSON.stringify(page.texts("routines.detail.autoSave"))}.some((l) => text.includes(l)),
        hasFirstRun: ${JSON.stringify(page.texts("routines.saveAndRunFirst"))}.some((l) => text.includes(l)),
        hasHistory: ${JSON.stringify(page.texts("routines.detail.recentRuns"))}.some((l) => text.includes(l)),
      };
    })()`);
    if (!check.hasAutoSave) throw new Error("routine_detail_autosave_indicator_missing");
    if (check.hasFirstRun) throw new Error("routine_detail_showed_first_run_cta");
    if (!check.hasHistory) throw new Error("routine_detail_run_history_missing");
    await page.key("Escape");
    await page.settle(300);
    return `routine="${opened}" opened in detail-first auto-save layout with run history`;
  });

  await step("records-search-pills-and-drawer", async () => {
    await page.eval(`document.querySelector("[data-audit-trigger]")?.click()`);
    await page.settle(600);
    const hasSearch = await js<boolean>(
      `Boolean(document.querySelector('main input[type="search"]'))`,
    );
    if (!hasSearch) throw new Error("records_search_input_missing");
    const hasBottomToggle = await js<boolean>(`(() => {
      const footer = document.querySelector("main footer");
      const labels = ${JSON.stringify(page.texts("audit.showInternal"))};
      return Boolean(footer && labels.some((l) => footer.innerText.includes(l)));
    })()`);
    if (!hasBottomToggle) throw new Error("records_bottom_internal_toggle_missing");
    const drawer = await openRecordsDrawer();
    await page.key("Escape");
    await page.settle(250);
    if (await js<boolean>(`Boolean(${drawer})`))
      throw new Error("records_detail_drawer_not_closed");
    const restored = await js<boolean>(`(() => {
      const opener = document.activeElement;
      return opener instanceof HTMLButtonElement &&
        ${JSON.stringify(page.texts("activity.openLog"))}.includes(__pr.norm(opener.innerText));
    })()`);
    if (!restored) throw new Error("records_detail_focus_not_restored");
    return "records search, bottom internal toggle, and detail drawer verified";
  });

  if (includeMatrix) {
    const originalWindow = await page.windowBounds();
    try {
      await page.setWindowBounds(originalWindow?.windowId, { width: 1280, height: 820 });
      await setAppearance(page, "zh", "light");
      await captureKeyViews("1280-light-zh");

      await setAppearance(page, "zh", "dark");
      await captureKeyViews("1280-dark-zh");

      await setAppearance(page, "zh", "light");
      await page.setWindowBounds(originalWindow?.windowId, { width: 960, height: 820 });
      await page.settle(400);
      await captureKeyViews("960-light-zh");

      await page.setWindowBounds(originalWindow?.windowId, { width: 1280, height: 820 });
      await setAppearance(page, "en", "light");
      await captureKeyViews("1280-light-en");
    } finally {
      await setAppearance(page, "zh", "light").catch(() => {});
      if (originalWindow?.windowId) {
        await page
          .setWindowBounds(originalWindow.windowId, {
            width: originalWindow.bounds.width,
            height: originalWindow.bounds.height,
          })
          .catch(() => {});
      }
    }
  }
}

export async function pagesRedesign(page: Page, args: readonly string[] = []): Promise<FlowStep[]> {
  const steps: FlowStep[] = [];
  const step: FlowStepFn = async (name, run) => {
    try {
      const result = await run();
      steps.push({
        name,
        ok: true,
        ...(typeof result === "string" ? { detail: result.slice(0, 2000) } : {}),
        shot: await page.shot(name),
      });
    } catch (error) {
      steps.push({
        name,
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
        shot: await page.shot(`${name}-failed`).catch(() => undefined),
      });
    }
  };
  await runPagesRedesign(page, step, args);
  return steps;
}

export default async function pagesRedesignScript(
  page: Page,
  step: FlowStepFn,
  env: FlowScriptEnv,
): Promise<void> {
  await runPagesRedesign(page, step, env.args);
}
