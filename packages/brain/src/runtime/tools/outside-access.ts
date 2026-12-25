// What one conversation has read outside its work folders, and whether strangers' content reached
// it. Kept in memory only: it decides one question, and a path list is not worth storing.
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { personalReadRoots } from "@pibot/execution";
import {
  isLocalServiceHost,
  OUTSIDE_SHARE_REASON,
  outsideEffect,
  type Platform,
} from "@pibot/policy";
import { RunEventsRepo, readOnlyOwnChats } from "@pibot/storage";
import type { PreparedTool, ToolRunContext } from "../../core/local-types.ts";
import { untouchedRoutine } from "../../core/messenger-group.ts";
import { runPermissionScope } from "../../core/run-permissions.ts";
import type { LocalService } from "../../local-service.ts";
import { stepChangesFiles } from "./local-run/repeated-command.ts";
import { typedByPerson } from "./user-referenced-paths.ts";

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
/**
 * Tools whose result holds the person's own things or the app's own answers. Anything else in an
 * earlier session, a command included, may have brought in text other people wrote.
 */
const OWN_TOOLS = new Set([
  ...READ_TOOLS,
  "write_file",
  "edit_file",
  "apply_patch",
  "trash_file",
  "office_create",
  "office_edit",
  "office_convert",
  "office_capabilities",
  "code_navigate",
  "code_outline",
  "code_symbols",
  "code_map",
  "send_file",
  "reveal_in_folder",
  "todo_list",
  "todo_update",
  "todo_pause",
  "personal_todo",
  "ask_user",
  "memory_add",
  "memory_update",
  "memory_remove",
  "memory_search",
  "memory_get",
  "memory_read",
  "routine_propose",
  "routine_query",
  "tool_discover",
  "device_levels",
]);
const MAX_PATHS = 64;
const MAX_CONVERSATIONS = 500;

export interface OutsideAccess {
  paths: string[];
  external: boolean;
  /** As `external`, from anything but reading chats. Only `externalBesidesOwnChats` asks. */
  otherExternal: boolean;
  /** The Bot changed files since a person last answered for a command that runs project code. */
  projectChanged?: boolean;
  /** Folders named on a card a person allowed; a new folder is a new question. */
  sharedFolders: Set<string>;
}

export class OutsideAccessRegistry {
  private readonly conversations = new Map<string, OutsideAccess>();
  /** What happened before this was never seen here, or was dropped. */
  private since = new Date().toISOString();

  for(context: ToolRunContext): OutsideAccess {
    const key = context.conversationId ?? context.runId;
    const current = this.conversations.get(key) ?? {
      paths: [],
      external: context.externalRequest === true,
      otherExternal: context.externalRequest === true,
      sharedFolders: new Set<string>(),
    };
    // Re-inserting keeps the busiest conversations when the oldest is dropped.
    this.conversations.delete(key);
    this.conversations.set(key, current);
    if (this.conversations.size > MAX_CONVERSATIONS) {
      const oldest = this.conversations.keys().next().value;
      if (oldest !== undefined) {
        this.conversations.delete(oldest);
        this.since = new Date().toISOString();
      }
    }
    return current;
  }

  /**
   * Whether other people's text can have reached this conversation, also before a restart: that
   * part comes from its saved tool calls, and where those are gone the answer is yes.
   */
  everExternal(db: DatabaseSync, conversationId: string): boolean {
    if (this.conversations.get(conversationId)?.external) return true;
    return this.mayHaveBrought(db, conversationId)?.length !== 0;
  }

  /**
   * As `everExternal`, except that reading the person's own private chats does not count, as long
   * as they hold no text from outside either. For the
   * person's own routine that posts into a messenger group; everything else uses the wider answer.
   */
  externalBesidesOwnChats(db: DatabaseSync, conversationId: string): boolean {
    if (this.conversations.get(conversationId)?.otherExternal) return true;
    const brought = this.mayHaveBrought(db, conversationId);
    return (
      !brought ||
      brought.some((tool) => tool !== "read_messages") ||
      !readOnlyOwnChats(db, conversationId, { ownTools: [...OWN_TOOLS], since: this.since })
    );
  }

  /**
   * The saved tool calls that can have brought such text in; undefined when some are gone. The
   * marks above know web pages, messages and apps, but not what another Bot, a sub-task or an
   * external agent answered. Only a command was judged by itself when it ran.
   */
  private mayHaveBrought(db: DatabaseSync, conversationId: string): string[] | undefined {
    const past = new RunEventsRepo(db).toolsBefore(conversationId, this.since);
    if (!past.complete) return undefined;
    return [...past.tools, ...past.since.filter((tool) => tool !== "run_command")].filter(
      (tool) => !OWN_TOOLS.has(tool),
    );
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
    // A remembered folder belongs to this Bot alone, and only the person's own request in its chat
    // may offer it: a group's answers count for every member, and a run started from a messaging
    // app, by another Bot or by a routine keeps the question that is asked each time.
    rememberFolder:
      !context.routineRunId &&
      !context.routineSource &&
      !context.executionTaskId &&
      !runPermissionScope(local, context) &&
      typedByPerson(local, context),
    earlier,
  };
}

/** `routineUntouched` as it was when the call was written; what its siblings read came later. */
export function untouchedWhenCalled(local: LocalService, context: ToolRunContext, callId: string) {
  if (!context.routineOwnWords) return false;
  context.untouchedCalls ??= new Map();
  const untouched = context.untouchedCalls.get(callId) ?? untouchedRoutine(local, context);
  context.untouchedCalls.set(callId, untouched);
  return untouched;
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
  if (readsExternalContent(prepared)) {
    access.external = true;
    if (prepared.call.tool !== "read_messages") access.otherExternal = true;
  }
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
    // Asked about, but there was nothing to read. One that has appeared since may have been read.
    if (prepared.result.missingReads?.includes(path) && !existsSync(path)) continue;
    access.paths.push(path);
    if (access.paths.length > MAX_PATHS) access.paths.shift();
  }
  context.outsideSnapshots?.delete(prepared.call.id);
  context.untouchedCalls?.delete(prepared.call.id);
}
