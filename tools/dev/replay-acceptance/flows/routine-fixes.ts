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

const TODO_CREATED = "回放验证个人待办";
const TODO_EDITED = "回放验证个人待办（已改）";

// Re-injected per call so an app kept open across runs never evaluates a stale helper.
const helpers = String.raw`(() => {
  const visible = (el) => !!(el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
  window.__rf = {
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

/**
 * Verifies five inbox, audit, and routine UI fixes against an isolated test copy:
 * 1. Sidebar Inbox badge excludes personal to-dos and matches Pending actionable count.
 * 2. The "Now" ("正在进行") view exits loading cleanly.
 * 3. Creating/editing a personal to-do logs under "To-dos" ("待办"), not "Commands" ("运行命令").
 * 4. Opening an existing saved routine shows "Save" ("保存"), not "Save & run first time".
 * 5. Run history rows omit duplicate daily YYYY-MM-DD period keys.
 */
export async function runRoutineFixes(
  page: Page,
  step: FlowStepFn,
  args: readonly string[] = [],
): Promise<void> {
  const targetRoutine = args[0] ?? "巡检调度（不运行）";
  const js = async <T>(expr: string): Promise<T> => {
    await page.eval(helpers);
    const out = await page.eval<T | { __err: string }>(`(async () => {
      try { return await (${expr}); }
      catch (error) { return { __err: String(error?.message ?? error).slice(0, 500) }; }
    })()`);
    if (out && typeof out === "object" && "__err" in out) throw new Error(out.__err);
    return out as T;
  };

  const readSidebarInboxCount = async (): Promise<number> => {
    const inboxNames = page.texts("workspace.inbox");
    const count = await js<number | null>(`(() => {
      const names = ${JSON.stringify(inboxNames)};
      const button = [...document.querySelectorAll("button")].filter(__rf.visible).find((b) => {
        const label = b.getAttribute("aria-label") || "";
        return names.some((n) => label.startsWith(n + " · "));
      });
      if (!button) return null;
      const match = (button.getAttribute("aria-label") || "").match(/·\\s*(\\d+)\\s*$/);
      return match ? Number(match[1]) : null;
    })()`);
    if (count === null) throw new Error("sidebar_inbox_badge_missing");
    return count;
  };

  const clickTab = async (key: string, exact = false) => {
    const labels = page.texts(key);
    const ok = await js<boolean>(
      `__rf.clickText(document, ${JSON.stringify(labels)}, { exact: ${exact} })`,
    );
    if (!ok) throw new Error(`tab_not_found:${key}`);
    await page.settle(500);
  };

  await step("reset-and-open-inbox", async () => {
    await page.waitForApp(60_000);
    for (let i = 0; i < 3; i++) await page.key("Escape");
    await page.click("workspace.inboxShort", { exact: false });
    await page.settle(600);
    await clickTab("workspace.inboxPending", false);
  });

  await step("sidebar-badge-excludes-personal-todos", async () => {
    const pendingBefore = await readSidebarInboxCount();
    const allLabels = page.texts("workspace.inboxAll");
    const tabCount = await js<number | null>(`(() => {
      const prefixes = ${JSON.stringify(allLabels)};
      const tab = [...document.querySelectorAll('[role="tab"]')].filter(__rf.visible).find((el) => {
        const text = __rf.norm(el.textContent);
        return prefixes.some((p) => text === p || text.startsWith(p + " "));
      });
      if (!tab) return null;
      const match = __rf.norm(tab.textContent).match(/(\\d+)\\s*$/);
      return match ? Number(match[1]) : null;
    })()`);
    if (tabCount !== pendingBefore) {
      throw new Error(`sidebar_badge_mismatch: sidebar=${pendingBefore}, pendingAll=${tabCount}`);
    }

    await clickTab("personalTodos.tab", false);
    const todoTabBefore = await js<number | null>(`(() => {
      const prefixes = ${JSON.stringify(page.texts("personalTodos.tab"))};
      const tab = [...document.querySelectorAll('[role="tab"]')].filter(__rf.visible).find((el) => {
        const text = __rf.norm(el.textContent);
        return prefixes.some((p) => text.startsWith(p));
      });
      if (!tab) return null;
      const match = __rf.norm(tab.textContent).match(/(\\d+)\\s*$/);
      return match ? Number(match[1]) : null;
    })()`);

    await js(`(() => {
      const input = document.querySelector('main input[placeholder]');
      if (!input) throw new Error("todo_quick_input_missing");
      __rf.set(input, ${JSON.stringify(TODO_CREATED)});
      input.form?.requestSubmit();
      return true;
    })()`);
    await page.waitFor(TODO_CREATED, 10_000);
    await page.settle(600);

    const badgeAfter = await readSidebarInboxCount();
    if (badgeAfter !== pendingBefore) {
      throw new Error(
        `sidebar_badge_counted_personal_todo: before=${pendingBefore}, after=${badgeAfter}`,
      );
    }
    const todoTabAfter = await js<number | null>(`(() => {
      const prefixes = ${JSON.stringify(page.texts("personalTodos.tab"))};
      const tab = [...document.querySelectorAll('[role="tab"]')].filter(__rf.visible).find((el) => {
        const text = __rf.norm(el.textContent);
        return prefixes.some((p) => text.startsWith(p));
      });
      if (!tab) return null;
      const match = __rf.norm(tab.textContent).match(/(\\d+)\\s*$/);
      return match ? Number(match[1]) : null;
    })()`);
    if (todoTabBefore !== null && todoTabAfter !== null && todoTabAfter !== todoTabBefore + 1) {
      throw new Error(
        `personal_todo_tab_count_stale: before=${todoTabBefore}, after=${todoTabAfter}`,
      );
    }
    return `sidebar=${badgeAfter}, pending=${tabCount}, personalTodos=${todoTabBefore}->${todoTabAfter}`;
  });

  await step("now-view-exits-loading", async () => {
    await clickTab("nowView.tab", false);
    const deadline = Date.now() + 12_000;
    const loadingLabels = page.texts("common.loading");
    const runningLabels = [
      ...page.texts("nowView.running"),
      ...page.texts("nowView.empty.running"),
    ];
    while (Date.now() < deadline) {
      const state = await js<{ loading: boolean; hasRunningSection: boolean }>(`(() => {
        const panel = document.querySelector('[role="tabpanel"]');
        if (!panel) return { loading: true, hasRunningSection: false };
        const text = __rf.norm(panel.innerText);
        const loading = ${JSON.stringify(loadingLabels)}.some((l) => text === l);
        const hasRunningSection = ${JSON.stringify(runningLabels)}.some((l) => text.includes(l));
        return { loading, hasRunningSection };
      })()`);
      if (!state.loading && state.hasRunningSection) {
        return "NowView left loading and rendered running section";
      }
      await page.settle(200);
    }
    throw new Error("now_view_stuck_on_loading");
  });

  await step("personal-todo-audit-under-todo-not-run", async () => {
    await clickTab("personalTodos.tab", false);
    await page.waitFor(TODO_CREATED, 10_000);
    await js(`(() => {
      const card = [...document.querySelectorAll("main article")].filter(__rf.visible)
        .find((el) => el.innerText.includes(${JSON.stringify(TODO_CREATED)}));
      if (!card) throw new Error("created_todo_card_missing");
      const titleBtn = [...card.querySelectorAll("button")].find((b) => b.innerText.includes(${JSON.stringify(TODO_CREATED)}));
      if (!titleBtn) throw new Error("todo_edit_button_missing");
      titleBtn.click();
      return true;
    })()`);
    await page.settle(300);
    await js(`(() => {
      const input = [...document.querySelectorAll("main input")].filter(__rf.visible)
        .find((el) => el.value === ${JSON.stringify(TODO_CREATED)});
      if (!input) throw new Error("todo_edit_input_missing");
      __rf.set(input, ${JSON.stringify(TODO_EDITED)});
      if (!__rf.clickText(document.querySelector("main") || document, ${JSON.stringify(page.texts("personalTodos.doneButton"))}, { exact: false })) {
        throw new Error("todo_edit_save_missing");
      }
      return true;
    })()`);
    await page.waitFor(TODO_EDITED, 10_000);

    await page.eval(`document.querySelector("[data-audit-trigger]")?.click()`);
    await page.settle(800);

    const todoAuditTexts = [
      ...page.texts("personalTodos.audit.create"),
      ...page.texts("personalTodos.audit"),
    ];
    await js(`(() => {
      const main = document.querySelector("main") || document;
      if (!__rf.clickText(main, ${JSON.stringify(page.texts("activity.kind.todo"))}, { exact: false })) {
        throw new Error("audit_todo_filter_missing");
      }
      return true;
    })()`);
    await page.settle(800);
    const inTodoFilter = await js<boolean>(`(() => {
      const main = document.querySelector("main");
      const text = __rf.norm(main?.innerText || "");
      return ${JSON.stringify(todoAuditTexts)}.some((label) => text.includes(label));
    })()`);
    if (!inTodoFilter) throw new Error("personal_todo_missing_from_todo_audit_filter");

    await js(`(() => {
      const main = document.querySelector("main") || document;
      if (!__rf.clickText(main, ${JSON.stringify(page.texts("activity.kind.run"))}, { exact: false })) {
        throw new Error("audit_run_filter_missing");
      }
      return true;
    })()`);
    await page.settle(800);
    const leakedToRunFilter = await js<boolean>(`(() => {
      const main = document.querySelector("main");
      const text = __rf.norm(main?.innerText || "");
      return ${JSON.stringify(todoAuditTexts)}.some((label) => text.includes(label));
    })()`);
    if (leakedToRunFilter) throw new Error("personal_todo_leaked_into_commands_audit_filter");

    // Clean up the synthetic to-do so subsequent flows on a shared profile see a tidy inbox.
    await page.click("workspace.inboxShort", { exact: false });
    await page.settle(500);
    await clickTab("personalTodos.tab", false);
    await js(`(() => {
      const card = [...document.querySelectorAll("main article")].filter(__rf.visible)
        .find((el) => el.innerText.includes(${JSON.stringify(TODO_EDITED)}));
      if (!card) return true;
      const titleBtn = [...card.querySelectorAll("button")].find((b) => b.innerText.includes(${JSON.stringify(TODO_EDITED)}));
      titleBtn?.click();
      return true;
    })()`);
    await page.settle(300);
    await js(`(() => {
      __rf.clickText(document.querySelector("main") || document, ${JSON.stringify(page.texts("personalTodos.deleteShort"))}, { exact: true });
      return true;
    })()`);
    await page.settle(400);
    return "personal to-do logged under To-dos filter and absent from Commands filter";
  });

  await step("existing-routine-save-cta-and-run-history-date", async () => {
    await page.eval(`document.querySelector("[data-routines-trigger]")?.click()`);
    await page.waitFor("routines.title", 15_000);
    await page.settle(600);

    const openedName = await js<string>(`(() => {
      const buttons = [...document.querySelectorAll("main button")].filter(__rf.visible);
      const preferred = buttons.find((b) => __rf.norm(b.innerText).startsWith(${JSON.stringify(targetRoutine)}));
      const fallback = buttons.find((b) => {
        const first = (b.innerText || "").split("\\n")[0]?.trim() || "";
        return first && !${JSON.stringify(page.texts("routines.new"))}.includes(first)
          && !first.startsWith("启用") && !first.startsWith("Enable");
      });
      const chosen = preferred ?? fallback;
      if (!chosen) throw new Error("saved_routine_row_missing");
      chosen.click();
      return (chosen.innerText || "").split("\\n")[0]?.trim() || "";
    })()`);
    await page.settle(800);

    const autoSaveLabels = page.texts("routines.detail.autoSave");
    const saveLabels = page.texts("common.save");
    const firstRunLabels = page.texts("routines.saveAndRunFirst");
    const ctaCheck = await js<{ hasSaveOrAuto: boolean; hasFirstRun: boolean }>(`(() => {
      const dialog = __rf.topDialog();
      if (!dialog) throw new Error("routine_detail_dialog_missing");
      const text = __rf.norm(dialog.innerText);
      const labels = [...dialog.querySelectorAll("button")].filter(__rf.visible).map((b) => __rf.norm(b.innerText));
      return {
        hasSaveOrAuto: ${JSON.stringify(autoSaveLabels)}.some((l) => text.includes(l)) || ${JSON.stringify(saveLabels)}.some((l) => labels.includes(l)),
        hasFirstRun: ${JSON.stringify(firstRunLabels)}.some((l) => labels.includes(l)),
      };
    })()`);
    if (!ctaCheck.hasSaveOrAuto) throw new Error("existing_routine_missing_autosave_or_save");
    if (ctaCheck.hasFirstRun) throw new Error("existing_routine_still_shows_save_and_run_first");

    const historyCheck = await js<{ rowCount: number; duplicates: string[] }>(`(() => {
      const dialog = __rf.topDialog();
      if (!dialog) throw new Error("routine_detail_dialog_missing");
      const times = [...dialog.querySelectorAll("time[datetime]")].filter(__rf.visible);
      const duplicates = [];
      for (const el of times) {
        const dt = el.getAttribute("datetime") || "";
        const parsed = new Date(dt);
        if (Number.isNaN(parsed.getTime())) continue;
        const localDate = [
          parsed.getFullYear(),
          String(parsed.getMonth() + 1).padStart(2, "0"),
          String(parsed.getDate()).padStart(2, "0"),
        ].join("-");
        const rowText = __rf.norm(el.parentElement?.innerText || "");
        if (rowText.includes("· " + localDate)) duplicates.push(rowText);
      }
      return { rowCount: times.length, duplicates };
    })()`);
    if (historyCheck.duplicates.length > 0) {
      throw new Error(`run_history_repeated_daily_date: ${historyCheck.duplicates[0]}`);
    }
    if (historyCheck.rowCount === 0) {
      throw new Error("run_history_expected_seeded_daily_run_row");
    }

    await page.key("Escape");
    await page.settle(300);
    return `routine="${openedName}", save CTA verified, ${historyCheck.rowCount} run history row(s) without duplicate YYYY-MM-DD`;
  });
}

export async function routineFixes(page: Page, args: readonly string[] = []): Promise<FlowStep[]> {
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
  await runRoutineFixes(page, step, args);
  return steps;
}

export default async function routineFixesScript(
  page: Page,
  step: FlowStepFn,
  env: FlowScriptEnv,
): Promise<void> {
  await runRoutineFixes(page, step, env.args);
}
