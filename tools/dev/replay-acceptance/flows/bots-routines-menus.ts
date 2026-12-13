import type { Page } from "../../cdp/page.ts";
import type { FlowScriptEnv, FlowStepFn } from "./routine-fixes.ts";

/**
 * Regression: app menu, Bot and group lifecycle, routines, and personal to-dos.
 * Deterministic only — no model call, no native dialog (pickers and openExternal are not touched),
 * the test Bot and group are archived, restored, then permanently deleted; the routine is deleted.
 * Runs against an isolated Chinese-language replay fixture.
 */
const BOT = "回归客服";
const ROLE = "客服专员";
const GROUP = "回归群";
const ROUTINE = "回归调度";

// In-page helpers, redefined per call: React needs the native value setter plus input/change events,
// and modals are <dialog> elements found through their visible heading.
const helpers = String.raw`(() => {
  window.__rg = {
    visible: (el) => !!el.getClientRects().length,
    set(el, v) {
      const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
        : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return el.value;
    },
    modal(title) {
      const d = [...document.querySelectorAll('dialog[open],[role="dialog"]')].filter(this.visible)
        .find(el => [...el.querySelectorAll("h1,h2,h3")].some(h => h.innerText.trim() === title));
      if (!d) throw new Error("no modal " + title);
      return d;
    },
    button(root, text, last = true) {
      const bs = [...root.querySelectorAll("button,[role=menuitem],[role=option],summary")]
        .filter((b) => this.visible(b) && ((b.innerText || "").trim() === text ||
          b.getAttribute("aria-label") === text || b.querySelector("strong")?.innerText.trim() === text));
      const b = last ? bs[bs.length - 1] : bs[0];
      if (!b) throw new Error("no button " + text);
      b.scrollIntoView({ block: "center" });
      b.click();
      return true;
    },
    sidebar(name) {
      const b = [...document.querySelectorAll("nav button")].find((b) => this.visible(b) && b.innerText.split("\n")[0].trim() === name);
      if (!b) throw new Error("no sidebar row " + name);
      b.click();
      return true;
    },
    more(panelId) {
      const b = document.getElementById(panelId)?.querySelector('button[aria-haspopup="menu"]');
      if (!b) throw new Error("panel menu missing: " + panelId);
      b.click();
      return true;
    },
  };
  return true;
})()`;

