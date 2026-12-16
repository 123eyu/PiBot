import { cpSync, existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type QueueProcessOptions, type QueueResult, queuePnpm } from "./merge-queue-command.ts";
import type { ReplayItem } from "./replay-acceptance/types.ts";
import { defaultBuildCandidates } from "./test-env/paths.ts";

const AREAS: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/(?:^|\/)(?:chat|topics|topic|messages|execution|receipts)(?:\/|[.-])/, ["chat", "topics"]],
  [/(?:^|\/)groups?(?:\/|[.-])/, ["groups"]],
  [/(?:^|\/)(?:routines|scheduler)(?:\/|[.-])/, ["routines"]],
  [/(?:^|\/)(?:approvals?|permissions|policy|inbox)(?:\/|[.-])/, ["permissions", "inbox"]],
  [/(?:^|\/)(?:models|providers)(?:\/|[.-])/, ["models"]],
  [/(?:^|\/)memory(?:\/|[.-])/, ["memory"]],
  [/(?:^|\/)skills?(?:\/|[.-])/, ["skills"]],
  [/(?:^|\/)(?:connectors|connections|plugins|mcp)(?:\/|[.-])/, ["plugins", "connections"]],
  [/(?:^|\/)(?:files|file-preview|workspaces)(?:\/|[.-])/, ["files", "folders"]],
  [/(?:^|\/)(?:header|side-pane|sidebar)(?:\/|[.-])/, ["header", "sidebar"]],
  [/(?:^|\/)(?:welcome|onboarding)(?:\/|[.-])/, ["welcome"]],
  [/(?:^|\/)(?:settings|updates|wsl)(?:\/|[.-])/, ["settings"]],
  [/^packages\/(?:brain|client-core|protocol(?:-base)?|storage)\//, ["chat", "inbox", "settings"]],
  [/^apps\/desktop\//, ["smoke"]],
];

function replayItems(catalog: readonly ReplayItem[], paths: string[]): ReplayItem[] {
  const tags = new Set<string>();
  const changed = new Set(paths);
  for (const path of paths) {
    const matches = AREAS.filter(([pattern]) => pattern.test(path));
    // Generic desktop changes need the smoke flow only when there is no more specific match.
    const specific = matches.filter(([, names]) => names[0] !== "smoke");
    for (const [, names] of specific.length ? specific : matches)
      for (const tag of names) tags.add(tag);
  }
  return catalog
    .filter((item) => !item.interactive)
    .filter((item) => changed.has(item.flow.modulePath) || item.tags.some((tag) => tags.has(tag)));
}

function installDriverOverlay(sourceRoot: string, worktree: string) {
  const driver = "tools/ui-driver";
  const source = join(sourceRoot, driver);
  if (!existsSync(source)) return;
  // Worktrees carry public sources only. Reuse the maintainer's local driver without overriding
  // a tracked driver in the prospective merge or following links out of the copied overlay.
  cpSync(source, join(worktree, driver), {
    recursive: true,
    force: false,
    filter: (path) => {
      const info = lstatSync(path);
      return info.isDirectory() || info.isFile();
    },
  });
}

function availableBuild(worktree: string, explicit: string | undefined): string | undefined {
  if (explicit && existsSync(explicit)) return explicit;
  const platform = process.platform;
  if (platform !== "darwin" && platform !== "win32" && platform !== "linux") return undefined;
  return defaultBuildCandidates(platform, worktree).find((candidate) => existsSync(candidate));
}

export async function replayChangedAreas(input: {
  paths: string[];
  build: string | undefined;
  sourceRoot: string;
  out: string;
  child: QueueProcessOptions;
  report: (line: string) => void;
}): Promise<QueueResult | undefined> {
  const { build, child, out, paths, report, sourceRoot } = input;
  const selectedBuild = availableBuild(child.cwd, build);
  if (!selectedBuild) {
    report("Replay skipped (no test build available).");
    return;
  }
  const catalogPath = join(child.cwd, "tools", "dev", "replay-acceptance", "catalog.ts");
  const { REPLAY_CATALOG } = (await import(pathToFileURL(catalogPath).href)) as {
    REPLAY_CATALOG: readonly ReplayItem[];
  };
  const matching = replayItems(REPLAY_CATALOG, paths);
  if (!matching.length) {
    report("Replay skipped (no automatic replay items match the changed areas).");
    return;
  }
  installDriverOverlay(sourceRoot, child.cwd);
  // Items are passed on by id, and an id whose flow is missing fails the replay. Leave out the
  // maintainer flows this machine does not have.
  const items: string[] = [];
  const missing: string[] = [];
  for (const item of matching)
    (existsSync(join(child.cwd, item.flow.modulePath)) ? items : missing).push(item.id);
  if (missing.length) report(`Replay skips flows not in this checkout: ${missing.join(", ")}`);
  if (!items.length) {
    report("Replay skipped (no matching flow is in this checkout).");
    return;
  }
  report(`Replaying ${items.join(", ")}`);
  // Select by item ID after matching tags so deliberately interactive items stay out of the queue.
  return queuePnpm(
    ["acceptance:replay", "--only", items.join(","), "--build", selectedBuild, "--out", out],
    child,
  );
}
