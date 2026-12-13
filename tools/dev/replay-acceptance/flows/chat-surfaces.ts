import type { Page } from "../../cdp/page.ts";
import type { FlowScriptEnv, FlowStepFn } from "./routine-fixes.ts";

/**
 * Checks a seeded direct chat's composer, menus, Tasks pane and global search, then visits
 * To-dos, Routines and Records. No messages are sent and no native pickers are opened.
 * Run with the Chinese fixture, passing the seeded Bot name and a search term.
 */

// In-page helpers, redefined per call (an app that stays open keeps an older driver's copy otherwise).
const helpers = String.raw`(() => {
  const visible = (el) => !!el.getClientRects().length;
  window.__cs = {
    visible,
    composer: () => [...document.querySelectorAll("textarea")].filter((e) => visible(e) && !e.disabled).pop(),
    set(el, v) {
      el.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return el.value;
    },
    // Popovers, menus and <dialog>s that are currently shown.
    layers: () => [...document.querySelectorAll("[role=menu],[role=dialog],[role=listbox],[popover],dialog[open]")].filter(visible),
    layerText: () => window.__cs.layers().map((e) => e.innerText).join(" || "),
    button(text, root = document) {
      return [...root.querySelectorAll("button,[role=menuitem],[role=tab]")].filter(visible)
        .find((b) => (b.innerText.trim().split("\n")[0] || b.getAttribute("aria-label") || "") === text) ?? null;
    },
    click(text, root) {
      const b = window.__cs.button(text, root);
      if (!b || b.disabled) return false;
      b.click();
      return true;
    },
    header: () => document.querySelector("[data-chat-header]"),
    headerButton: (label) => [...document.querySelectorAll("[data-chat-header] button")].filter(visible)
      .find((b) => b.getAttribute("aria-label") === label || b.innerText.trim() === label) ?? null,
  };
  return true;
})()`;

