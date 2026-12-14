import type { Page } from "../../cdp/page.ts";
import type { FlowStep } from "./routine-fixes.ts";

const calendar = ["本机日历", "Local calendar"] as const;
const contacts = ["本机通讯录", "Local contacts"] as const;
const connection = ["回放测试连接", "Replay fixture connection"] as const;

export async function plugins(page: Page): Promise<FlowStep[]> {
  const steps: FlowStep[] = [];
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
      steps.push({ name, ok: true, shot: await page.shot(name) });
    } catch (error) {
      steps.push({
        name,
        ok: false,
        detail: String(error),
        shot: await page.shot(`${name}-failed`),
      });
    }
  };
  const labels = (key: string) => JSON.stringify(page.texts(key));
  const mark = async (names: readonly string[], selector: string) => {
    const candidate = await page.eval<boolean>(`(() => {
      document.querySelector('[data-replay-connection-target]')?.removeAttribute('data-replay-connection-target');
      const target = [...document.querySelectorAll(${JSON.stringify(selector)})].find(el =>
        el.getClientRects().length && ${JSON.stringify(names)}.some(name =>
          (el.getAttribute("aria-label") || el.innerText || "").trim().startsWith(name)
          || el.querySelector("b")?.textContent.trim() === name));
      if (!target) return false;
      target.setAttribute('data-replay-connection-target','');
      return true;
    })()`);
    if (!candidate) throw new Error(`Missing control: ${names.join(" / ")}`);
    await page.pointer("[data-replay-connection-target]");
  };
  const tab = (key: string, scope = "") => mark(page.texts(key), `${scope}[role="tab"]`);
  const connector = (names: readonly string[]) => mark(names, "button, [role=button]");
  const show = async (key: string) => {
    await page.waitFor(key);
    if (
      !(await page.eval(`[...document.querySelectorAll('dialog[open] h2, dialog[open] h3')]
      .some(el => el.getClientRects().length && ${labels(key)}.includes(el.textContent.trim()))`))
    ) {
      throw new Error(`Missing section: ${key}`);
    }
  };
  await step("connections-page", async () => {
    for (let index = 0; index < 3; index++) await page.key("Escape");
    await page.pointer("[data-connectors-trigger]");
    await page.waitFor("connections.subtitle");
  });
  await step("tabs-and-apps", async () => {
    const tabs = await page.eval<string[]>(`[...document.querySelectorAll('[role="tab"]')]
      .filter(el => el.getClientRects().length).map(el => el.textContent.trim())`);
    for (const key of ["apps", "mcp", "skills", "knowledge"]) {
      if (
        !page
          .texts(`connections.tab.${key}`)
          .some((name) => tabs.some((tab) => tab.startsWith(name)))
      ) {
        throw new Error(`Missing ${key} tab`);
      }
    }
    if (
      page.texts("connections.tab.plugins").some((name) => tabs.some((tab) => tab.startsWith(name)))
    ) {
      throw new Error("The retired Plugins tab is visible");
    }
    await tab("connections.tab.apps");
    await page.waitFor(calendar[0]);
    await page.waitFor(contacts[0]);
  });
  await step("built-in-app-setup", async () => {
    await connector(calendar);
    await page.waitFor("connections.drawer.afterConnect");
    await page.waitFor("connections.drawer.readFree");
    await page.waitFor("connections.drawer.writeAsk");
    await page.key("Escape");
    await page.settle(400);
  });
  await step("details", async () => {
    await tab("connections.tab.mcp");
    const deadline = Date.now() + 8_000;
    while (!(await page.has(connection[0])) && !(await page.has(connection[1]))) {
      if (Date.now() >= deadline) throw new Error("Seeded MCP connection is missing");
      await page.settle(150);
    }
    await connector(connection);
    await page.waitFor("connections.drawer.tab.overview");
  });
  await step("recent-use", async () => {
    await show("connections.drawer.recent");
    await page.waitFor("connectors.recentUseNote");
    await page.waitFor("connectors.noRecentUse");
  });
  await step("data-destinations", async () => {
    await show("connections.drawer.destinations");
    await page.waitFor("connectors.noDestinations");
  });
  await step("permission-controls", async () => {
    await tab("connections.drawer.tab.access", "dialog[open] ");
    await page.waitFor("connections.drawer.tab.access");
    if (
      !(await page.eval(`[...document.querySelectorAll('dialog[open] [role="tab"][aria-selected="true"]')]
      .some(el => ${labels("connections.drawer.tab.access")}.some(name => el.textContent.trim().startsWith(name)))`))
    ) {
      throw new Error("Access tab did not open");
    }
    await tab("connections.drawer.tab.tools", "dialog[open] ");
    await page.waitFor("connections.drawer.whenToAsk");
    const modes = await page.eval<
      string[]
    >(`[...document.querySelectorAll('dialog[open] input[name^="confirmation-"]')]
      .map(el => el.value).sort()`);
    if (modes.join(",") !== "always_ask,read_only,read_write") {
      throw new Error(`Confirmation modes: ${modes.join(", ")}`);
    }
  });
  await step("tool-modes", async () => {
    await page.waitFor("Synthetic read-only tool");
    const found = await page.eval<boolean>(`(() => {
      const prefix = ${labels("connections.drawer.toolActions")}.map(text => text.split("{name}")[0].trim());
      const menu = [...document.querySelectorAll('dialog[open] button[aria-haspopup="dialog"]')]
        .find(el => !el.disabled && el.getClientRects().length && prefix.some(part => part && el.getAttribute("aria-label")?.startsWith(part)));
      if (!menu) return false;
      menu.setAttribute('data-replay-connection-tool','');
      return true;
    })()`);
    if (!found) throw new Error("Tool settings menu missing");
    await page.pointer("[data-replay-connection-tool]");
    await page.waitFor("connections.drawer.markAsRead");
    await page.waitFor("connections.drawer.markAsWrite");
    const accessible = await page.eval<boolean>(`(() => {
      const trigger = document.querySelector('[data-replay-connection-tool]');
      const popup = document.getElementById(trigger?.getAttribute('aria-controls'));
      if (!popup?.matches(':popover-open') || !popup.closest('dialog[open]')) return false;
      const rect = popup.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth
        && popup.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    })()`);
    if (!accessible)
      throw new Error("Tool actions are hidden or clipped behind the connection drawer");
    if (
      !(await page.eval(`[...document.querySelectorAll('dialog[open] [role="switch"]')]
      .some(el => el.getClientRects().length && el.getAttribute("aria-checked") === "true")`))
    ) {
      throw new Error("The seeded tool has no enabled/disabled control");
    }
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    if (await page.eval(`Boolean(document.querySelector('dialog[open]'))`))
      await page.key("Escape");
  }
  await step("import-entry", async () => {
    await mark(page.texts("connections.add"), 'button[aria-haspopup="menu"]');
    await mark(page.texts("connections.add.plugin"), '[role="menuitem"]');
    await page.waitFor("connectors.json");
  });
  await step("import-preview", async () => {
    await page.fill(
      "connectors.json",
      JSON.stringify({ mcpServers: { "preview-example": { url: "https://example.com/mcp" } } }),
    );
    await page.click("connectors.preview");
    await page.waitFor("preview-example");
    await page.waitFor("connections.drawer.status.unconnected");
    await page.waitFor("connections.drawer.importOnly");
    const text = await page.eval<string>("document.querySelector('dialog[open]')?.innerText ?? ''");
    if (
      /custom\.[a-f0-9]+|第一次用时问我|ask on first use|将添加 0 个技能|Add 0 skills/i.test(text)
    ) {
      throw new Error(
        "Preview shows generated metadata, retired defaults, or an empty skills section",
      );
    }
  });
  await page.key("Escape");
  return steps;
}
