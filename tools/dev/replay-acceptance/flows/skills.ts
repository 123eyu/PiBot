import type { Page } from "../../cdp/page.ts";
import type { FlowStep as Step } from "./routine-fixes.ts";

// Accept both the replay fixture and the equivalent group template.
const GROUP = ["巡检小组", "研究小组", "Research Group"];
const RESEARCHER = ["巡检研究员", "小研", "Remy"];

/**
 * Check the research group's and its researcher's Skills tab (one skills list with
 * the built-in methods, saved plans, connections it can use). Read-only: nothing is toggled or imported.
 */
export async function skills(page: Page): Promise<Step[]> {
  const steps: Step[] = [];
  const step = async (name: string, run: () => Promise<unknown>) => {
    try {
      const result = await run();
      const detail = typeof result === "string" ? result : undefined;
      steps.push({ name, ok: true, ...(detail ? { detail } : {}), shot: await page.shot(name) });
    } catch (error) {
      steps.push({
        name,
        ok: false,
        detail: (error as Error).message,
        shot: await page.shot(`${name}-failed`),
      });
    }
  };
  const clickAny = async (names: readonly string[]) => {
    for (const name of names) {
      // A sidebar row reads "name · time · preview": match the name, not the whole row.
      if (
        await page.click(name, { exact: false }).then(
          () => true,
          () => false,
        )
      )
        return;
    }
    throw new Error(`not found: ${names.join(" / ")}`);
  };
  const sections = async (keys: readonly string[]) => {
    const missing: string[] = [];
    for (const key of keys) if (!(await page.has(key))) missing.push(key);
    if (missing.length) throw new Error(`missing sections: ${missing.join(", ")}`);
    return `found ${keys.join(", ")}`;
  };

  await step("reset", async () => {
    await page.waitFor("workspace.inboxShort", 60_000);
    for (let i = 0; i < 3; i++) await page.key("Escape");
  });
  await step("group-skills-tab", async () => {
    await clickAny(GROUP);
    await page.settle(800);
    await page.click("group.panel");
    await page.click("group.capabilities");
    await page.settle(1500);
    // Member skills and saved plans appear without the template role’s methods.
    return sections([
      "group.memberSkills",
      "skills.section.mine",
      "skills.add",
      "skills.section.plans",
      "connectors.target.title",
    ]);
  });
  await step("researcher-skills-tab", async () => {
    await page.key("Escape");
    await clickAny(RESEARCHER);
    await page.settle(800);
    await page.click("workspace.profile", { exact: false });
    await page.click("workspace.panel.skills");
    await page.settle(1500);
    return sections([
      "skills.section.mine",
      "skills.add",
      "skills.section.plans",
      "connectors.target.title",
    ]);
  });
  // Opening the menu changes nothing; the shot shows it open, then Escape closes it.
  await step("researcher-add-menu", async () => {
    const opened = await page.eval<boolean>(`(() => {
      const labels = ${JSON.stringify(page.texts("skills.section.mine"))};
      const names = ${JSON.stringify(page.texts("skills.add"))};
      const section = [...document.querySelectorAll("section[aria-label]")]
        .find(el => el.getClientRects().length && labels.includes(el.getAttribute("aria-label")));
      const button = [...(section?.querySelectorAll('button[aria-haspopup="menu"]') ?? [])]
        .find(el => names.includes(el.getAttribute("aria-label")) || names.includes(el.textContent.trim()));
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`);
    if (!opened) throw new Error("researcher skill add menu missing");
    await page.settle(300);
    // Imports now belong to Connections; this panel chooses an existing skill.
    return sections(["skills.teach", "skills.pick"]);
  });
  await page.key("Escape");
  return steps;
}
