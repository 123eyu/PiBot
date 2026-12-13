import type { Page } from "../../cdp/page.ts";
import type { FlowScriptEnv, FlowStepFn } from "./routine-fixes.ts";

interface PopupProbe {
  name: string;
  trigger: string;
  panel?: string;
  context?: boolean;
  center?: boolean;
  optional?: boolean;
}

/** Mouse and keyboard coverage for the direct chat and sidebar without choosing any menu item. */
export default async function chatPopupAudit(page: Page, step: FlowStepFn, env: FlowScriptEnv) {
  const bot = env.args[0] ?? "Pi";
  const label = (selector: string, key: string) =>
    page
      .texts(key)
      .map((text) => `${selector}[aria-label=${JSON.stringify(text)}]`)
      .join(",");
  const findBotKey = () =>
    page.eval<string | undefined>(`(() => {
    const row = [...document.querySelectorAll('nav button[data-sidebar-key^="dm:"]')].find((button) =>
      button.querySelector("strong")?.textContent.trim() === ${JSON.stringify(bot)});
    return row?.dataset.sidebarKey;
  })()`);
  const botReadyBy = Date.now() + 8000;
  let botKey = await findBotKey();
  while (!botKey && Date.now() < botReadyBy) {
    await page.settle(100);
    botKey = await findBotKey();
  }
  if (!botKey) throw new Error(`Bot fixture missing: ${bot}`);
  const botRow = `nav button[data-sidebar-key=${JSON.stringify(botKey)}]`;
  await page.pointer(botRow);
  const message = "main article[data-message-id][tabindex='0']:last-of-type";
  const modelLabels = JSON.stringify(page.texts("chat.topicModel.select"));
  const compactTools = label("main button", "chat.composerSettings");
  const find = (selector: string) => `[...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((el) => el.getClientRects().length && !el.matches(":disabled") && !el.closest("[inert]"))`;

  const activate = async (probe: PopupProbe, mode: "mouse" | "keyboard") => {
    const trigger = find(probe.trigger);
    const triggerReadyBy = Date.now() + 8000;
    const ready = `(() => {
      const target = ${trigger};
      if (!target) return false;
      if (${mode === "keyboard"}) return true;
      target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      const r = target.getBoundingClientRect();
      return target.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })()`;
    while (!(await page.eval<boolean>(ready))) {
      if (Date.now() >= triggerReadyBy)
        throw new Error(`Trigger did not become ready: ${probe.name}`);
      await page.settle(100);
    }
    if (mode === "mouse") await page.pointer(probe.trigger, probe.context ? "right" : "left");
    else {
      const focused = await page.eval<boolean>(`(() => {
        const target = ${trigger};
        target?.scrollIntoView({ block: "nearest" });
        target?.focus();
        return target === document.activeElement;
      })()`);
      if (!focused) throw new Error(`Trigger did not take keyboard focus: ${probe.name}`);
      await page.key(probe.context ? "F10" : "Enter", probe.context);
    }
    const deadline = Date.now() + 5000;
    let problem = "Popup did not open";
    while (Date.now() < deadline) {
      problem = await page.eval<string>(`(() => {
        const target = ${trigger};
        const panel = ${probe.panel ? find(probe.panel) : 'document.getElementById(target?.getAttribute("aria-controls") ?? "")'};
        if (!target || !panel || !panel.getClientRects().length) return "Popup did not open";
        const a = target.getBoundingClientRect(), p = panel.getBoundingClientRect();
        const rect = [p.x, p.y, p.width, p.height].map(Math.round).join(",");
        if (p.width < 24 || p.height < 16 || p.left < -1 || p.top < -1 ||
            p.right > innerWidth + 1 || p.bottom > innerHeight + 1)
          return "Popup outside the usable window: " + rect;
        if (p.left <= 4 && p.top <= 4) return "Popup pinned to window origin: " + rect;
        if (!panel.contains(document.elementFromPoint(p.left + p.width / 2, p.top + p.height / 2)))
          return "Popup obstructed in its center: " + rect;
        if (${!!probe.center}) {
          if (Math.abs(p.left + p.width / 2 - innerWidth / 2) > 8)
            return "Modal not centered: " + rect;
        } else {
          if (p.left > a.right + 24 || p.right < a.left - 24 ||
              p.top > a.bottom + 24 || p.bottom < a.top - 24)
            return "Popup detached from trigger: " + rect;
        }
        return "";
      })()`);
      if (!problem) return;
      await page.settle(150);
    }
    throw new Error(problem);
  };

  try {
    for (const width of [1280, 960]) {
      await page.viewportWidth(width);
      const deadline = Date.now() + 8000;
      while (!(await page.eval(`!!(${find(message)})`))) {
        if (Date.now() >= deadline) throw new Error("Seeded chat message did not load");
        await page.settle(100);
      }
      const modelTriggerId = await page.eval<string | undefined>(`(() => {
        const label = [...document.querySelectorAll("main label")].find((element) =>
          ${modelLabels}.includes(element.textContent.trim()));
        return label?.control?.id;
      })()`);
      if (!modelTriggerId) throw new Error("The seeded chat model picker is missing");
      const compact = await page.eval<boolean>(`Boolean(${find(compactTools)})`);
      const primary: PopupProbe[] = [
        {
          name: "sidebar-search",
          trigger: "button[data-global-search-trigger]",
          panel: "dialog[data-global-search][open]",
          center: true,
        },
        {
          name: "sidebar-new",
          trigger: "button[data-new-menu-trigger]",
          panel: "#sidebar-new-menu",
        },
        {
          name: "sidebar-context",
          trigger: botRow,
          panel: label("[role=menu]", "workspace.menu"),
          context: true,
        },
        {
          name: "topic-picker",
          trigger: "button[data-header-topic]",
          panel: label("[role=dialog]", "workspace.topics"),
        },
        {
          name: "chat-more",
          trigger: label("[data-chat-header] button", "yolo.menu"),
          panel: label("[role=menu]", "yolo.menu"),
        },
        {
          name: "message-context",
          trigger: message,
          panel: label("[role=menu]", "messages.actions"),
          context: true,
        },
        { name: "attachment", trigger: label("main button", "attachments.menu") },
        {
          name: "message-mode",
          trigger: `main form button[aria-haspopup="menu"][aria-label=${JSON.stringify(bot)}]`,
        },
        {
          name: "send-options",
          trigger: label("[data-composer-actions] button", "chat.sendOptions"),
        },
      ];
      const secondary: PopupProbe[] = [
        { name: "work-folder", trigger: "main button[data-folder-picker=subtitle]" },
        { name: "model", trigger: `button[id=${JSON.stringify(modelTriggerId)}]` },
        {
          name: "thinking",
          trigger: label("main button", "chat.topicModel.thinking"),
          optional: true,
        },
      ];
      for (const mode of ["mouse", "keyboard"] as const) {
        const prefix = `${width}-${mode}`;
        const probeEach = async (probes: readonly PopupProbe[]) => {
          for (const probe of probes) {
            await step(`${prefix}-${probe.name}`, async () => {
              if (probe.optional && !(await page.eval(`Boolean(${find(probe.trigger)})`)))
                return "The fixture model has no enabled thinking choices";
              await activate(probe, mode);
            });
            await page.key("Escape");
          }
        };
        await probeEach(primary);
        if (compact)
          await step(`${prefix}-composer-overflow`, () =>
            activate({ name: "composer-overflow", trigger: compactTools }, mode),
          );
        await probeEach(secondary);
        const openOverflow = label("main button[aria-expanded=true]", "chat.composerSettings");
        if (compact && (await page.eval(`Boolean(${find(openOverflow)})`)))
          await page.pointer(openOverflow);
      }
    }
  } finally {
    await page.viewportWidth();
  }
}
