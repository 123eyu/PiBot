import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { loadScenario } from "../../fake-llm/scenario.ts";
import type { CatalogValidationIssue, DryRunItemPlan, ReplayItem } from "./types.ts";

export const DEFAULT_ITEM_TIMEOUT_MS = 180_000;

/**
 * Seeded catalog of replayable UI acceptance flows.
 * Public flows live under `tools/dev/replay-acceptance/flows/`; maintainer overlay flows live under
 * `tools/ui-driver/flows/` and are validated dynamically so public checkouts remain self-contained.
 */
export const REPLAY_CATALOG: readonly ReplayItem[] = [
  {
    id: "smoke",
    title: "Core workspace smoke",
    description: "Routines page/editor, app & folder pickers, inbox, app menu, and settings.",
    tags: ["smoke", "routines", "inbox", "settings"],
    flow: {
      kind: "named",
      modulePath: "tools/dev/replay-acceptance/flows/smoke.ts",
      exportName: "smoke",
    },
    scenario: "text",
    fixture: "seed-default",
  },
  {
    id: "routine-fixes",
    title: "Routine & inbox fixes",
    description:
      "Sidebar Inbox badge excludes personal to-dos, Now view leaves loading, personal to-dos log under To-dos, existing routines show Save, and daily run history omits duplicate YYYY-MM-DD.",
    tags: ["routines", "inbox", "todos", "audit", "regression"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/routine-fixes.ts",
      args: ["巡检调度（不运行）"],
    },
    scenario: "routines",
    fixture: "seed-default",
  },
  {
    id: "routine-check-noise",
    title: "Check-first web noise suppression & card",
    description:
      "Local HTTP fixture verifies baseline double-fetch auto-ignore, 3-in-a-row noise suggestion card (Ignore / Keep), post-ignore quiet check, and Stop ignoring restore.",
    tags: ["routines", "noise", "check-first", "regression"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/routine-check-noise.ts",
    },
    scenario: "routine-check-noise",
    fixture: "seed-default",
    timeoutMs: 240_000,
  },
  {
    id: "pages-redesign",
    title: "To-dos, Routines, and Records pages",
    description:
      "Verifies quick-add date parsing, inline to-do edit, undo delete toast, calendar undated side panel, detail-first auto-save routine view, and records search/pills/drawer.",
    tags: ["inbox", "todos", "routines", "audit", "pages"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/pages-redesign.ts",
      args: ["巡检调度（不运行）"],
    },
    scenario: "routines",
    fixture: "seed-default",
    timeoutMs: 240_000,
  },
  {
    id: "topics",
    title: "Bot panel topics tab",
    description: "Opens a seeded Bot, opens the Bot panel, and verifies the Topics tab renders.",
    tags: ["topics", "bots", "chat"],
    flow: {
      kind: "named",
      modulePath: "tools/ui-driver/flows/topics.ts",
      exportName: "topics",
      args: ["巡检研究员"],
    },
    scenario: "text",
    fixture: "seed-default",
  },
  {
    id: "plugins",
    title: "Connections & plugins page",
    description: "Verifies Apps, MCP, and Skills tabs and built-in connector detail sheets.",
    tags: ["plugins", "connections", "mcp"],
    flow: {
      kind: "named",
      modulePath: "tools/dev/replay-acceptance/flows/plugins.ts",
      exportName: "plugins",
    },
    scenario: "text",
    fixture: "seed-connections",
  },
  {
    id: "skills",
    title: "Group & Bot skills tabs",
    description: "Checks group and Bot skills lists, saved plans, and add-skill menu.",
    tags: ["skills", "groups", "bots"],
    flow: {
      kind: "named",
      modulePath: "tools/dev/replay-acceptance/flows/skills.ts",
      exportName: "skills",
    },
    scenario: "text",
    fixture: "seed-default",
  },
  {
    id: "header",
    title: "Chat & group header controls",
    description: "Exercises chat/group header chrome, narrow widths, and app menu preferences.",
    tags: ["header", "chat", "groups", "layout"],
    flow: {
      kind: "named",
      modulePath: "tools/ui-driver/flows/header.ts",
      exportName: "header",
      args: ["巡检研究员", "巡检小组"],
    },
    scenario: "text",
    fixture: "seed-default",
  },
  {
    id: "models-catalog",
    title: "Models catalog settings",
    description: "Checks provider catalog grouping, search, and provider detail panels.",
    tags: ["models", "settings", "catalog"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/models-catalog.ts",
      args: ["after"],
    },
    scenario: "text",
    fixture: "seed-default",
  },
  {
    id: "memory-settings",
    title: "About you memory dialog",
    description: "Verifies user-scoped memory dialog entry, menu placement, and empty state.",
    tags: ["memory", "settings"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/memory-settings.ts",
      args: ["user", "empty"],
    },
    scenario: "memory",
    fixture: "seed-default",
  },
  {
    id: "memory-ownership",
    title: "Memory ownership scope separation",
    description: "Verifies Bot panel memory scope stays separated from user-scoped memory.",
    tags: ["memory", "ownership", "bots"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/memory-settings.ts",
      args: ["user", "ownership", "巡检研究员", "1"],
    },
    scenario: "memory",
    fixture: "seed-default",
    interactive: true,
  },
  {
    id: "welcome-model-catalog",
    title: "Welcome flow model catalog",
    description: "Checks recommended/local/provider route controls during first-run onboarding.",
    tags: ["welcome", "models", "onboarding"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/welcome-model-catalog.ts",
      args: ["after"],
    },
    scenario: "text",
    fixture: "none",
    waitForApp: false,
  },
  {
    id: "welcome-system-permissions",
    title: "Welcome flow system permissions",
    description:
      "Checks onboarding system-permissions progress and navigation without OS mutation.",
    tags: ["welcome", "permissions", "onboarding"],
    flow: {
      kind: "script",
      modulePath: "tools/ui-driver/flows/welcome-system-permissions.ts",
      args: ["zh", "light", "after"],
    },
    scenario: "text",
    fixture: "none",
    waitForApp: false,
    interactive: true,
  },
  {
    id: "writable-folders",
    title: "Topic writable & read-only folders",
    description:
      "Checks subtitle folder picker sections for primary, writable, and reference roots.",
    tags: ["folders", "chat", "permissions"],
    flow: {
      kind: "script",
      modulePath: "tools/ui-driver/flows/writable-folders.ts",
      args: ["巡检研究员"],
    },
    scenario: "text",
    fixture: "seed-default",
    interactive: true,
  },
  {
    id: "reveal-files",
    title: "File attachment preview & reveal",
    description: "Verifies attachment preview panel reveal action and attachment card menu.",
    tags: ["files", "chat", "preview"],
    flow: {
      kind: "script",
      modulePath: "tools/ui-driver/flows/reveal-files.ts",
      args: ["巡检研究员"],
    },
    scenario: "tools",
    fixture: "seed-default",
    interactive: true,
  },
  {
    id: "approval-writable-folder",
    title: "Outside-write approval folder grant",
    description: "Interactive native-dialog verification for adding a writable folder on approval.",
    tags: ["approvals", "folders", "manual"],
    flow: {
      kind: "script",
      modulePath: "tools/ui-driver/flows/approval-writable-folder.ts",
      args: ["巡检研究员"],
    },
    scenario: "approval",
    fixture: "seed-default",
    interactive: true,
  },
  {
    id: "skill-ppt-master",
    title: "Skill import & Python runtime",
    description:
      "Manual network check for importing an external skill link and preparing its runtime.",
    tags: ["skills", "python", "manual"],
    flow: {
      kind: "named",
      modulePath: "tools/ui-driver/flows/skill-ppt-master.ts",
      exportName: "skillPptMaster",
    },
    scenario: "text",
    fixture: "seed-default",
    interactive: true,
  },
  {
    id: "regression-bots-routines-menus",
    title: "Regression: Bots, groups, routines & inbox",
    description:
      "End-to-end deterministic regression across app menu, Bot/group lifecycle, routine validation, and personal to-do CRUD.",
    tags: ["regression", "bots", "routines", "inbox", "groups", "acceptance"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/bots-routines-menus.ts",
    },
    scenario: "routines",
    fixture: "seed-default",
    timeoutMs: 240_000,
  },
  {
    id: "regression-chat-surfaces",
    title: "Regression: Chat surfaces & sidebar search",
    description: "Deterministic checks of composer, menus, header popover, tasks, and search.",
    tags: ["regression", "chat", "topics", "inbox", "acceptance"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/chat-surfaces.ts",
      args: ["巡检研究员", "synthetic"],
    },
    scenario: "text",
    fixture: "seed-default",
    timeoutMs: 240_000,
  },
  {
    id: "regression-settings-connections",
    title: "Regression: Settings & connections",
    description: "Walks every Settings section and Connections tab while restoring all values.",
    tags: ["regression", "settings", "plugins", "memory", "acceptance"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/settings-connections.ts",
    },
    scenario: "text",
    fixture: "seed-default",
    timeoutMs: 240_000,
  },
  {
    id: "regression-archive-sidebar-empty",
    title: "Regression: Archive sidebar (empty)",
    description: "Verifies archived sidebar visibility when no Bots or groups are archived.",
    tags: ["regression", "archive", "sidebar", "acceptance"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/archive-sidebar.ts",
      args: ["empty"],
    },
    scenario: "text",
    fixture: "seed-default",
  },
  {
    id: "regression-archive-sidebar-present",
    title: "Regression: Archive sidebar (populated)",
    description: "Verifies archived sidebar entries with seeded archived Bot and group.",
    tags: ["regression", "archive", "sidebar", "acceptance"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/archive-sidebar.ts",
      args: ["present"],
    },
    scenario: "text",
    fixture: "seed-present",
  },
  {
    id: "regression-inbox-context",
    title: "Regression: Inbox pending context",
    description: "Verifies inbox filter tabs and pending question cards in zh/light.",
    tags: ["regression", "inbox", "acceptance"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/inbox-context.ts",
      args: ["zh", "light", "questions"],
    },
    scenario: "text",
    fixture: "seed-questions",
  },
  {
    id: "desktop-popups",
    title: "Avatar, archive and Connections popups",
    description: "Checks placement at 1280 and 960 pixels using mouse and keyboard.",
    tags: ["popup-audit"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/desktop-popups.ts",
    },
    scenario: "text",
    fixture: "seed-present",
    interactive: true,
    timeoutMs: 300_000,
  },
  {
    id: "chat-popup-audit",
    title: "Chat and sidebar popups",
    description: "Checks placement at 1280 and 960 pixels using mouse and keyboard.",
    tags: ["popup-audit"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/chat-popup-audit.ts",
      args: ["巡检研究员"],
    },
    scenario: "text",
    fixture: "seed-default",
    interactive: true,
    timeoutMs: 240_000,
  },
  {
    id: "settings-popups",
    title: "Settings dialogs and pickers",
    description: "Checks placement at 1280 and 960 pixels using mouse and keyboard.",
    tags: ["popup-audit"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/settings-popups.ts",
    },
    scenario: "text",
    fixture: "seed-default",
    interactive: true,
    timeoutMs: 240_000,
  },
  {
    id: "routine-popup-matrix",
    title: "To-do, routine and records popups",
    description: "Checks placement at 1280 and 960 pixels using mouse and keyboard.",
    tags: ["popup-audit"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/routine-popup-matrix.ts",
    },
    scenario: "text",
    fixture: "seed-default",
    interactive: true,
    timeoutMs: 240_000,
  },
  {
    id: "welcome-model-popups",
    title: "Welcome provider and region pickers",
    description: "Checks placement at 1280 and 960 pixels using mouse and keyboard.",
    tags: ["popup-audit"],
    flow: {
      kind: "script",
      modulePath: "tools/dev/replay-acceptance/flows/welcome-model-popups.ts",
    },
    scenario: "text",
    fixture: "none",
    waitForApp: false,
    interactive: true,
    timeoutMs: 180_000,
  },
];