export default async function chatSurfaces(page: Page, step: FlowStepFn, env: FlowScriptEnv) {
  const bot = env.args[0] ?? "Pi";
  const term = env.args[1] ?? "";
  const cdp = (page as unknown as { cdp: { send(m: string, p?: object): Promise<unknown> } }).cdp;
  const js = async <T>(body: string) => {
    await page.eval(helpers);
    const result = await page.eval<T | { __driverError: string }>(`(async () => {
      try { return await (${body}); }
      catch (error) { return { __driverError: String(error?.message ?? error).slice(0, 500) }; }
    })()`);
    if (result && typeof result === "object" && "__driverError" in result)
      throw new Error(result.__driverError);
    return result as T;
  };
  const need = async (body: string, what: string) => {
    if (!(await js<boolean>(body))) throw new Error(`missing: ${what}`);
  };
  const waitForDom = async (body: string, what: string) => {
    const deadline = Date.now() + 8000;
    while (!(await js<boolean>(body))) {
      if (Date.now() >= deadline) throw new Error(`timed out waiting for: ${what}`);
      await page.settle(100);
    }
  };
  const clickControl = async (selector: string, what: string) => {
    const find = `[...document.querySelectorAll(${JSON.stringify(selector)})].find((el) => window.__cs.visible(el) && !el.matches(":disabled"))`;
    await waitForDom(`!!(${find})`, what);
    await page.pointer(selector);
  };
  const labels = (keys: string[]) => keys.map((key) => page.texts(key)[0]);
  const byLabel = (selector: string, key: string) =>
    `${selector}[aria-label=${JSON.stringify(page.texts(key)[0])}]`;
  const openBot = async () => {
    const find = `[...document.querySelectorAll('nav button[data-sidebar-key^="dm:"]')]
      .find((el) => el.querySelector("strong")?.textContent.trim() === ${JSON.stringify(bot)})`;
    await waitForDom(`!!(${find})`, `sidebar Bot ${bot}`);
    const key = await js<string>(`${find}?.dataset.sidebarKey`);
    await clickControl(`nav button[data-sidebar-key=${JSON.stringify(key)}]`, `sidebar Bot ${bot}`);
  };
  const layer = () => js<string>("window.__cs.layerText()");
  const dismiss = async (name: string) => {
    await page.shot(name);
    await page.key("Escape");
    await page.settle(200);
  };
  const key = async (key: string, modifiers = 0, text?: string) => {
    const codes: Record<string, number> = { Enter: 13, ArrowUp: 38, ArrowDown: 40 };
    for (const type of ["keyDown", "keyUp"])
      await cdp.send("Input.dispatchKeyEvent", {
        type,
        key,
        code: key,
        windowsVirtualKeyCode: codes[key] ?? 0,
        modifiers,
        ...(type === "keyDown" && text ? { text, unmodifiedText: text } : {}),
      });
    await page.settle(200);
  };
  const clearDraft = () => js<string>(`window.__cs.set(window.__cs.composer(), "")`);

  await step("open-bot", async () => {
    await page.waitFor("workspace.inboxShort", 60_000);
    await openBot();
    await page.settle(800);
    return js<string>("window.__cs.header()?.innerText.replace(/\\n/g, ' ')");
  });

  // A blank topic is never saved until something is sent, so this leaves nothing behind.
  await step("new-topic-empty-state", async () => {
    await clickControl(
      byLabel("[data-chat-header] button[aria-keyshortcuts]", "workspace.newTopic"),
      "enabled New Topic control",
    );
    await waitForDom(
      `(() => {
        const empty = document.querySelector("main [data-chat-empty]");
        return !!empty && window.__cs.visible(empty) && !!empty.querySelector("h1")
          && !document.querySelector("main [data-message-id]");
      })()`,
      "a new topic with an empty welcome and no messages",
    );
    await page.waitFor("chat.empty");
    await waitForDom(
      `!!document.querySelector("main button[data-folder-picker=draft]:enabled")`,
      "draft workplace picker",
    );
    if (await page.has("chat.noMoreHistory")) throw new Error("history-end notice in a new topic");
  });

  await step("composer-shift-enter", async () => {
    await clearDraft();
    await js(`window.__cs.composer().focus()`);
    await cdp.send("Input.insertText", { text: "第一行" });
    await key("Enter", 8, "\r");
    await cdp.send("Input.insertText", { text: "第二行" });
    const value = await js<string>("window.__cs.composer().value");
    await clearDraft();
    if (value !== "第一行\n第二行") throw new Error(`draft was ${JSON.stringify(value)}`);
  });

  await step("send-options-menu", async () => {
    const mode = byLabel("button", "agentWork.messageMode");
    const picker = byLabel("[role=menu]", "agentWork.messageMode");
    await clickControl(mode, "composer mode picker");
    await waitForDom(
      `document.querySelectorAll(${JSON.stringify(`${picker} [role=menuitemradio]`)}).length === 2`,
      "Execute and Plan-only modes",
    );
    for (const name of labels(["execution.execute", "execution.plan"]))
      await need(
        `window.__cs.button(${JSON.stringify(name)}, document.querySelector(${JSON.stringify(picker)})) !== null`,
        name,
      );
    await need(
      `window.__cs.click(${JSON.stringify(page.texts("execution.plan")[0])}, document.querySelector(${JSON.stringify(picker)}))`,
      "Plan only",
    );
    await page.waitFor("agentWork.executeInstead");
    await page.click("agentWork.executeInstead");
    if (await page.has("agentWork.executeInstead"))
      throw new Error("plan mode did not switch back");

    await clickControl(
      byLabel("[data-composer-actions] button", "chat.sendOptions"),
      "Send options",
    );
    const options = labels(["chat.addition.steer", "chat.addition.followUp"]);
    await waitForDom(
      `${JSON.stringify(options)}.every((label) => window.__cs.button(label)?.disabled)`,
      "both busy-time options disabled while idle",
    );
    const text = await layer();
    if (text.includes(page.texts("execution.plan")[0]))
      throw new Error("message mode was repeated in Send options");
    await dismiss("send-options-menu-open");
    return text.replace(/\n/g, " / ");
  });

  await step("add-menu", async () => {
    await clickControl(byLabel("main button", "attachments.menu"), "Add affordance");
    const menu = byLabel("[role=menu]", "attachments.menu");
    const add = page.texts("attachments.add")[0];
    await need(
      `window.__cs.button(${JSON.stringify(add)}, document.querySelector(${JSON.stringify(menu)}))?.matches(":enabled")`,
      "enabled Add attachment action",
    );
    const text = await layer();
    await dismiss("attachment-menu-open");
    await need(
      `!!document.querySelector("main input[type=file][multiple]")`,
      "multiple-file input",
    );
    return text.replace(/\n/g, " / ");
  });

  await step("folder-menu", async () => {
    const compact = byLabel("main button", "chat.composerSettings");
    if (
      await js<boolean>(
        `!!document.querySelector(${JSON.stringify(compact)})?.getClientRects().length`,
      )
    )
      await clickControl(compact, "compact composer settings");
    await clickControl("main button[data-folder-picker=draft]", "composer draft folder picker");
    const text = await layer();
    for (const item of labels([
      "folders.pickOther",
      "folders.create",
      "folders.addWritable",
      "folders.addReadonly",
    ]))
      if (!text.includes(item)) throw new Error(`folder menu missing: ${item}`);
    await dismiss("folder-menu-open");
    if (
      await js<boolean>(
        `!!document.querySelector(${JSON.stringify(`${compact}[aria-expanded=true]`)})?.getClientRects().length`,
      )
    )
      await clickControl(compact, "close composer settings");
  });

  // A blank topic has no 更多 menu yet; that is checked after switching to a real topic below.
  const tasksTrigger = byLabel("[data-chat-header] button", "agentWork.tasks");
  await step("tasks-panel", async () => {
    await clickControl(tasksTrigger, "Tasks header control");
    await waitForDom(
      `(() => {
        const pane = document.querySelector("[data-side-pane=tasks]");
        if (!pane || !window.__cs.visible(pane)) return false;
        for (let el = pane; el; el = el.parentElement)
          if (Number(getComputedStyle(el).opacity) < 0.99) return false;
        return pane.innerText.includes(${JSON.stringify(page.texts("execution.emptyHelp")[0])});
      })()`,
      "fully visible task pane with empty-state guidance",
    );
    const actionsFit = await js<boolean>(`(() => {
      const actions = document.querySelector("main [data-composer-actions]");
      if (!actions || !window.__cs.visible(actions)) return false;
      const row = actions.parentElement;
      const send = actions.querySelector("button[type=submit]");
      const attachment = row.querySelector('button[aria-haspopup="menu"]');
      return !!send && !!attachment && row.scrollWidth <= row.clientWidth + 1
        && Math.abs(send.getBoundingClientRect().top - attachment.getBoundingClientRect().top) <= 3;
    })()`);
    const backVisible = await js<boolean>(
      `!!document.querySelector(${JSON.stringify(byLabel("button", "sidePane.backToChat"))})?.getClientRects().length`,
    );
    if (!actionsFit && !backVisible) throw new Error("Tasks obscured Send without a Back control");
  });
  if (await js<boolean>(`!!document.querySelector("[data-side-pane=tasks]")`)) {
    const close = byLabel("button", "sidePane.close");
    await clickControl(`[data-side-pane=tasks] ${close}`, "Close task pane");
    await waitForDom(`!document.querySelector("[data-side-pane=tasks]")`, "closed task pane");
  }

  // Leaves the blank topic for the newest earlier one that has messages.
  await step("topic-popover", async () => {
    await clickControl("[data-chat-header] button[data-header-topic]", "topic picker");
    await waitForDom(`window.__cs.layerText().includes("条消息")`, "topic message counts");
    const text = await layer();
    for (const item of ["话题", "已归档", "条消息"])
      if (!text.includes(item)) throw new Error(`topic popover missing: ${item}`);
    await need(
      // The seeded history topic: a routine also owns an (empty) topic that lists "0 条消息".
      `(() => { const rows = window.__cs.layers().flatMap((l) => [...l.querySelectorAll("button")]).filter((b) => /[1-9]\\d*\\s*条消息/.test(b.innerText)); rows[0]?.click(); return !!rows[0]; })()`,
      "a topic with messages",
    );
    await page.settle(1000);
    return js<string>("window.__cs.header()?.innerText.replace(/\\n/g, ' ')");
  });

  await step("more-menu", async () => {
    await need(
      `(() => { const b = window.__cs.headerButton("更多"); b?.click(); return !!b; })()`,
      "更多",
    );
    await page.settle(300);
    const text = await layer();
    await dismiss("more-menu-open");
    for (const item of labels(["yolo.menuItem", "topic.archive"]))
      if (!text.includes(item)) throw new Error(`更多 menu missing: ${item}`);
  });

  await step("message-context-menu", async () => {
    const items = await js<string>(`(async () => {
      const el = [...document.querySelectorAll("main [data-message-id]")].at(-1);
      const target = el?.querySelector('[tabindex="0"]') ?? el;
      if (!target) return "";
      const r = target.getBoundingClientRect();
      target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 10, button: 2 }));
      await new Promise((resolve) => setTimeout(resolve, 400));
      const menu = document.querySelector('[role=menu][aria-label="消息操作"]');
      return menu ? [...menu.querySelectorAll("[role=menuitem]")].map((b) => b.innerText.trim()).join(" | ") : "";
    })()`);
    await dismiss("message-context-menu-open");
    for (const item of ["引用", "复制", "翻译", "多选", "转发"])
      if (!items.includes(item)) throw new Error(`message menu: ${items || "not opened"}`);
    return items;
  });

  await step("composer-history", async () => {
    await clearDraft();
    await js(`window.__cs.composer().focus()`);
    await key("ArrowUp");
    const recalled = await js<string>("window.__cs.composer().value");
    await clearDraft();
    if (!recalled) throw new Error("↑ recalled nothing in a topic with messages");
  });

  if (term)
    await step("sidebar-search", async () => {
      await clickControl("nav button[data-global-search-trigger]", "global Search control");
      await waitForDom(
        `!!document.querySelector("dialog[data-global-search][open] input[type=search]")`,
        "global search field",
      );
      await cdp.send("Input.insertText", { text: term });
      const hits = `[...document.querySelectorAll("dialog[data-global-search] [data-search-options] button")].filter((b) => window.__cs.visible(b) && b.innerText.includes(${JSON.stringify(term)})).length`;
      await waitForDom(`${hits} > 0`, "matching indexed search result");
      const count = await js<number>(hits);
      await dismiss("sidebar-search-open");
      await need(
        `!document.querySelector("dialog[data-global-search][open]") && document.activeElement.matches("[data-global-search-trigger]")`,
        "Escape closes global Search and restores focus",
      );
      return `hits=${count}`;
    });

  await step("inbox-filters", async () => {
    await page.click("workspace.inboxShort", { exact: false });
    const view = byLabel("main [role=tablist]", "workspace.inboxView");
    const kinds = byLabel("main [role=tablist]", "workspace.inboxKinds");
    const select = async (scope: string, key: string, optional = false) => {
      const label = page.texts(key)[0];
      const find = `[...document.querySelector(${JSON.stringify(scope)}).querySelectorAll("[role=tab]")].find((b) => b.innerText.startsWith(${JSON.stringify(label)}))`;
      const clicked = await js<boolean>(
        `(() => { const tab = ${find}; tab?.click(); return !!tab; })()`,
      );
      if (!clicked && optional) return;
      if (!clicked) throw new Error(`missing: ${label}`);
      await waitForDom(`${find}?.getAttribute("aria-selected") === "true"`, `${label} selected`);
    };
    await waitForDom(`!!document.querySelector(${JSON.stringify(view)})`, "inbox view tabs");
    await select(view, "workspace.inboxPending");
    await waitForDom(`!!document.querySelector(${JSON.stringify(kinds)})`, "pending category tabs");
    await select(kinds, "workspace.inboxAll");
    // Status-specific chips appear only if pending records of that kind exist.
    for (const key of [
      "workspace.inboxConfirmation",
      "workspace.inboxActionRequired",
      "workspace.inboxRoutines",
    ])
      await select(kinds, key, true);
    await select(view, "nowView.tab");
    await select(view, "personalTodos.tab");
    await need(`!!document.querySelector("main [data-personal-todo]")`, "personal to-do view");
  });

  await step("routines-page", async () => {
    await need(
      `(() => { const b = [...document.querySelectorAll("nav button")].find((b) => b.innerText.trim() === "例行任务"); b?.click(); return !!b; })()`,
      "例行任务",
    );
    await page.settle(1000);
    for (const text of ["例行任务", "新建任务", "今天的时间轴"])
      if (!(await page.has(text))) throw new Error(`routines page missing: ${text}`);
  });

  await step("activity-page", async () => {
    await page.click("workspace.auditShort");
    await page.waitFor("audit.title");
    const filters = byLabel("main [role=tablist]", "audit.kind");
    for (const name of labels(["activity.kind.approval", "activity.kind.run"])) {
      const find = `[...document.querySelector(${JSON.stringify(filters)}).querySelectorAll("[role=tab]")].find((b) => b.innerText.startsWith(${JSON.stringify(name)}))`;
      await need(`(() => { const tab = ${find}; tab?.click(); return !!tab; })()`, name);
      await waitForDom(`${find}?.getAttribute("aria-selected") === "true"`, `${name} selected`);
    }
    const more = page.texts("activity.moreTypes")[0];
    await need(
      `(() => {
        const label = [...document.querySelector(${JSON.stringify(filters)}).querySelectorAll("label")]
          .find((el) => el.textContent.trim() === ${JSON.stringify(more)});
        const trigger = label?.control;
        trigger?.click();
        return !!trigger && !trigger.disabled;
      })()`,
      "additional type filters",
    );
    await waitForDom(
      `window.__cs.layerText().includes(${JSON.stringify(page.texts("activity.kind.file")[0])})`,
      "additional filter list",
    );
    const types = await layer();
    await dismiss("activity-types-open");
    for (const t of labels(["activity.kind.file", "activity.kind.computer"]))
      if (!types.includes(t)) throw new Error(`type filter missing: ${t}`);
    return types.replace(/\n/g, " / ");
  });

  // The native minimum is 960 px; narrower widths are emulated to catch header overlaps early.
  await step("narrow-header", async () => {
    await openBot();
    await page.settle(600);
    const report: string[] = [];
    try {
      for (const width of [960, 900, 700]) {
        await page.viewportWidth(width);
        const result = await js<{ overlaps: number; scroll: number; inner: number }>(`(() => {
          const r = [...document.querySelectorAll("[data-chat-header] button")].filter(window.__cs.visible).map((b) => b.getBoundingClientRect());
          let overlaps = 0;
          for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) {
            const a = r[i], c = r[j];
            if (a.left < c.right - 1 && c.left < a.right - 1 && a.top < c.bottom - 1 && c.top < a.bottom - 1) overlaps++;
          }
          return { overlaps, scroll: document.documentElement.scrollWidth, inner: innerWidth };
        })()`);
        report.push(`${width}: overlaps=${result.overlaps} scroll=${result.scroll}`);
        if (result.overlaps || result.scroll > result.inner)
          throw new Error(`header at ${width}px: ${report.join("; ")}`);
      }
    } finally {
      await page.viewportWidth();
    }
    return report.join("; ");
  });
}
