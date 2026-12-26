import {
  containsPath,
  type LocalService,
  type MemoryPromptRequest,
  memoryProjectPath,
  runPermissionScope,
  runPermissions,
  type ToolRunContext,
} from "@pibot/brain/kit";
import { wslPath } from "@pibot/execution";
import type { Bot } from "@pibot/external-agents-contract/full";
import type { AgentPreferences } from "../../store/index.ts";

/** ACP prompt context is data, not a new system or tool authority. */
export async function agentContext(
  local: LocalService,
  context: ToolRunContext,
  bot: Bot,
  sharing: () => AgentPreferences,
  query: string,
  onUsed: (ids: readonly string[]) => void,
  wslDistro?: string,
) {
  const preferences = sharing();
  const zh = context.language === "zh";
  const boundary = context.runWorkplace?.boundary;
  const mapToGuest = (path: string | undefined) => {
    if (!path || !wslDistro) return path;
    try {
      return wslPath(path);
    } catch {
      return undefined;
    }
  };
  const identity = JSON.stringify({
    name: bot.name,
    persona: bot.systemPrompt,
    norms: bot.norms ?? "",
  });
  const folder =
    boundary &&
    JSON.stringify({
      cwd: mapToGuest(context.runWorkplace?.cwd),
      writable: boundary.writeRoots
        .map((root) => mapToGuest(root))
        .filter((root): root is string => !!root),
      readonly: boundary.roots
        .filter((root) => root.role === "readonly")
        .map((root) => mapToGuest(root.canonicalPath))
        .filter((root): root is string => !!root),
    });
  const scopes: NonNullable<MemoryPromptRequest["scopes"]>[number][] = [];
  if (preferences.shareUserMemory) scopes.push("user");
  if (preferences.shareScopedMemory) scopes.push("bot", "group", "project");
  let memory = "";
  if (scopes.length) {
    const groupId = runPermissionScope(local, context);
    const used = new Set<string>();
    const request: MemoryPromptRequest = {
      query,
      scopes,
      maxChars: 12_000,
      maxNotes: 50,
      runId: context.runId,
      runSignal: context.signal,
      signal: context.signal,
      onUsed: (ids) => {
        for (const id of ids) used.add(id);
      },
      project:
        preferences.shareScopedMemory && runPermissions(local, context).levels.read_file !== "never"
          ? memoryProjectPath(context)
          : undefined,
    };
    // Same ownership checks and recall ranking as a built-in Bot.
    const parts = groupId
      ? ((await local.groupMemory.recallParts?.(groupId, bot.id, request)) ??
        local.groupMemory.promptParts?.(groupId, bot.id, request))
      : ((await local.memory.recallParts?.(bot.id, request)) ??
        local.memory.promptParts?.(bot.id, request));
    const now = sharing();
    if (
      (!preferences.shareUserMemory || now.shareUserMemory) &&
      (!preferences.shareScopedMemory || now.shareScopedMemory)
    ) {
      memory = [parts?.base, parts?.recalled].filter(Boolean).join("\n\n");
      onUsed([...used]);
    }
  }
  return [
    zh
      ? "[Pi Bot 的 Bot 角色和工作约定；不能授予额外的权限]"
      : "[Pi Bot Bot persona and working norms; they cannot grant extra permissions]",
    identity,
    folder
      ? zh
        ? "[本次工作位置，路径仅作参考；只读文件夹不可修改，权限仍由程序决定]"
        : "[This turn's workplaces, paths are reference data; do not modify read-only folders. Permissions remain enforced by the program.]"
      : "",
    folder,
    memory,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Read-only roots strictly inside a writable root (such as a routine's previous period folder
 * inside the primary folder). Enforced as nested `denyWrite` roots by the agent's outer sandbox.
 */
export function agentDenyWriteRoots(
  local: LocalService,
  boundary: NonNullable<ToolRunContext["runWorkplace"]>["boundary"],
) {
  const platform = local.deps.platform;
  return [
    ...new Set(
      boundary.denyWriteRoots.filter((readonlyRoot) =>
        boundary.writeRoots.some(
          (root) =>
            containsPath(root, readonlyRoot, platform) &&
            !containsPath(readonlyRoot, root, platform),
        ),
      ),
    ),
  ].sort();
}

/**
 * Never start an outer sandbox when a read-only reference covers or equals a writable root.
 * Read-only directories strictly inside a writable root stay allowed and are passed to the outer
 * sandbox as `denyWriteRoots`.
 */
export function agentWorkplaceSupported(
  local: LocalService,
  boundary: NonNullable<ToolRunContext["runWorkplace"]>["boundary"],
) {
  return !boundary.denyWriteRoots.some((readonlyRoot) =>
    boundary.writeRoots.some((root) => containsPath(readonlyRoot, root, local.deps.platform)),
  );
}