export default async function (page: Page, step: FlowStepFn, _env: FlowScriptEnv) {
  const js = async <T = unknown>(body: string) => {
    await page.eval(helpers);
    const result = await page.eval<T | { __driverError: string }>(`(async () => {
      try { return await (${body}); }
      catch (error) { return { __driverError: String(error?.message ?? error).slice(0, 500) }; }
    })()`);
    if (result && typeof result === "object" && "__driverError" in result)
      throw new Error(result.__driverError);
    return result as T;
  };
  const expectText = async (...texts: string[]) => {
    const missing: string[] = [];
    for (const t of texts) if (!(await page.has(t))) missing.push(t);
    if (missing.length) throw new Error(`missing: ${missing.join(", ")}`);
    return `found ${texts.join(" / ")}`;
  };
  const waitForUi = async (condition: string, detail: string) => {
    const deadline = Date.now() + 15_000;
    while (!(await js<boolean>(condition))) {
      if (Date.now() >= deadline) throw new Error(detail);
      await page.settle(100);
    }
  };
  const menu = async (item: string) => {
    await page.click("个人与应用菜单");
    await page.click(item, { exact: false });
    await page.settle(600);
  };
  const closeDialog = async () => {
    await page.shot("dialog-before-close");
    await js(`__rg.button(document, "关闭")`);
  };

  await step("reset", async () => {
    await page.waitFor("待办", 60_000);
    for (let i = 0; i < 3; i++) await page.key("Escape");
  });

  // ---- A. avatar / app menu ----
  await step("menu-items", async () => {
    await page.click("个人与应用菜单");
    const out = await expectText(
      "更换头像",
      "关于你",
      "设置",
      "官网",
      "关于 Pi Bot",
      "问题反馈",
      "检查更新",
    );
    await page.key("Escape");
    return out;
  });
  await step("avatar-dialog", async () => {
    await menu("更换头像");
    const out = await expectText("个人头像", "上传图片", "支持 PNG、JPEG、WebP，最大 8 MB");
    await closeDialog();
    return out;
  });
  await step("about-you-opens-user-memory", async () => {
    await menu("关于你");
    const found = await page.eval<boolean>(
      `!!document.querySelector('dialog[open][data-app-dialog="about-you"] [data-memory-scope="user"][data-memory-owner="user"]')`,
    );
    if (!found) throw new Error("About you user memory missing");
    await page.click("更多 ▾");
    const out = await expectText("导出为 Markdown");
    await page.key("Escape");
    // Escape closes the 更多 submenu, and in the current dialog the dialog itself as well.
    if (
      await page.eval<boolean>(
        `!!document.querySelector('dialog[open][data-app-dialog="about-you"]')`,
      )
    )
      await closeDialog();
    return out;
  });
  await step("about-version-and-licences", async () => {
    await menu("关于 Pi Bot");
    const version = await js<string>(
      `(document.body.innerText.match(/版本 \\d+\\.\\d+\\.\\d+/) || [""])[0]`,
    );
    const kernel = await js<string>(
      `(document.body.innerText.match(/内核 pi [\\d.]+/) || [""])[0]`,
    );
    if (!version || !kernel) throw new Error("no version or kernel line");
    await js(
      `document.querySelector('button[data-about-dependencies]')?.click() ?? [...document.querySelectorAll("button")].find((b) => b.innerText.startsWith("第三方依赖与许可"))?.click()`,
    );
    await page.settle();
    await js(
      `__rg.set([...document.querySelectorAll("input")].find((i) => i.placeholder === "搜索依赖、版本或许可"), "electron")`,
    );
    await page.settle();
    const hit = await page.has("electron-updater");
    await closeDialog();
    if (!hit) throw new Error("licence search found no electron-updater");
    return `${version} · ${kernel}`;
  });
  await step("check-update", async () => {
    await menu("检查更新");
    await page.waitFor("当前版本", 15_000);
    const out = await expectText("重新检查", "不发送任何身份或使用数据");
    await closeDialog();
    return out;
  });
  await step("feedback-dialog", async () => {
    await menu("问题反馈");
    // Current dialog wording; the privacy promise itself is unchanged.
    const out = await expectText(
      "遇到了什么问题",
      "复制反馈内容",
      "导出日志",
      "不含聊天正文和文件内容",
    );
    await closeDialog();
    return out;
  });

  // ---- B. new Bot paths and Bot panel ----
  await step("custom-bot-needs-job", async () => {
    // The same sidebar menu opens the Bot and group forms.
    await page.eval(`document.querySelector("[data-new-menu-trigger]").click()`);
    await page.settle(300);
    await page.eval(`document.querySelector("[data-new-menu=bot]").click()`);
    await page.settle(500);
    await page.click("builtin.custom.createByDescription");
    await page.waitFor("builtin.custom.byDescriptionTitle");
    await page.fill("builtin.custom.name", "x");
    const disabled = await js<boolean>(
      `__rg.modal("新建 Bot").querySelector('button[type="submit"]')?.disabled === true`,
    );
    if (!disabled) throw new Error("create enabled without a job description");
    await page.waitFor("workspace.jobRequired");
    await page.shot("custom-bot-validation");
    await js(`__rg.button(__rg.modal("新建 Bot"), "新建 Bot")`);
    return "create disabled until the job description is filled";
  });
  await step("role-template-create", async () => {
    await page.fill("builtin.custom.describePlaceholder", ROLE);
    await page.click(ROLE, { exact: false });
    await page.waitFor("builtin.role.permissions");
    await expectText("自带技能 · 3");
    await page.click("builtin.role.permissions", { exact: false });
    await page.waitFor("builtin.role.permGroupNever");
    const commandDenied = await js<boolean>(`(() => {
      const dialog = __rg.modal("新建 Bot");
      const heading = [...dialog.querySelectorAll("h3")].find((el) =>
        ${JSON.stringify(page.texts("builtin.role.permGroupNever"))}.includes(el.innerText));
      return Boolean(heading && ${JSON.stringify(page.texts("builtin.role.permCmdNeverTitle"))}
        .some((label) => heading.parentElement.innerText.includes(label)));
    })()`);
    if (!commandDenied) throw new Error("customer support role does not deny running commands");
    await js(`(() => {
      const dialog = __rg.modal("新建 Bot");
      const title = [...dialog.querySelectorAll("h2")].find((el) =>
        ${JSON.stringify(page.texts("builtin.role.permissions"))}.includes(el.innerText));
      if (!title?.parentElement.querySelector("button")) throw new Error("role_permissions_back_missing");
      title.parentElement.querySelector("button").click();
    })()`);
    await page.fill("builtin.role.name", BOT);
    await page.shot("role-create-preview");
    await page.click("builtin.role.create");
    await page.waitFor(BOT, 30_000);
    await page.waitForApp();
  });
  await step("bot-panel-tabs", async () => {
    await page.eval(
      `document.querySelector("[data-chat-header] [data-bot-panel-trigger]").click()`,
    );
    await page.waitFor("workspace.panel.topics");
    await page.settle(600);
    await expectText("panel.chooseModel", "panel.habits", "panel.persona");
    await js(`__rg.button(document.getElementById("bot-panel"), "它是谁")`);
    await expectText("workspace.persona", "builtin.profile.norms");
    await page.shot("bot-profile-details");
    await js(`__rg.button(document.getElementById("bot-panel"), "技能")`);
    await page.settle(500);
    await expectText("工单分诊", "客户回复草稿", "常见问题维护", "常用计划");
    await page.shot("bot-profile-skills");
    await js(`__rg.button(document.getElementById("bot-panel"), "权限")`);
    await page.settle(500);
    // The role denies commands; open the folded operations category to see the override.
    await page.waitFor("panel.permissionOverview");
    await js(
      `__rg.button(document.getElementById("bot-panel"), "${page.texts("permissions.operations")[0]}")`,
    );
    return expectText("已单独设置", "恢复");
  });
  await step("bot-run-limit-validation", async () => {
    // Run limits are a property of a saved topic. Use the seeded one without sending a prompt.
    await js(`document.querySelector('#bot-panel [aria-label="关闭"]').click()`);
    await js(`__rg.sidebar("巡检研究员")`);
    await page.settle(600);
    await js(`document.querySelector("[data-chat-header] [data-bot-panel-trigger]").click()`);
    await page.waitFor("panel.moreSettings");
    await js(`__rg.button(document.getElementById("bot-panel"), "更多设置")`);
    await page.waitFor("execution.nextBudget");
    await js(`__rg.button(document.getElementById("bot-panel"), "下次运行的上限")`);
    await page.fill("execution.limit.toolCalls", "-5");
    const out = await expectText("请输入 1 到 10000 之间的有效数字。");
    await js(`__rg.button(document.getElementById("bot-panel"), "恢复默认")`);
    return out;
  });

  // ---- G. group ----
  await step("group-create", async () => {
    await js(`document.querySelector("#bot-panel [aria-label=关闭]").click()`);
    await page.eval(`document.querySelector("[data-new-menu-trigger]").click()`);
    await page.settle(300);
    await page.eval(`document.querySelector("[data-new-menu=group]").click()`);
    await page.settle(500);
    await js(
      `(() => { for (const n of ["Pi", ${JSON.stringify(BOT)}]) { const b = [...document.querySelectorAll("button")].filter((b) => __rg.visible(b) && b.innerText.split("\\n")[0].trim() === n).pop(); b.click(); } return true; })()`,
    );
    await js(
      `__rg.set([...document.querySelectorAll("input")].find((i) => i.placeholder === "比如：客户访谈整理"), ${JSON.stringify(GROUP)})`,
    );
    await page.click("workspace.createStart");
    await page.waitFor("告诉统筹要做什么", 15_000);
  });
  await step("group-panel", async () => {
    await page.eval(
      `document.querySelector("[data-chat-header] [data-bot-panel-trigger]").click()`,
    );
    await page.waitFor("group.details");
    await page.settle(600);
    const out = await expectText("2 个 Bot", "统筹", "群公告", "自动来回上限", "归档");
    await js(`__rg.button(document.getElementById("group-panel"), "技能")`);
    await page.settle(400);
    await expectText("群成员技能", "群共享记忆");
    await page.shot("group-profile-skills");
    await js(`__rg.button(document.getElementById("group-panel"), "群资料")`);
    return out;
  });
  await step("group-archive-restore", async () => {
    await js(`__rg.button(document.getElementById("group-panel"), "归档")`);
    await page.waitFor("可以在侧栏底部「已归档」里恢复", 15000);
    await js(`__rg.button([...document.querySelectorAll('dialog[open]')].at(-1), "归档")`);
    await page.settle(800);
    await js(`document.querySelector("[data-sidebar-archive]").click()`);
    await page.waitFor("已归档的群聊");
    await page.settle(800);
    await js(
      `(() => { const button = [...document.querySelectorAll("button")].find((b) => __rg.visible(b) && b.innerText.trim() === "恢复群聊" && b.parentElement.innerText.includes(${JSON.stringify(GROUP)})); if (!button) throw new Error("archive row missing"); button.click(); return true; })()`,
    );
    await page.settle(800);
    await expectText("已恢复，群保持暂停");
    await page.key("Escape");
    await js(`__rg.sidebar(${JSON.stringify(GROUP)})`);
    await page.settle(600);
    await page.eval(
      `document.querySelector("[data-chat-header] [data-bot-panel-trigger]").click()`,
    );
    await page.waitFor("group.details");
    await page.settle(400);
  });
  await step("group-dissolve", async () => {
    const direct = await js<boolean>(
      `document.getElementById("group-panel").innerText.includes("解散群聊")`,
    );
    if (direct) throw new Error("Active group still exposes permanent deletion");
    await js(`__rg.button(document.getElementById("group-panel"), "归档")`);
    await page.waitFor("可以在侧栏底部「已归档」里恢复", 15000);
    await js(`__rg.button([...document.querySelectorAll('dialog[open]')].at(-1), "归档")`);
    await page.settle(800);
    await js(`document.querySelector("[data-sidebar-archive]").click()`);
    await page.waitFor(GROUP, 15000);
    await js(
      `__rg.button([...document.querySelectorAll('[data-archived-group]')].find(row => row.innerText.includes(${JSON.stringify(GROUP)})), "解散")`,
    );
    await page.waitFor("聊天、任务和文件会被删除，不能恢复", 15000);
    await js(`__rg.button([...document.querySelectorAll('dialog[open]')].at(-1), "解散")`);
    await page.settle(1200);
    if (
      await js<boolean>(
        `[...document.querySelectorAll('[data-archived-group]')].some(row => row.innerText.includes(${JSON.stringify(GROUP)}))`,
      )
    )
      throw new Error("Group still archived after permanent deletion");
    await page.key("Escape");
  });

  // ---- R. routines (deleted at the end; never run) ----
  const newRoutine = async () => {
    await page.click("新建任务");
    await page.settle(600);
    await js(`(() => {
      const d = __rg.modal("新建任务");
      __rg.set(d.querySelector("input:not([type])"), ${JSON.stringify(ROUTINE)});
      const s = d.querySelector("select");
      __rg.set(s, [...s.options].find((o) => o.text === ${JSON.stringify(BOT)}).value);
      __rg.set(d.querySelector("textarea"), "回归测试，不会运行。");
      return true;
    })()`);
  };
  await step("routine-weekly-needs-day", async () => {
    await page.click("例行任务");
    await newRoutine();
    await js(`__rg.button(__rg.modal("新建任务"), "每周（可多选）")`);
    await page.settle(300);
    // Weekly starts on Monday; turning that day chip off leaves no day.
    await js(`__rg.button(__rg.modal("新建任务"), "周一")`);
    await js(`__rg.button(__rg.modal("新建任务"), "只保存")`);
    await page.settle(800);
    return expectText("请至少选择一天。");
  });
  await step("routine-cron-validation", async () => {
    await js(`__rg.button(__rg.modal("新建任务"), "高级 cron")`);
    await page.settle(250);
    await js(
      `__rg.set(__rg.modal("新建任务").querySelector('input[maxlength="200"]'), "0 25 * * *")`,
    );
    await page.waitFor("小时必须在 0–23 范围内", 15000);
    await js(
      `__rg.set(__rg.modal("新建任务").querySelector('input[maxlength="200"]'), "* * * * *")`,
    );
    // This flow targets the packaged instance's production minimum, not the one-minute dev override.
    await page.waitFor("执行间隔小于当前最小间隔", 15000);
    return "invalid hour and production minimum explain the cron field without creating a task";
  });
  await step("routine-once-past-rejected", async () => {
    await js(`__rg.button(__rg.modal("新建任务"), "指定时间仅一次")`);
    await page.settle(300);
    await js(`(() => {
      const modal = __rg.modal("新建任务");
      const button = [...modal.querySelectorAll('button[aria-haspopup="dialog"]')].find((el) =>
        el.getAttribute("aria-labelledby")?.split(" ").some((id) =>
          ${JSON.stringify(page.texts("routines.once.time"))}.includes(document.getElementById(id)?.textContent)));
      if (!button) throw new Error("once_date_picker_missing");
      button.click();
    })()`);
    await page.settle(250);
    await js(`(() => {
      const popup = [...__rg.modal("新建任务").querySelectorAll('[role="dialog"]')].find(__rg.visible);
      __rg.button(popup, ${JSON.stringify(page.texts("datePicker.previousMonth")[0])});
      const date = popup.querySelector('button[data-past]:not([data-outside]):not([aria-disabled="true"])');
      if (!date) throw new Error("past_calendar_day_missing");
      date.click();
    })()`);
    await page.settle(450);
    await page.key("Escape");
    await js(`(async () => {
      const modal = __rg.modal("新建任务");
      for (let i = 0; i < 60; i++) {
        if (modal.innerText.includes("T09:00") || /T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z/.test(modal.innerText))
          return __rg.button(modal, "只保存");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error("past_date_not_resolved");
    })()`);
    await page.settle(800);
    const out = await expectText("新预约必须是未来时间，请修改。");
    await page.shot("routine-invalid-once");
    // Closing a dirty form asks first; discard so the next step starts clean.
    await js(`__rg.button(__rg.modal("新建任务"), "关闭")`);
    await page.settle(300);
    await expectText("放弃未保存的修改？");
    await js(`__rg.button(document, "丢弃更改")`);
    await page.settle(400);
    return out;
  });
  await step("routine-daily-save", async () => {
    await newRoutine();
    // Keep this created task away from the current minute even during a long screenshot matrix.
    const future = new Date(Date.now() + 12 * 60 * 60_000);
    const time = `${String(future.getHours()).padStart(2, "0")}:${String(future.getMinutes()).padStart(2, "0")}`;
    await js(`(() => {
      const modal = __rg.modal("新建任务");
      const button = [...modal.querySelectorAll('button[aria-haspopup="dialog"]')].find((el) =>
        el.getAttribute("aria-labelledby")?.split(" ").some((id) =>
          ${JSON.stringify(page.texts("routines.time"))}.includes(document.getElementById(id)?.textContent)));
      if (!button) throw new Error("daily_time_picker_missing");
      button.click();
    })()`);
    await page.settle(250);
    for (const [key, value] of [
      ["datePicker.hour", time.slice(0, 2)],
      ["datePicker.minute", time.slice(3)],
    ] as const) {
      await js(`(() => {
        const popup = [...__rg.modal("新建任务").querySelectorAll('[role="dialog"]')].find(__rg.visible);
        const input = [...(popup?.querySelectorAll('input[inputmode="numeric"]') ?? [])].find((el) =>
          ${JSON.stringify(page.texts(key))}.includes(el.getAttribute("aria-label")));
        if (!input) throw new Error("daily_time_segment_missing");
        input.focus();
        __rg.set(input, ${JSON.stringify(value)});
      })()`);
    }
    await page.key("Escape");
    await js(`__rg.button(__rg.modal("新建任务"), "只保存")`);
    await page.settle(1200);
    return expectText(ROUTINE, `每天 ${time}`);
  });
  await step("routine-pause-resume", async () => {
    await page.click(`启用 · ${ROUTINE}`);
    await page.settle(600);
    await expectText("已停用");
    await page.click(`启用 · ${ROUTINE}`);
    await page.settle(600);
  });
  await step("routine-detail-delete", async () => {
    await js(
      `[...document.querySelectorAll("main button")].find((b) => b.innerText.split("\\n")[0] === ${JSON.stringify(ROUTINE)}).click()`,
    );
    await page.settle(800);
    // The edit dialog is titled with the routine's own name.
    await expectText(ROUTINE, "routines.runNow", "routines.detail.recentRuns");
    await page.shot("routine-detail");
    await page.click("routines.detail.deleteTask");
    await page.settle(400);
    await expectText(`删除「${ROUTINE}」？`, "过去的运行结果还在", "记录");
    await js(
      `__rg.button(__rg.modal(${JSON.stringify(ROUTINE)}).querySelector('[role="alertdialog"]'), "删除任务")`,
    );
    await waitForUi(
      `!document.querySelector('dialog[open]') &&
        ![...document.querySelectorAll('main button strong')].some((name) =>
          __rg.visible(name) && name.textContent.trim() === ${JSON.stringify(ROUTINE)})`,
      "routine still listed after deleting it",
    );
  });

  // ---- Also: 待办 tabs ----
  await step("inbox-tabs", async () => {
    await js(
      `[...document.querySelectorAll("button")].find((b) => __rg.visible(b) && b.innerText.split("\\n")[0].trim() === "待办").click()`,
    );
    await page.settle(600);
    return expectText("workspace.inboxPending", "personalTodos.tab", "workspace.inboxAll");
  });

  await step("personal-todo-crud", async () => {
    const original = "回归个人待办";
    const edited = "回归个人待办已改";
    await page.click("personalTodos.tab", { exact: false });
    await page.click("personalTodos.list");
    await page.fill("personalTodos.new", original);
    await page.click("personalTodos.doneButton");
    await page.waitFor(original);
    const editTodo = async (name: string) => {
      await js(`(() => {
        const row = [...document.querySelectorAll("main article")].find((el) =>
          __rg.visible(el) && el.innerText.includes(${JSON.stringify(name)}));
        const title = [...(row?.querySelectorAll("button strong") ?? [])].find((el) =>
          el.innerText.trim() === ${JSON.stringify(name)});
        if (!title) throw new Error("todo row title missing");
        title.closest("button").click();
      })()`);
      await page.settle(200);
    };
    await editTodo(original);
    await page.fill("personalTodos.title", edited);
    await js(
      `__rg.button(document.querySelector("main form[data-todo-color]"), ${JSON.stringify(`${page.texts("personalTodos.doneButton")[0]} ↵`)})`,
    );
    await page.waitFor(edited);
    await js(`(() => {
      const row = [...document.querySelectorAll("main article")].find((el) =>
        __rg.visible(el) && el.innerText.includes(${JSON.stringify(edited)}));
      if (!row) throw new Error("updated todo row missing");
      return __rg.button(row, ${JSON.stringify(page.texts("personalTodos.complete")[0])});
    })()`);
    await page.settle(700);
    await page.click("personalTodos.done", { exact: false });
    await page.waitFor(edited);
    await editTodo(edited);
    await page.click("personalTodos.deleteShort");
    await page.waitFor("personalTodos.undo");
    const visible = await js<boolean>(`[...document.querySelectorAll("main article")].some((el) =>
      __rg.visible(el) && el.innerText.includes(${JSON.stringify(edited)}))`);
    if (visible) throw new Error("deleted todo remains visible");
    if (await js<boolean>(`Boolean(document.querySelector('[role="alertdialog"]'))`)) {
      throw new Error("ordinary todo delete showed confirmation instead of Undo");
    }
    await page.click("personalTodos.undo");
    await page.waitFor(edited);
    await editTodo(edited);
    await page.click("personalTodos.deleteShort");
    await page.waitFor("personalTodos.undo");
    return "to-do created, updated, completed, deleted and restored through Undo";
  });

  // ---- archive, restore from the sidebar, then permanently delete the test Bot after a second archive ----
  // The profile mounts a loading frame before its More menu and archive action are ready.
  const waitBotPanel = () =>
    waitForUi(
      `(() => { const menu = document.querySelector('#bot-panel button[aria-haspopup="menu"]:enabled'); return !!menu && __rg.visible(menu); })()`,
      "Bot profile More menu did not become available",
    );
  const activeBot = `[...document.querySelectorAll('nav button[data-sidebar-key^="dm:"]')].some(
    (button) => __rg.visible(button) && button.querySelector("strong")?.textContent.trim() === ${JSON.stringify(BOT)})`;
  const archivedBot = `[...document.querySelectorAll("[data-archived-bot]")].find(
    (row) => __rg.visible(row) && row.innerText.includes(${JSON.stringify(BOT)}))`;
  const openArchive = async () => {
    await waitForUi(
      `!!document.querySelector("[data-sidebar-archive]:enabled")`,
      "sidebar archive is unavailable",
    );
    await page.pointer("[data-sidebar-archive]");
    await waitForUi(`!!(${archivedBot})`, "archived Bot row did not appear");
  };
  await step("bot-archive", async () => {
    await js(`__rg.sidebar(${JSON.stringify(BOT)})`);
    await page.settle(800);
    await page.eval(
      `document.querySelector("[data-chat-header] [data-bot-panel-trigger]").click()`,
    );
    await waitBotPanel();
    await js(`__rg.more("bot-panel")`);
    await page.settle(300);
    await js(`__rg.button(document, "归档")`);
    await page.settle(400);
    await expectText("归档会停止运行并收起 Bot", "可以在侧栏底部「已归档」里恢复");
    await js(
      `(() => { const c = [...document.querySelectorAll("button")].find((b) => __rg.visible(b) && b.innerText.trim() === "取消"); [...c.parentElement.querySelectorAll("button")].find((b) => b.innerText.trim() === "归档").click(); return true; })()`,
    );
    await page.settle(1500);
    if (
      await js<boolean>(
        `[...document.querySelectorAll("button")].some((b) => b.innerText.split("\\n")[0].trim() === ${JSON.stringify(BOT)})`,
      )
    )
      throw new Error("Bot still in sidebar");
  });
  await step("bot-archive-restore", async () => {
    await openArchive();
    await page.waitFor("已归档的 Bot");
    await js(`__rg.button(${archivedBot}, "恢复 Bot")`);
    await waitForUi(
      `(${activeBot}) && !(${archivedBot})`,
      "restored Bot did not return to the sidebar",
    );
    const profileTrigger = "[data-chat-header] [data-bot-panel-trigger]";
    await waitForUi(
      `(() => { const trigger = document.querySelector(${JSON.stringify(profileTrigger)}); return trigger?.matches(":enabled") && trigger.innerText.trim() === ${JSON.stringify(BOT)}; })()`,
      "restored Bot chat did not become ready",
    );
    if (!(await js<boolean>(`!!document.getElementById("bot-panel")`)))
      await page.pointer(profileTrigger);
    await waitBotPanel();
    await js(`__rg.more("bot-panel")`);
    await waitForUi(
      `[...document.querySelectorAll('[role=menu] [role=menuitem]')].some((button) =>
        __rg.visible(button) && !button.disabled && button.innerText.trim() === "归档")`,
      "archive action did not become available",
    );
    await js(`__rg.button(document.querySelector("[role=menu]:popover-open"), "归档")`);
    await page.waitFor("可以在侧栏底部「已归档」里恢复", 15000);
    await js(`__rg.button([...document.querySelectorAll('dialog[open]')].at(-1), "归档")`);
    await waitForUi(`!(${activeBot})`, "Bot still in sidebar after archiving it again");
  });
  await step("bot-permanent-delete", async () => {
    await openArchive();
    await expectText("天后自动删除");
    const openDelete = () => js(`__rg.button(${archivedBot}, "彻底删除")`);
    await openDelete();
    await page.waitFor("聊天、任务和文件会被删除，不能恢复", 15000);
    await js(`__rg.button([...document.querySelectorAll('dialog[open]')].at(-1), "取消")`);
    await page.settle(400);
    if (!(await page.has(BOT))) throw new Error("Cancel removed archived Bot");
    await openDelete();
    await page.waitFor("聊天、任务和文件会被删除，不能恢复", 15000);
    await js(`__rg.button([...document.querySelectorAll('dialog[open]')].at(-1), "彻底删除")`);
    await page.settle(1200);
    if (
      await js<boolean>(
        `[...document.querySelectorAll('[data-archived-bot]')].some(row => row.innerText.includes(${JSON.stringify(BOT)}))`,
      )
    )
      throw new Error("Bot still archived after permanent deletion");
    await page.key("Escape");
  });
}