export function selectCatalogItems(
  catalog: readonly ReplayItem[],
  only: readonly string[],
): ReplayItem[] {
  if (!only.length) {
    return catalog.filter((item) => !item.interactive);
  }
  const wanted = new Set(only.map((token) => token.trim().toLowerCase()).filter(Boolean));
  const selected = catalog.filter(
    (item) =>
      wanted.has(item.id.toLowerCase()) || item.tags.some((tag) => wanted.has(tag.toLowerCase())),
  );
  if (!selected.length) {
    const knownTags = [...new Set(catalog.flatMap((item) => item.tags))].sort();
    throw new Error(
      `No replay items matched --only (${only.join(", ")}). ` +
        `Known tags: ${knownTags.join(", ")}. Run "pnpm acceptance:replay --list" to see all items.`,
    );
  }
  return selected;
}

/**
 * Drops items whose flow module is not in this checkout. Maintainer flows are missing from the
 * public repository, so a tag or the default selection skips them; an item asked for by id stays
 * and fails validation, because the caller expects that exact flow to run.
 */
export function withoutMissingFlows(
  items: readonly ReplayItem[],
  only: readonly string[],
  repoRoot: string,
): { available: ReplayItem[]; missing: ReplayItem[] } {
  const named = new Set(only.map((token) => token.trim().toLowerCase()));
  const available: ReplayItem[] = [];
  const missing: ReplayItem[] = [];
  for (const item of items) {
    const skip =
      !named.has(item.id.toLowerCase()) && !existsSync(resolve(repoRoot, item.flow.modulePath));
    (skip ? missing : available).push(item);
  }
  return { available, missing };
}

