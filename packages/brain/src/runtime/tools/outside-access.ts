// What one conversation has read outside its work folders, and whether strangers' content reached
// it. Kept in memory only: it decides one question, and a path list is not worth storing.
import { dirname } from "node:path";
import { personalReadRoots } from "@pibot/execution";
import {
  isLocalServiceHost,
  OUTSIDE_SHARE_REASON,
  outsideEffect,
  type Platform,
} from "@pibot/policy";
import type { PreparedTool, ToolRunContext } from "../../core/local-types.ts";
import type { LocalService } from "../../local-service.ts";
import { stepChangesFiles } from "./local-run/repeated-command.ts";

/** Tools that only show file content or names to the Bot. */
const READ_TOOLS = new Set([
  "read_file",
  "list_dir",
  "find_files",
  "search_text",
  "office_read",
  "office_inspect",
  "office_preview",
  "office_render",
  "office_validate",
]);
const MAX_PATHS = 64;
const MAX_CONVERSATIONS = 500;

export interface OutsideAccess {
  paths: string[];
  external: boolean;
  /** The Bot changed files since a person last answered for a command that runs project code. */
  projectChanged?: boolean;
  /** Folders named on a card a person allowed; a new folder is a new question. */
  sharedFolders: Set<string>;
}

export class OutsideAccessRegistry {
  private readonly conversations = new Map<string, OutsideAccess>();

  for(context: ToolRunContext): OutsideAccess {
    const key = context.conversationId ?? context.runId;
    const current = this.conversations.get(key) ?? {
      paths: [],
      external: context.externalRequest === true,
      sharedFolders: new Set<string>(),
    };
    // Re-inserting keeps the busiest conversations when the oldest is dropped.
    this.conversations.delete(key);
    this.conversations.set(key, current);
    if (this.conversations.size > MAX_CONVERSATIONS) {
      const oldest = this.conversations.keys().next().value;
      if (oldest !== undefined) this.conversations.delete(oldest);
    }
    return current;
  }
}

/**
 * Policy input for this call, or nothing where the ordinary questions stay: another computer, a
 * guest, an external agent, or a person who chose to be asked about sandboxed commands.
 */
export async function outsideReadInput(
  local: LocalService,
  context: ToolRunContext,
  callId: string,
  options: { tool: string; remote: boolean; guest: boolean; commandMode: string | undefined },
) {
  if (
    options.remote ||
    options.guest ||
    (options.commandMode ?? "allow") !== "allow" ||
    context.delegatedHome ||
    context.delegatedHumanApproval ||
    context.delegatedRecoveryCalls?.has(callId)
  )
    return undefined;
  context.personalReadRoots ??= personalReadRoots(
    local.deps.platform,
    [local.deps.userHome],
    local.deps.env,
  ).then((roots) => roots.slice(0, 64));
  // A call's arguments were written before its sibling calls returned anything, so what those
  // read meanwhile cannot be in them; a later view would only make an approved call look changed.
  context.outsideSnapshots ??= new Map();
  let earlier = context.outsideSnapshots.get(callId);
  if (!earlier) {
    const access = local.outsideAccess.for(context);
    earlier = {
      paths: access.paths.slice(-MAX_PATHS),
      external: access.external,
      approved: access.paths.every((path) => access.sharedFolders.has(dirname(path))),
    };
    context.outsideSnapshots.set(callId, earlier);
  }
  return {
    personalRoots: [...(await context.personalReadRoots)],
    readTool: READ_TOOLS.has(options.tool),
    earlier,
  };
}

/** Content other people wrote: it may carry instructions, unlike the person's own files. */
function readsExternalContent(prepared: PreparedTool) {
  const tool = prepared.call.tool;
  if (tool === "run_command")
    return !!prepared.result.analysis?.domains.some((domain) => !isLocalServiceHost(domain));
  return (
    !!prepared.connector ||
    !!prepared.capabilityConnector ||
    tool.startsWith("browser_") ||
    [
      "connector_call",
      "web_fetch",
      "web_search",
      "read_messages",
      "phone_sms_code",
      "phone_notifications",
      "phone_screen",
      "phone_act",
      "phone_run",
      "screenshot",
      "ui_tree",
    ].includes(tool)
  );
}

/** Installing, building or fetching changes files too, but not to something the Bot wrote. */
function ordinaryWork(local: LocalService, prepared: PreparedTool) {
  const { command } = prepared.call.input as { command?: unknown };
  if (prepared.call.tool !== "run_command" || typeof command !== "string") return undefined;
  const effect = outsideEffect({
    command,
    analysis: prepared.result.analysis,
    platform: local.deps.platform as Platform,
    dangerous: false,
    readonlyProven: false,
  });
  return effect.kind === "ordinary" ? effect : undefined;
}

/** After a call really ran: a refused or failed one put nothing in front of the model. */
export function noteOutsideAccess(
  local: LocalService,
  context: ToolRunContext,
  prepared: PreparedTool,
) {
  const access = local.outsideAccess.for(context);
  if (readsExternalContent(prepared)) access.external = true;
  if (stepChangesFiles(prepared)) {
    const work = ordinaryWork(local, prepared);
    if (!work) access.projectChanged = true;
    // Only a person's answer to a command that runs project code settles the earlier edits;
    // one that ran by itself (a fetch, a sandboxed build) must not clear them.
    else if (work.runsProjectCode && prepared.confirmedNow) access.projectChanged = false;
  }
  // It ran, so the person allowed the card that named these files.
  if (prepared.result.reason === OUTSIDE_SHARE_REASON)
    for (const path of context.outsideSnapshots?.get(prepared.call.id)?.paths ?? [])
      access.sharedFolders.add(dirname(path));
  for (const path of prepared.result.outsideReads ?? []) {
    if (access.paths.includes(path)) continue;
    access.paths.push(path);
    if (access.paths.length > MAX_PATHS) access.paths.shift();
  }
  context.outsideSnapshots?.delete(prepared.call.id);
}