export async function validateCatalogItems(
  items: readonly ReplayItem[],
  repoRoot: string,
): Promise<{ issues: CatalogValidationIssue[]; plans: DryRunItemPlan[] }> {
  const issues: CatalogValidationIssue[] = [];
  const plans: DryRunItemPlan[] = [];
  const seenIds = new Set<string>();
  const scenarioCache = new Map<string, { ok: boolean; error?: string }>();

  for (const item of items) {
    if (seenIds.has(item.id)) {
      issues.push({
        itemId: item.id,
        kind: "duplicate_id",
        message: `Duplicate replay item id "${item.id}"`,
      });
    }
    seenIds.add(item.id);

    if (!item.tags.length) {
      issues.push({
        itemId: item.id,
        kind: "missing_tags",
        message: `Replay item "${item.id}" must declare at least one tag`,
      });
    }

    const absFlowPath = resolve(repoRoot, item.flow.modulePath);
    const flowExists = existsSync(absFlowPath);
    if (!flowExists) {
      issues.push({
        itemId: item.id,
        kind: "missing_flow",
        message: `Flow module not found: ${item.flow.modulePath}`,
      });
    }

    let scenarioStatus = scenarioCache.get(item.scenario);
    if (!scenarioStatus) {
      try {
        await loadScenario(item.scenario);
        scenarioStatus = { ok: true };
      } catch (error) {
        scenarioStatus = {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      scenarioCache.set(item.scenario, scenarioStatus);
    }
    if (!scenarioStatus.ok) {
      issues.push({
        itemId: item.id,
        kind: "invalid_scenario",
        message: `Invalid fake-llm scenario "${item.scenario}": ${scenarioStatus.error}`,
      });
    }

    plans.push({
      id: item.id,
      title: item.title,
      tags: item.tags,
      flowKind: item.flow.kind,
      flowPath: item.flow.modulePath,
      flowExists,
      scenario: item.scenario,
      scenarioValid: scenarioStatus.ok,
      fixture: item.fixture,
      waitForApp: item.waitForApp ?? true,
      interactive: item.interactive ?? false,
      timeoutMs: item.timeoutMs ?? DEFAULT_ITEM_TIMEOUT_MS,
      args: item.flow.args ?? [],
    });
  }

  return { issues, plans };
}
