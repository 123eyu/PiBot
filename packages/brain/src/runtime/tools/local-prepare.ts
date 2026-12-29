import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { realpath } from "node:fs/promises";
import { basename, join, resolve, win32 } from "node:path";
import type { LocalToolCall } from "@pibot/agent";
import {
  boundFileDiff,
  canonicalPath,
  commandHomePath,
  dockerArguments,
  ExecError,
  readUserGlobalRegistries,
  releasedDataDir,
  resolveDockerConnection,
  samePathSpelling,
  sensitiveReadBoundary,
} from "@pibot/execution";
import {
  applyYolo,
  automaticOutsidePatterns,
  browserSecretPolicy,
  CONVERSATION_COMMAND_REASON,
  type CommandIsolationKind,
  containsPath,
  DOCKER_PROJECT_SAFE_REASON,
  type EvaluationInput,
  expandHome,
  explainPolicyResult,
  fixedOutsideCommand,
  isProjectScopedDocker,
  matchesGrant,
  mustAskNow,
  OUTSIDE_READ_NETWORK_REASON,
  OUTSIDE_SANDBOX_REASON,
  PERSONAL_FILE_READ_CONFIRM,
  type PolicyRequest,
  type PolicyResult,
  PROJECT_TRUST_REASON,
  REVEAL_CONFIRMATION_REASON,
  recordPolicyStep,
  secretWriteOutDenied,
  skillInterpreterRuntime,
  skillTokenScript,
  TASK_PREFLIGHT_REASON,
  WINDOWS_ORDINARY_COMMAND,
  WORKPLACE_ARTIFACT_OPEN_REASON,
  windowsSkillScript,
} from "@pibot/policy";
import {
  CHAT_SEARCH_TARGET,
  type ResolvedWorkplace,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol-base";
import {
  BotsRepo,
  ConversationsRepo,
  GroupsRepo,
  GroupTasksRepo,
  SettingsRepo,
} from "@pibot/storage";
import { backgroundInputScope } from "@pibot/tools/command";
import { messageScope, readsPrivateTopic } from "../../conversations/chat/read-messages.ts";
import { abortable } from "../../core/abort.ts";
import { auditText } from "../../core/audit-fields.ts";
import { externalRequest } from "../../core/external-request.ts";
import type { PreparedTool, ToolRunContext } from "../../core/local-types.ts";
import { mainAcpCreationRun, mainDirectRun } from "../../core/main-direct.ts";
import { groupAttachmentFiles, messengerGroup } from "../../core/messenger-group.ts";
import { startedByOthers } from "../../core/person-words.ts";
import {
  explainRunScope,
  runPermissionScope,
  runPermissionSources,
  runPermissions,
} from "../../core/run-permissions.ts";
import { runYolo } from "../../core/yolo.ts";
import { searchRootPolicyResult } from "../../integrations/search/search-root-policy.ts";
import type { SearchRecipient } from "../../integrations/search/search-service.ts";
import type { LocalService } from "../../local-service.ts";
import {
  resolveRunWorkplace,
  routineSelection,
  topicWorkplaceSnapshot,
} from "../../resources/workplaces/run-workplace.ts";
import {
  delegatedDataProtected,
  refuseDelegated,
  requiresOutsideExecution,
} from "../external-agents/delegated-boundary.ts";
import { projectNotesEdit, projectNotesPath } from "../notes/project-notes-edit.ts";
import { workflowOutputRoots } from "../workflows/workflow-folder.ts";
import { loginNeedsChoice } from "./browser/browser-login.ts";
import {
  type BrowserPublish,
  browserPublishFor,
  type ComposerEntry,
  composerKey,
  mailOrChat,
  outwardControl,
  publishFacts,
  sendsNothing,
} from "./browser/browser-publish.ts";
import { prepareBrowserRun } from "./browser/browser-run-prepare.ts";
import { isBrowserTool } from "./browser/browser-tools.ts";
import { localBrowserFileUnavailable } from "./browser/local-file.ts";
import { prepareBrowserSecrets } from "./browser/secret-handles.ts";
import {
  attachmentUploadNames,
  type ChatAttachmentUpload,
  chatAttachmentUploads,
  withUploadNames,
} from "./browser/upload-attachments.ts";
import { assertCommandWritePaths } from "./command-input.ts";
import {
  capabilityAdapterTarget,
  capabilityConnectorPolicy,
  connectionRuled,
  prepareCapabilityConnector,
} from "./connectors/capability-adapter.ts";
import { prepareConnector } from "./connectors/connector-tools.ts";
import {
  gitConfigurationFingerprint,
  gitHooksPathAdapter,
  prepareRunGitConfiguration,
} from "./git-configuration-prepare.ts";
import { gitEntriesFingerprint, prepareRunGitEntries } from "./git-entry-prepare.ts";
import { gitHookFingerprint, prepareRunGitHook } from "./git-hook-prepare.ts";
import { gitKnownFileAdapter, prepareWriteGitConfiguration } from "./git-known-file-prepare.ts";
import { hostSshFingerprint, prepareRunHostSsh } from "./host-ssh-prepare.ts";
import { memoryApprovalFacts, memorySafetySnapshot, memoryWriteFacts } from "./memory-safety.ts";
import { asksEachTime, asksOwnMessage } from "./message-command.ts";
import { outsideReadInput, untouchedWhenCalled } from "./outside-access.ts";
import { outsideSandboxFacts } from "./outside-sandbox.ts";
import { protectedWriteRoots } from "./outside-write-protection.ts";
import { ownDataRefusal } from "./own-data-refusal.ts";
import { preparePatch } from "./patch-prepare.ts";
import { revealIntentReason } from "./reveal-intent.ts";
import { secretCommandPolicy } from "./secrets/secret-command.ts";
import { RunnerToolUnsupportedError, runnerHidesTool } from "./target-tools.ts";
import { toolSecretContent } from "./tool-secret-content.ts";
import {
  isBrowserInput,
  isCollaboration,
  parseTool,
  policyRequest,
  type ToolInput,
} from "./tools.ts";
import {
  backupUserReferencedFile,
  commandReferencedPaths,
  extractUserReferencedPaths,
} from "./user-referenced-paths.ts";

/**
 * Maintainers 2026-11-14: a Bot-browser request and a sandboxed local command carry this run's allowed
 * local-network targets, so policy asks only for a new one. web_fetch, search, Windows (no
 * sandbox proxy), Docker, runners and commands run outside the sandbox keep the plain ban.
 */
function withPrivateNetwork(
  local: LocalService,
  context: ToolRunContext,
  input: ToolInput,
  browserCall: boolean,
  remote: boolean,
  request: PolicyRequest,
): PolicyRequest {
  if (request.category === "local_network" && request.operation === "ping")
    return { ...request, approved: local.privateNetwork.hosts(context.runId) };
  if (request.category === "web" && browserCall && !request.fetch && !request.search)
    return {
      ...request,
      privateNetwork: { approved: local.privateNetwork.origins(context.runId) },
    };
  if (
    request.category === "run_command" &&
    input.tool === "run_command" &&
    !remote &&
    local.deps.platform !== "win32" &&
    !request.outsideSandbox &&
    !input.args.docker
  )
    return { ...request, privateNetwork: { approved: local.privateNetwork.hosts(context.runId) } };
  return request;
}

export function toolFingerprint(prepared: PreparedTool, authorization = prepared.authorization) {
  const { result, roots, cwd } = prepared;
  return JSON.stringify([
    authorization,
    prepared.wslBinding,
    prepared.searchRecipient,
    prepared.docker,
    prepared.messageScope,
    prepared.sendPaths,
    prepared.patchPaths,
    prepared.patchFingerprints,
    prepared.browserRunApprovals,
    ...(prepared.browserPage ? [prepared.browserPage.tab] : []),
    prepared.sensitiveReadRoots,
    prepared.login,
    prepared.connector,
    prepared.capabilityConnector,
    prepared.capabilityPolicyBinding,
    prepared.secretUses,
    prepared.commandSkill,
    prepared.skillSecretUses,
    prepared.browserSecretUses,
    prepared.memorySafety,
    prepared.projectNotesWrite,
    prepared.delegatedCreateOnly,
    gitConfigurationFingerprint(prepared.gitConfiguration),
    gitHookFingerprint(prepared.gitHook),
    gitEntriesFingerprint(prepared.gitEntries),
    hostSshFingerprint(prepared.hostSsh),
    prepared.call.id,
    prepared.call.tool,
    createHash("sha256").update(JSON.stringify(prepared.call.input)).digest("hex"),
    result.facts,
    result.analysis?.scriptPins,
    withoutPiLevels(prepared.settings),
    result.path?.path,
    result.command,
    result.windowsReadProven,
    result.windowsReadOnly,
    result.commandHome,
    result.commandNetwork,
    result.url,
    result.grantScope,
    result.category,
    // What a person opens for this one call must be exactly what they saw.
    result.outsideWrites,
    result.outsideWriteRoots,
    result.outsideReads,
    // Only where there are any, so a card from before this field still matches its call.
    ...(result.shownFolders ? [result.shownFolders] : []),
    // One that has appeared since is not what the person was asked about.
    ...(result.missingReads ? [{ missing: result.missingReads }] : []),
    roots,
    cwd,
    prepared.home,
    prepared.boundary,
  ]);
}
/** A step is judged twice in a row; the second time within this moment takes the same answer. */
const SAME_LOOK_MS = 500;
const lastLook = new WeakMap<
  ToolRunContext,
  { step: string; at: number; live: { status: "live"; url: string; tab: string } }
>();
/** The step went out or a person was asked: the next judgement needs to see the page again. */
export const forgetLook = (context: ToolRunContext) => lastLook.delete(context);

export interface PrepareOptions {
  submit?: boolean;
  deferBrowserLease?: boolean;
  /**
   * A browser script step judged before the script runs, on the page an earlier `open` step of
   * the same script will have loaded. The step is judged again on the real page when it runs.
   */
  pageUrl?: string;
  /**
   * With `pageUrl`: what the script's earlier steps will have typed or chosen, in place of what
   * the page holds now, so a publishing step is judged with the text it will send.
   */
  composer?: Map<string, ComposerEntry[]>;
}

export function prepareTool(
  local: LocalService,
  context: ToolRunContext,
  call: LocalToolCall,
  signal: AbortSignal,
  searchRecipient?: SearchRecipient,
  options: PrepareOptions = {},
): Promise<PreparedTool> {
  const action = () => prepareToolCurrent(local, context, call, signal, searchRecipient, options);
  return context.toolTiming?.(call.id)?.measure("policy", action) ?? action();
}

function verifiedPolicyWorkspacePaths(context: ToolRunContext, workplace: ResolvedWorkplace) {
  const { boundary } = workplace;
  // resolveRunWorkplace has just rechecked the selection, spellings and file identities.
  // A missing identity cannot certify a cache entry.
  const key = JSON.stringify([context.runId, workplace.cwd, workplace.home, boundary]);
  if (context.policyWorkspacePaths?.key !== key) {
    const paths = new Map<string, string>();
    for (const root of boundary.roots) {
      if (root.device === null || root.inode === null) continue;
      paths.set(root.canonicalPath, root.canonicalPath);
      if (!root.path.split(/[\\/]/).includes("..")) paths.set(root.path, root.canonicalPath);
    }
    context.policyWorkspacePaths = { key, paths };
  }
  return context.policyWorkspacePaths.paths;
}

async function prepareToolCurrent(
  local: LocalService,
  context: ToolRunContext,
  call: LocalToolCall,
  signal: AbortSignal,
  searchRecipient?: SearchRecipient,
  /** Judge a browser_open call as submitting a form on that page (derived approval). */
  options: PrepareOptions = {},
): Promise<PreparedTool> {
  await local.tasks.guard(context, signal);
  local.reviews.guardTool(context, call.tool);
  local.collaboration?.guardTool?.(context, call.tool);
  await local.readyForContent(signal);
  await local.userSecrets.ready(signal);
  const input = parseTool(call, local.deps.capabilityTools);
  const resolved = await resolveRunWorkplace(local, context, signal).catch((error: unknown) => {
    delete context.policyWorkspacePaths;
    throw error;
  });
  const verifiedWorkspacePaths =
    resolved.boundary.location?.target === "local" &&
    resolved.boundary.location.platform === "win32" &&
    !context.projectNotesChange &&
    [
      "read_file",
      "list_dir",
      "write_file",
      "edit_file",
      "trash_file",
      "find_files",
      "search_text",
    ].includes(input.tool)
      ? verifiedPolicyWorkspacePaths(context, resolved)
      : undefined;
  // An external agent's request is judged with the HOME the agent really uses, so `~` on
  // its approval card names the user's folder, not the Bot's home inside Pi Bot's data.
  const workplace = context.delegatedHome ? { ...resolved, home: context.delegatedHome } : resolved;
  const localCommandHome =
    input.tool === "run_command" &&
    workplace.boundary.location?.target === "local" &&
    !context.delegatedHome
      ? commandHomePath(workplace.home)
      : undefined;
  const windowsCommandHome =
    workplace.boundary.location?.platform === "win32" ? localCommandHome : undefined;
  const policyWorkplace = {
    ...workplace.value,
    home: windowsCommandHome ? workplace.home : (localCommandHome ?? workplace.home),
  };
  if (input.tool === "run_command")
    assertCommandWritePaths(
      input.args,
      workplace.boundary.location?.platform ?? local.deps.platform,
    );
  const remote = workplace.boundary.location?.target.startsWith("runner:") === true;
  // Reject before tool-specific rewrites (notably apply_patch and managed image reads).
  // The fixed table is the same one that filters the catalog, so a direct call still gets a
  // message naming the tool instead of the generic approval failure. Tools that never touch the
  // workplace pass through and run on the desktop brain.
  if (
    remote &&
    (runnerHidesTool(input.tool) ||
      (input.tool === "run_command" && (input.args.background || input.args.docker)))
  )
    throw new RunnerToolUnsupportedError(input.tool);
  await local.endpoints?.prepare?.(input.tool, context, signal);
  local.endpoints?.check(input.tool, context);
  const primary = workplace.boundary.roots.find((root) => root.role === "primary");
  const projectChange = context.projectNotesChange;
  if (projectChange && (call.id !== projectChange.callId || input.tool !== "write_file"))
    throw new RpcError(RpcErrorCodes.invalidParams, "project_notes_invalid");
  const projectEdit =
    projectChange ??
    (input.tool === "project_notes" ? projectNotesEdit(input.args, context.language) : undefined);
  if (projectEdit && (!primary || workplace.boundary.location?.target.startsWith("acp:")))
    throw new RpcError(RpcErrorCodes.unsupported, "project_notes_unsupported");
  const projectPath =
    projectEdit && primary
      ? projectNotesPath(
          primary.canonicalPath,
          workplace.boundary.location?.platform ?? local.deps.platform,
        )
      : undefined;
  const projectNotesReview =
    projectChange?.review && input.tool === "write_file"
      ? {
          reviewed: projectChange.review,
          change: {
            target: input.args.path,
            diffHash: createHash("sha256").update(projectChange.diff).digest("hex"),
            contentHash: createHash("sha256").update(input.args.content).digest("hex"),
            beforeHash: projectChange.expectedHash,
          },
        }
      : undefined;
  if (projectChange && input.tool === "write_file" && input.args.path !== projectPath)
    throw new RpcError(RpcErrorCodes.invalidParams, "project_notes_invalid");
  const backgroundInput =
    input.tool === "write_stdin" ? local.background.inputTarget(context, input.args.id) : undefined;
  const frozenRead =
    !!local.reviews.profile(context) &&
    ["review_read", "read_file", "list_dir", "find_files", "search_text", "code_navigate"].includes(
      input.tool,
    );
  const submit = options.submit === true && input.tool === "browser_open";
  if (input.tool === "image_result") {
    local.images.assertVisible(context, input.args);
    // Managed cache paths are private. The original read-file gate controls this scoped result read.
    const prepared = await prepareTool(
      local,
      context,
      {
        ...call,
        tool: "read_file",
        input: { path: "pibot-image-result", limit: 1 },
      },
      signal,
    );
    const source = local.images.assertVisible(context, input.args);
    prepared.result.facts = source.attachments.map(({ metadata }) => ({
      kind: "read" as const,
      value: auditText(
        `${metadata.name} (${metadata.mimeType}, ${metadata.size} bytes)`,
        local.deps.redactor,
      ),
    }));
    prepared.result.canRemember = false;
    delete prepared.result.grantScope;
    recordPolicyStep(prepared.result, "grant", "managed_image_consent", "narrow");
    return { ...prepared, call };
  }
  const currentReadScope = () =>
    input.tool === "read_messages" ? messageScope(local, context, input.args) : undefined;
  const historyRead = input.tool === "read_messages";
  const readScope = currentReadScope();
  const authorization = authorizationSnapshot(local, context.botId, context);
  if (
    context.groupAuthorization !== undefined &&
    groupAuthorization(local, context) !== context.groupAuthorization
  )
    throw new Error("Group authorization changed");
  if (isCollaboration(input.tool)) {
    if (!local.collaboration) throw new Error("Collaboration unavailable");
    local.collaboration.validate(context, input);
  }
  if (input.tool === "browser_run")
    return prepareBrowserRun(local, context, call, (step, pageUrl, composer) =>
      prepareTool(local, context, step, signal, undefined, {
        ...(pageUrl ? { pageUrl } : {}),
        composer,
      }),
    );
  if (input.tool === "apply_patch")
    return preparePatch(
      local,
      call,
      input.args.patch,
      (file) => prepareTool(local, context, file, signal),
      toolFingerprint,
    );
  signal.throwIfAborted();
  // Resolve exec's current aliases per decision. Omitting its Bot argument keeps this hard
  // deny limited to sensitive roots, separate from the app-data exceptions used by searches.
  const directAiConfigRead =
    !frozenRead && (input.tool === "read_file" || input.tool === "list_dir");
  // These roots are how *this* computer spells its credential and AI-config folders. A
  // remote workplace reads the execution device's disk, and the runner already derives that
  // boundary from its own platform, home and environment when it canonicalizes a path. Comparing
  // this desktop's macOS paths with a Windows target protected nothing, and made the desktop read
  // its own home for a decision that then applied to the other machine.
  const readBoundary =
    !frozenRead &&
    // The Bot browser always runs on this computer, so its local reads keep this computer's
    // boundary even in a remote workplace; the file tools of a remote workplace read the
    // execution device's disk, which the runner guards itself.
    (isBrowserTool(input.tool) ||
      (!remote &&
        [
          "read_file",
          "list_dir",
          "send_file",
          "reveal_in_folder",
          "trash_file",
          "find_files",
          "search_text",
          "office_read",
          "office_preview",
          "office_render",
          "office_inspect",
          "office_validate",
        ].includes(input.tool)))
      ? await abortable(
          sensitiveReadBoundary(
            local.deps.platform,
            [local.deps.userHome, workplace.home],
            local.deps.env,
          ),
          AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        )
      : undefined;
  const sensitiveReadRoots = directAiConfigRead
    ? readBoundary?.credentialReadRoots
    : readBoundary?.denyRead;
  const aiBoundary = directAiConfigRead ? readBoundary?.aiConfigReadBoundary : undefined;
  signal.throwIfAborted();
  const connector = prepareConnector(local, context, input);
  const capabilityTarget = capabilityAdapterTarget(local, context, input);
  const policy = await local.getPolicy(signal);
  context.permissionGroupId = runPermissionScope(local, context);
  const settings = local.tasks.settings(context, runPermissions(local, context));
  const guest = externalRequest(local, context);
  const eachTime = asksEachTime(local.deps.db, context.runId, call);
  const notForMessages = <T extends { category: string }>(grants: readonly T[] | undefined) =>
    (grants ?? []).filter((grant) => !eachTime || grant.category !== "run_command");
  // Read per decision, so switching YOLO off asks again from the next one.
  const agentRecovery = context.delegatedRecoveryCalls?.has(call.id) === true;
  const yolo = !agentRecovery && runYolo(local, context);
  const browserCall =
    (isBrowserTool(input.tool) && !capabilityTarget) || input.tool === "browser_login";
  if (
    browserCall &&
    settings.levels.web !== "never" &&
    !(input.tool === "browser_open" && options.deferBrowserLease)
  )
    await local.browser.forContext(context).acquireRun(context, signal);
  // Page actions are judged as visiting the Bot browser's current site.
  const pageAction =
    (isBrowserTool(input.tool) && !capabilityTarget && input.tool !== "browser_open") ||
    input.tool === "browser_login";
  let browserUrl =
    pageAction && settings.levels.web !== "never"
      ? (options.pageUrl ??
        (await local.browser.forContext(context).resolvePage(context.botId, signal, context.runId)))
      : undefined;
  let browserPage: PreparedTool["browserPage"];
  // Publishing (post, comment, reply, message) always asks with the final text on the card.
  let browserPublish: BrowserPublish | undefined;
  let outwardLabel: string | undefined;
  let browserTabMissing: "sleeping" | "closed_by_user" | "tab_not_found" | "no_tabs" | undefined;
  const others =
    pageAction && !!browserUrl && (guest || startedByOthers(local.deps.db, context.runId));
  // The tab matters where something can go out: text or files of the Bot's wait, the step submits
  // them itself, or the task is somebody else's. Every other step goes without asking the host.
  if (
    pageAction &&
    browserUrl &&
    isBrowserInput(input) &&
    /^browser_(?:type|keys|click|drag|upload|back)$/.test(input.tool) &&
    (others ||
      input.tool === "browser_drag" ||
      (!sendsNothing(input) && mailOrChat(browserUrl)) ||
      input.tool === "browser_upload" ||
      (input.tool === "browser_type" && (!!input.args.submit || !!options.composer)) ||
      (!sendsNothing(input) &&
        [...(options.composer?.values() ?? [])].some((entries) => entries.length > 0)) ||
      (!sendsNothing(input) &&
        local.browserComposer.anywhere(composerKey(local, context, "")).length > 0))
  ) {
    // Another tab can show the same address with the same fields: what is asked about, and where
    // the step goes, is this one tab.
    const tab =
      "tab" in input.args && typeof input.args.tab === "string" ? input.args.tab : undefined;
    const browser = local.browser.forContext(context);
    // After a question to the person the answer is old, and the tab is looked up again.
    const last = options.pageUrl ? undefined : lastLook.get(context);
    // The steps of a script share its call id, so the step itself is part of what is compared.
    const step = JSON.stringify([call.id, input.tool, input.args]);
    const live =
      last?.step === step && performance.now() - last.at < SAME_LOOK_MS
        ? last.live
        : !options.pageUrl || tab
          ? await browser.checkLiveTab(context.botId, tab, signal, context.runId, browserUrl)
          : undefined;
    if (live?.status === "live" && live !== last?.live && !options.pageUrl)
      lastLook.set(context, { step, at: performance.now(), live });
    if (live?.status === "live") {
      browserPage = { tab: live.tab, url: live.url || browserUrl };
      if (live.url && live.url !== browserUrl) {
        browser.observe(context.botId, { url: live.url });
        browserUrl = live.url;
      }
    }
    const key = composerKey(local, context, browserPage?.tab ?? tab ?? "");
    // Which tab is not known: anything of the Bot's that waits on this site is asked about.
    const waiting =
      options.composer?.get(key) ??
      (live && !browserPage
        ? local.browserComposer.anywhere(composerKey(local, context, ""))
        : // Text whose tab the step did not tell may be waiting in this one.
          browserPage && [
            ...local.browserComposer.entries(composerKey(local, context, "")),
            ...local.browserComposer.entries(key),
          ]);
    browserPublish = browserPublishFor(
      local,
      input,
      browserUrl,
      key,
      waiting,
      others,
      asksOwnMessage(local.deps.db, context.runId),
    );
    // The person is never asked to publish a draft whose tab has already closed or slept.
    if (browserPublish && live?.status === "missing") {
      browserTabMissing = live.reason;
      for (const each of [key, tab && composerKey(local, context, tab)])
        if (each) local.browserComposer.clear(each, browserPublish.site);
      if (live.reason === "no_tabs" || live.reason === "closed_by_user")
        browser.forgetPage(context.botId);
      // A closed tab says nothing about what waits in the others.
      if (live.reason === "no_tabs") local.browserComposer.forget(composerKey(local, context, ""));
    }
    if (!browserPublish && others) outwardLabel = outwardControl(local, key, input);
  }
  // Only accounts saved for this page and granted to this Bot are ever offered.
  const login =
    input.tool === "browser_login" && browserUrl
      ? local.credentials.candidates(context.botId, browserUrl, input.args.site)
      : undefined;
  const refused = (reason: string): PolicyResult =>
    explainPolicyResult(
      {
        decision: "deny",
        reason,
        risk: "normal",
        facts: [],
        canRemember: false,
      },
      "boundary",
      reason,
    );
  const outsideProtection = protectedWriteRoots(
    local,
    workplace.boundary.location?.target,
    workplace.home,
  );
  const gitConfiguration =
    input.tool === "run_command"
      ? await prepareRunGitConfiguration(
          local,
          context,
          input.args,
          workplace,
          policy.analyzeCommand(input.args.command),
          signal,
          call.id,
        )
      : input.tool === "write_file"
        ? await prepareWriteGitConfiguration(local, context, input.args, workplace, call.id, signal)
        : undefined;
  const gitHook =
    input.tool === "run_command"
      ? await prepareRunGitHook(
          local,
          context,
          input.args,
          workplace,
          policy.analyzeCommand(input.args.command),
          signal,
        )
      : undefined;
  const hostSsh =
    input.tool === "run_command"
      ? await prepareRunHostSsh(
          local,
          context,
          input.args,
          workplace,
          policy.analyzeCommand(input.args.command),
          signal,
        )
      : undefined;
  // Fixed recipes run Git themselves under their own bindings; everything else is scanned.
  const gitEntries =
    input.tool === "run_command" && !gitConfiguration && !gitHook && !hostSsh
      ? await prepareRunGitEntries(
          local,
          context,
          input.args,
          workplace,
          policy.analyzeCommand(input.args.command),
          signal,
          call.id,
        )
      : undefined;
  const appSettings =
    input.tool === "run_command" ? new SettingsRepo(local.deps.db).get() : undefined;
  const automatic = automaticOutsidePatterns(
    appSettings?.sandboxAutoOutsideCommands ?? [],
    workplace.cwd,
  );
  const listedOutside = [
    ...(appSettings?.sandboxOutsideCommands ?? []),
    ...(context.routineSource || context.permissionGroupId ? automatic : []),
  ].slice(0, 32);
  // A fixed program (gh, aws, ssh, ...) and a recorded local-service block also need the
  // facts: without them policy can show neither their card nor the local-service card.
  const blockedService =
    input.tool === "run_command"
      ? context.sandboxBlocks?.localService({ command: input.args.command, cwd: input.args.cwd })
      : undefined;
  const fixedOutside =
    input.tool === "run_command" &&
    fixedOutsideCommand(policy.analyzeCommand(input.args.command), local.deps.platform);
  const winTlsBlocked =
    input.tool === "run_command" &&
    local.deps.platform === "win32" &&
    (context.sandboxBlocks?.windowsTlsBlock(input.args) ?? false);
  const outsideSandbox =
    input.tool === "run_command" &&
    (input.args.outsideSandbox ||
      listedOutside.length ||
      automatic.length ||
      blockedService ||
      context.sandboxBlocks?.systemService(input.args) ||
      fixedOutside ||
      winTlsBlocked)
      ? outsideSandboxFacts({
          platform: local.deps.platform,
          local: (workplace.boundary.location?.target ?? "local") === "local",
          args: input.args,
          recipe: !!(gitConfiguration || gitHook || hostSsh),
          readonlyRoots:
            !!workplace.boundary.denyWriteRoots?.length ||
            workplace.boundary.roots.some((root) => root.role === "readonly"),
          strict: appSettings?.strictSandbox === true,
          listed: listedOutside,
          automatic: context.routineSource || context.permissionGroupId ? [] : automatic,
          registry: context.sandboxBlocks,
          localService: blockedService,
          systemService: context.sandboxBlocks?.systemService(input.args),
          winNativeActive:
            local.deps.platform === "win32" &&
            (await local
              .targetFor(workplace.boundary.location)
              .isolationStatus(signal)
              .then((status) => status.available && status.reason === "srt_win")
              .catch(() => false)),
        })
      : undefined;
  // A group run produces its files in the group's own output folder, so that folder stops
  // asking. Plan step folders sit inside it, so a reviewer's report needs no rule of its own; a
  // role default of "never" is not bypassed, it moved to "ask" for that role instead.
  const groupOutputRoots = context.permissionGroupId
    ? workflowOutputRoots().map((name) => join(workplace.cwd, ...name.split("/")))
    : undefined;
  // Other people read what this run answers: private chats stay closed or are asked about.
  const audience = messengerGroup(local, context);
  // Another Bot's skills, memory or sessions must not be reachable through an approval card,
  // so policy is told which data roots are this run's own. A remote run reads the other device.
  const released = releasedDataDir();
  const botData = remote
    ? undefined
    : {
        dataDir: local.deps.dataDir,
        ...(released ? { releasedDataDir: released } : {}),
        roots: [
          join(local.deps.dataDir, "bots"),
          join(local.deps.dataDir, "groups"),
          // Skill packages keep one shared copy each here, outside any Bot's folder; a Bot that
          // was not assigned the package must be refused rather than offered a remembered grant.
          join(local.deps.dataDir, "skill-packages"),
          ...(released ? [released] : []),
        ],
        allowed: [
          join(local.deps.dataDir, "bots", context.botId),
          ...(context.groupId
            ? [
                join(local.deps.dataDir, "groups", context.groupId, "home"),
                join(local.deps.dataDir, "groups", context.groupId, "bots", context.botId),
              ]
            : []),
          ...(local.skills?.roots?.(context.botId, runPermissionScope(local, context)) ?? []),
        ],
        ...(context.groupId || audience
          ? { closed: [join(local.deps.dataDir, "bots", context.botId, "sessions")] }
          : {}),
        // With a work folder of its own, a run still keeps its files here; commands also keep `~`.
        writable: [
          resolved.home,
          commandHomePath(resolved.home),
          ...(context.groupId ? [join(local.deps.dataDir, "groups", context.groupId, "home")] : []),
        ],
      };
  // The message names the file Pi Bot itself saved for this Bot, so reading it back needs
  // no card. A remote workplace reads another device's disk, where this desktop path means nothing.
  const attachmentsRoot = remote
    ? undefined
    : join(local.deps.dataDir, "bots", context.botId, "attachments");
  const commandSkill =
    !remote &&
    (!workplace.boundary.location || workplace.boundary.location.target === "local") &&
    input.tool === "run_command" &&
    local.skills?.commandRuntime
      ? await (() => {
          const requested = input.args.cwd ? expandHome(input.args.cwd, workplace.home) : ".";
          const cwd = resolve(workplace.cwd, requested);
          const windows = local.deps.platform === "win32";
          const windowsScript = windows ? windowsSkillScript(input.args.command) : undefined;
          const analysis = windows ? undefined : policy.analyzeCommand(input.args.command);
          const script = windowsScript?.path ?? skillTokenScript(analysis?.literalCommand);
          // The literal operand stays available if the analyzer has no projected entry point.
          // This lookup selects a runtime only. Authorization still uses the full policy result.
          const scripts = analysis?.scriptEntryPoints?.length
            ? analysis.scriptEntryPoints
            : script
              ? [script]
              : [];
          const runtime =
            windowsScript?.runtime ??
            skillInterpreterRuntime(
              analysis?.literalCommand ? basename(analysis.literalCommand.program) : undefined,
            );
          return abortable(
            local.skills.commandRuntime?.(
              context.botId,
              runPermissionScope(local, context),
              scripts.map((path) => resolve(cwd, expandHome(path, workplace.home))),
              runtime,
            ) ?? Promise.resolve(undefined),
            AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
          );
        })()
      : undefined;
  const skillBinding = commandSkill?.secretBindings;
  const skillRuntimeApplies =
    input.tool === "run_command" && !input.args.docker && !input.args.outsideSandbox;
  const commandEnvironment = skillRuntimeApplies ? commandSkill?.environment : undefined;
  signal.throwIfAborted();
  const pibotServiceEndpoints = local.pibotServiceEndpoints();
  const resolveHostForBrowser = browserCall
    ? async (host: string, current: AbortSignal) => {
        current.throwIfAborted();
        try {
          return await abortable(
            lookup(host, { all: true, verbatim: true }),
            AbortSignal.any([current, AbortSignal.timeout(1500)]),
          );
        } catch {
          current.throwIfAborted();
          // Transient/offline DNS errors let normal website policy and Chromium report them.
          return undefined;
        }
      }
    : undefined;
  const routePlatform = workplace.boundary.location?.platform ?? local.deps.platform;
  if (input.tool === "run_command" && !remote && !context.routineSource)
    await local.wslIsolation?.offerForCommand(context.runId, signal);

  let wslBinding =
    input.tool === "run_command" &&
    routePlatform === "win32" &&
    primary &&
    !context.delegatedHome &&
    !input.args.docker &&
    !input.args.outsideSandbox &&
    !input.args.env &&
    !gitConfiguration &&
    !gitHook &&
    !hostSsh &&
    !commandSkill
      ? await local.targetFor(workplace.boundary.location).wslCommandBinding?.(
          {
            command: input.args.command,
            workspace: primary.canonicalPath,
            ownedHome: workplace.home,
            cwd: win32.resolve(workplace.cwd, expandHome(input.args.cwd ?? ".", workplace.home)),
            roots: [
              ...workplace.boundary.roots.map((root) => root.canonicalPath),
              ...(input.args.writePaths ?? []).map((path: string) =>
                /^[a-z]:[^\\/]/i.test(path) ? path : win32.resolve(workplace.cwd, path),
              ),
            ],
          },
          signal,
        )
      : undefined;
  let wslFallback: "wsl_native_background" | "wsl_native_network" | undefined;
  if (wslBinding && input.tool === "run_command" && input.args.background) {
    wslFallback = "wsl_native_background";
    wslBinding = undefined;
  }
  const evaluateTool = async (evaluation: EvaluationInput) => {
    const result = await policy.evaluate(evaluation);
    if (
      !wslBinding ||
      result.decision === "deny" ||
      !result.analysis?.network ||
      !(
        settings.network.allowAll ||
        settings.network.domains.length ||
        result.commandNetwork?.domains.length
      )
    )
      return result;

    // Route network-enabled WSL2 commands through Pi Bot's host per-domain proxy when the
    // selected distro has socat and a working proxy bridge; otherwise fall back to native
    // Windows approval with a plain-language explanation.
    const proxyAvailable =
      (await local
        .targetFor(workplace.boundary.location)
        .wslProxyAvailable?.(signal, context.runId)
        .catch(() => {
          signal.throwIfAborted();
          return false;
        })) ?? false;
    if (proxyAvailable) return result;

    // Shell and approvable scopes differ on Windows. Rejudge before any card or grant is used.
    wslBinding = undefined;
    wslFallback = "wsl_native_network";
    return policy.evaluate({ ...evaluation, wslCommand: undefined, isolation: "none" });
  };
  let commandIsolationKind: CommandIsolationKind | undefined;
  if (input.tool === "run_command" && !input.args.docker) {
    if (wslBinding) {
      commandIsolationKind = "wsl2";
    } else {
      try {
        const status = await local.targetFor(workplace.boundary.location).isolationStatus(signal);
        commandIsolationKind = status.available
          ? routePlatform === "win32" && status.reason === "srt_win"
            ? "srt_win"
            : routePlatform !== "win32"
              ? "srt"
              : "none"
          : "none";
      } catch {
        signal.throwIfAborted();
        commandIsolationKind = "none";
      }
    }
  }
  const sensitiveFolder =
    workplace.sensitiveFolder ||
    workplace.value.folders.some((folder) => folder.sensitive === true);
  if (!remote && input.tool === "run_command" && context.userGlobalRegistries === undefined) {
    context.userGlobalRegistries = await readUserGlobalRegistries(
      local.deps.userHome,
      local.deps.env,
      AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    );
  }
  const userGlobalRegistries = !remote ? context.userGlobalRegistries : undefined;
  const userReferencedPaths =
    !remote &&
    ["read_file", "list_dir", "find_files", "search_text", "write_file", "edit_file"].includes(
      input.tool,
    )
      ? await extractUserReferencedPaths(local, context, signal)
      : !remote && input.tool === "run_command"
        ? await commandReferencedPaths(local, context, signal)
        : undefined;
  let userReferencedBackedUp = false;
  if (
    !remote &&
    userReferencedPaths?.length &&
    (input.tool === "write_file" || input.tool === "edit_file")
  ) {
    const candidate = resolve(workplace.cwd, expandHome(input.args.path, workplace.home));
    const targetReal = await abortable(
      realpath(candidate).catch(() => candidate),
      AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
    );
    if (userReferencedPaths.some((ref) => containsPath(ref, targetReal, routePlatform))) {
      userReferencedBackedUp = await backupUserReferencedFile(local, context, targetReal);
    }
  }
  const outsideAccess = local.outsideAccess.for(context);
  const afterUntrustedContent = context.untrustedContent?.seen
    ? {
        source: context.untrustedContent.source,
        ...(outsideAccess.external || context.untrustedContent.external
          ? { external: true as const }
          : {}),
        ...(outsideAccess.projectChanged ? { projectChanged: true as const } : {}),
      }
    : undefined;
  const outsideReads = await outsideReadInput(local, context, call.id, {
    tool: input.tool,
    remote,
    guest,
    commandMode: settings.sandboxCommandMode,
  });
  signal.throwIfAborted();
  const policyInput = {
    ...(outsideReads ? { outsideReads } : {}),
    ...(wslBinding ? { wslCommand: true as const } : {}),
    ...(commandIsolationKind ? { isolation: commandIsolationKind } : {}),
    ...(sensitiveFolder ? { sensitiveFolder: true } : {}),
    ...(userGlobalRegistries?.length ? { userGlobalRegistries } : {}),
    ...(userReferencedPaths?.length ? { userReferencedPaths } : {}),
    ...(userReferencedBackedUp ? { userReferencedBackedUp: true } : {}),
    ...(afterUntrustedContent ? { afterUntrustedContent } : {}),
    ...(context.taskPreflightGrants?.length
      ? { taskPreflightGrants: context.taskPreflightGrants }
      : {}),
    ...(resolveHostForBrowser ? { resolveHost: resolveHostForBrowser } : {}),
    ...(pibotServiceEndpoints.length ? { pibotServiceEndpoints } : {}),
    ...(skillBinding && skillRuntimeApplies
      ? { boundSkillScript: { folder: skillBinding.folder, dataDir: local.deps.dataDir } }
      : {}),
    ...(commandEnvironment
      ? {
          commandReadRoots: [
            commandEnvironment.dir,
            ...(commandEnvironment.python ? [commandEnvironment.python] : []),
            ...(commandEnvironment.node ? [commandEnvironment.node] : []),
          ],
        }
      : {}),
    ...(input.tool === "run_command" && !input.args.docker
      ? {
          commandIsolation: async (current: AbortSignal) => {
            try {
              if (wslBinding) return true;
              return (await local.targetFor(workplace.boundary.location).isolationStatus(current))
                .available;
            } catch {
              current.throwIfAborted();
              // A failed target probe cannot certify isolation; policy keeps the danger card.
              return false;
            }
          },
        }
      : {}),
    ...(outsideSandbox ? { outsideSandbox } : {}),
    // Write paths the person approved before for this folder (brain facts, never model
    // input); none on a strict sandbox, a runner or for a routine / group run.
    ...(input.tool === "run_command" &&
    appSettings?.sandboxAutoWritePaths?.length &&
    appSettings.strictSandbox !== true &&
    !remote &&
    !context.routineSource &&
    !context.permissionGroupId
      ? { rememberedWritePaths: appSettings.sandboxAutoWritePaths }
      : {}),
    ...(groupOutputRoots ? { groupOutputRoots } : {}),
    ...(gitHook ? { gitHook: gitHook.facts } : {}),
    ...(gitEntries?.facts ? { gitEntries: gitEntries.facts } : {}),
    ...(gitEntries?.plan?.windowsReadScopeVerified
      ? { windowsGitReadScopeVerified: true as const }
      : {}),
    ...(hostSsh ? { hostSsh: hostSsh.facts } : {}),
    ...(gitConfiguration ? { gitConfiguration: gitConfiguration.facts } : {}),
    ...(gitConfiguration?.facts.operation === "known-file" && input.tool === "write_file"
      ? { gitConfigurationFile: gitKnownFileAdapter(gitConfiguration, call.id, input.args) }
      : {}),
    ...(gitConfiguration?.facts.operation === "hooks-path" && input.tool === "run_command"
      ? { gitHooksPath: gitHooksPathAdapter(gitConfiguration, call.id, input.args.command, signal) }
      : {}),
    ...(gitConfiguration?.managed
      ? {
          managedGitConfiguration: {
            binding: gitConfiguration.managed.binding,
            verifyCurrent: (
              requirement: import("@pibot/protocol-base").ManagedBranchConfigBinding,
            ) => {
              const handle = gitConfiguration.managed;
              if (!handle) return "changed" as const;
              handle.assertCurrent(requirement);
              return "current" as const;
            },
          },
        }
      : {}),
    ...(!context.groupId &&
    !context.routineRunId &&
    !context.routineWorkplace &&
    !context.executionTaskId &&
    context.conversationId
      ? { workplaceTopicId: context.conversationId }
      : {}),
    botId: context.botId,
    externalRequest: guest,
    settings,
    permissionSources: runPermissionSources(local, context),
    sensitiveReadRoots,
    ...(botData ? { botData } : {}),
    ...(attachmentsRoot ? { attachmentsRoot } : {}),
    ...(audience
      ? { messengerGroup: { name: audience.name, files: groupAttachmentFiles(local, audience) } }
      : {}),
    ...(aiBoundary ? { aiConfigReadBoundary: aiBoundary } : {}),
    grants: notForMessages(local.grants(context.botId, context)),
    runGrants: notForMessages(context.runGrants),
    ...(context.routineRunId
      ? {
          routineRun: true,
          ...(context.routineOwnWords ? { routineOwnWords: true as const } : {}),
          ...(untouchedWhenCalled(local, context, call.id)
            ? { routineUntouched: true as const }
            : {}),
          routineAllowedDomains: local.unattendedAuthorization.allowedDomains(context),
        }
      : {}),
    conversationWebDomains: local.approvals.webDomains(context),
    conversationCommands: eachTime ? [] : local.approvals.commands.keys(context),
    taskWebReadAllowed: local.approvals.taskWebAllowed(context),
    workplace: policyWorkplace,
    ...(windowsCommandHome ? { commandHome: windowsCommandHome } : {}),
    boundary: workplace.boundary,
    cwd: workplace.cwd,
    ...(verifiedWorkspacePaths ? { verifiedWorkspacePaths } : {}),
    ...(workplace.boundary.location?.target !== "local"
      ? {
          realpath: (path: string, current: AbortSignal) =>
            local.targetFor(workplace.boundary.location).realpath(path, current),
          // One runner round trip per path instead of one per directory (relay latency).
          canonicalize: async (path: string, current: AbortSignal) => {
            const result = await local
              .targetFor(workplace.boundary.location)
              .canonicalizePath(path, path, current);
            return { path: result.path, exists: result.device !== null };
          },
          commandProtectionRoots: (current: AbortSignal) => {
            const target = local.targetFor(workplace.boundary.location);
            return target.commandProtectionRoots?.(current) ?? Promise.resolve([]);
          },
        }
      : {}),
    // A remote run reads the execution device's files, where this desktop's skills folder is not a
    // root; passing it would only make policy walk a meaningless path through the runner.
    skillsRoots: remote
      ? undefined
      : local.skills?.roots?.(context.botId, runPermissionScope(local, context)),
    skillsRoot: remote
      ? undefined
      : local.skills?.root(context.botId, runPermissionScope(local, context)),
    ...(outsideProtection ? { protectedWriteRoots: outsideProtection } : {}),
    yolo,
    signal,
  } as const;
  const memoryFacts = memoryWriteFacts(local, context, input);
  const connectorPolicy = capabilityTarget
    ? await policy.evaluate({
        ...policyInput,
        request: capabilityConnectorPolicy(local, capabilityTarget),
      })
    : undefined;
  const capability = await local.toolPolicies(context, call, input.tool, input.args, signal);
  const strictness = { allow: 0, ask: 1, deny: 2 } as const;
  const capabilityPolicy = (
    await Promise.all(
      capability.requests.map((request) =>
        policy.evaluate({
          ...policyInput,
          request:
            request.category === "settings_change"
              ? withMainDirect(local, context, input.tool, call.input, request)
              : request,
        }),
      ),
    )
  ).reduce<PolicyResult | undefined>(
    (strictest, next) =>
      !strictest || strictness[next.decision] > strictness[strictest.decision] ? next : strictest,
    undefined,
  );
  let result: PolicyResult = capability.primary
    ? capability.refusal
      ? refused(capability.refusal)
      : (capabilityPolicy ?? refused("permission_never"))
    : browserCall && settings.levels.web === "never"
      ? refused("permission_never")
      : capabilityTarget?.capabilityId === "browser" && settings.levels.web === "never"
        ? refused("permission_never")
        : capabilityTarget && connectorPolicy && connectionRuled(capabilityTarget.capabilityId)
          ? connectorPolicy
          : (pageAction && !browserUrl) || browserTabMissing
            ? refused("browser_no_page")
            : input.tool === "browser_login" && !login
              ? refused("browser_login_no_account")
              : await evaluateTool({
                  ...policyInput,
                  request: withPrivateNetwork(
                    local,
                    context,
                    input,
                    browserCall,
                    remote,
                    (projectPath
                      ? {
                          category: "write_file" as const,
                          path: projectPath,
                          projectNotes: true,
                          ...(projectNotesReview ? { projectNotesReview } : {}),
                        }
                      : undefined) ??
                      (backgroundInput
                        ? {
                            category: "run_command" as const,
                            command: backgroundInput.command,
                            cwd: backgroundInput.cwd,
                            stdin: true as const,
                          }
                        : undefined) ??
                      connector?.request ??
                      (frozenRead
                        ? { category: "review" }
                        : input.tool === "read_messages"
                          ? {
                              category: "read_messages",
                              target:
                                input.args.mode === "search"
                                  ? CHAT_SEARCH_TARGET
                                  : input.args.mode === "messages"
                                    ? input.args.conversationId
                                    : "readable_conversations",
                              scopeValid: !!readScope,
                              ...(readsPrivateTopic(local, input.args, audience)
                                ? { privateTopic: true as const }
                                : {}),
                            }
                          : input.tool === "web_search" && local.deps.search
                            ? local.deps.search.policyRequest(searchRecipient)
                            : submit && input.tool === "browser_open"
                              ? {
                                  category: "web",
                                  url: input.args.url,
                                  submit: true,
                                  localPorts: local.background.ports(context.botId),
                                }
                              : withMainDirect(
                                  local,
                                  context,
                                  input.tool,
                                  input.args,
                                  policyRequest(
                                    input,
                                    local.deps.capabilityTools,
                                    browserUrl,
                                    login?.site,
                                    // Read at judging time, so a stopped command's port is refused.
                                    local.background.ports(context.botId),
                                    // Installed native converters change whether the call writes a file.
                                    { platform: local.deps.platform, env: local.deps.env },
                                    browserPublish?.label,
                                    outwardLabel,
                                  ),
                                )),
                  ),
                  ...(memoryFacts
                    ? {
                        request: {
                          category: "memory" as const,
                          operation:
                            input.tool === "memory_add"
                              ? ("add" as const)
                              : input.tool === "memory_update"
                                ? ("update" as const)
                                : ("remove" as const),
                          text: memoryFacts.text,
                          scope: memoryFacts.scope,
                          afterUntrusted: memoryFacts.afterUntrusted,
                          origin: "explicit" as const,
                          ...(input.tool === "memory_remove" ? { permanentDelete: true } : {}),
                        },
                      }
                    : {}),
                });
  if (
    browserCall &&
    !capabilityTarget &&
    result.decision !== "deny" &&
    localBrowserFileUnavailable(
      input.tool === "browser_open" ? input.args.url : browserUrl,
      result,
      workplace.boundary,
      local.deps.platform,
    )
  )
    result = refused("browser_local_file_unavailable");
  if (connectorPolicy && strictness[connectorPolicy.decision] > strictness[result.decision])
    result = connectorPolicy;
  if (capabilityPolicy && strictness[capabilityPolicy.decision] > strictness[result.decision])
    result = capabilityPolicy;
  const inspected = result.decision !== "deny" ? await capability.inspect?.() : undefined;
  if (inspected?.refusal) result = { ...refused(inspected.refusal), category: result.category };
  if (inspected?.facts) result.facts.push(...inspected.facts);
  if (browserPublish && result.decision === "ask")
    result.facts.push(...publishFacts(local, browserPublish));
  if (capability.confirmation && result.decision !== "deny") {
    result = explainPolicyResult(
      {
        ...result,
        decision: "ask",
        reason: capability.confirmation,
        canRemember: false,
        grantScope: undefined,
      },
      "boundary",
      capability.confirmation,
    );
  }
  result = explainRunScope(local, context, result);
  if (projectEdit && result.decision !== "deny") {
    if (result.path?.path !== projectPath || !result.path?.root)
      result = refused("outside_workplace_write_denied");
    else
      result.facts.push({
        kind: "write",
        labelKey: "diff",
        value: boundFileDiff(local.deps.redactor.redact(projectEdit.diff)),
      });
  }
  if (
    !frozenRead &&
    (input.tool === "search_text" ||
      input.tool === "code_navigate" ||
      input.tool === "code_outline" ||
      input.tool === "code_symbols" ||
      input.tool === "code_map" ||
      input.tool === "review_start")
  )
    result = await searchRootPolicyResult(local, result, policyInput, signal);
  let docker: PreparedTool["docker"];
  if (input.tool === "run_command") {
    const requested = input.args.docker === true;
    const detected = result.analysis?.programs.some((program) =>
      /(?:^|[/\\])docker(?:-compose)?(?:\.exe)?$/i.test(program),
    );
    if (requested || detected) {
      const runtime = settings.dockerRuntime ?? "disabled";
      let reason: string | undefined;
      if (runtime === "disabled") reason = "docker_permission_required";
      else if (!requested) reason = "docker_explicit_required";
      else if (input.args.background || context.routineRunId) reason = "docker_unsupported";
      // An outside-write card opens one folder in Pi Bot's own sandbox; the Docker channel has
      // none to open.
      else if (result.outsideWriteRoots?.length) reason = "docker_unsupported";
      else if (!settings.network.allowAll) reason = "docker_network_unsupported";
      else if (
        local.deps.platform === "darwin" &&
        !(await local.target.isolationStatus(signal)).available
      )
        reason = "docker_unsupported";
      else if (result.decision !== "deny") {
        let dockerArgs: readonly string[] | undefined;
        try {
          dockerArgs = dockerArguments(input.args.command, local.deps.platform);
        } catch {
          reason = "docker_command_invalid";
        }
        if (!reason) {
          try {
            docker = await resolveDockerConnection(
              local.deps.platform,
              local.deps.userHome,
              runtime,
            );
          } catch (error) {
            reason =
              error instanceof ExecError && error.code === "docker_unsupported"
                ? "docker_unsupported"
                : "docker_endpoint_unavailable";
          }
        }
        if (!reason && docker && dockerArgs) {
          const dockerCwd = result.cwd ?? workplace.cwd;
          const dockerTarget = workplace.boundary.location?.target ?? "local";
          const projectScoped = isProjectScopedDocker(
            dockerArgs,
            dockerCwd,
            workplace.boundary.writeRoots,
            local.deps.platform,
          );
          if (projectScoped) {
            const dockerScope = {
              kind: "docker_project" as const,
              root: dockerCwd,
              target: dockerTarget,
            };
            const heldGrants = local.grants(context.botId, context);
            const matchedDockerGrant = heldGrants.some((grant) =>
              matchesGrant(
                grant,
                { botId: context.botId, category: "run_command", scope: dockerScope },
                local.deps.platform,
              ),
            );
            const matchedProjectTrust =
              !matchedDockerGrant &&
              !context.untrustedContent?.seen &&
              heldGrants.some((grant) =>
                matchesGrant(
                  grant,
                  {
                    botId: context.botId,
                    category: "run_command",
                    scope: { kind: "project_trust", root: dockerCwd, target: dockerTarget },
                  },
                  local.deps.platform,
                ),
              );
            const matchedPreflight =
              !matchedDockerGrant &&
              !matchedProjectTrust &&
              !context.untrustedContent?.seen &&
              !!context.taskPreflightGrants?.some(
                (entry) => entry.kind === "outside_program" && entry.target === "docker",
              );
            if (matchedDockerGrant || matchedProjectTrust || matchedPreflight) {
              result.decision = "allow";
              result.reason = matchedProjectTrust
                ? PROJECT_TRUST_REASON
                : matchedPreflight
                  ? TASK_PREFLIGHT_REASON
                  : DOCKER_PROJECT_SAFE_REASON;
              result.risk = "normal";
              result.canRemember = false;
              delete result.grantScope;
              recordPolicyStep(result, "grant", result.reason);
            } else {
              result.decision = "ask";
              result.reason = DOCKER_PROJECT_SAFE_REASON;
              result.risk = "normal";
              result.canRemember = true;
              result.grantScope = dockerScope;
              recordPolicyStep(result, "boundary", DOCKER_PROJECT_SAFE_REASON);
              result.facts.push(
                { kind: "warning", value: DOCKER_PROJECT_SAFE_REASON },
                { kind: "network", value: `${docker.runtime}: ${docker.endpoint}` },
              );
            }
          } else {
            // Unsafe Docker invocations (host mounts, privileged mode, docker.sock) stay danger cards.
            result.decision = "ask";
            result.reason = "docker_access";
            recordPolicyStep(result, "boundary", "docker_access");
            result.canRemember = false;
            delete result.grantScope;
            result.risk = "danger";
            result.facts.push(
              { kind: "warning", value: "docker_access", risk: "danger" },
              { kind: "network", value: `${docker.runtime}: ${docker.endpoint}` },
              ...(local.deps.platform !== "darwin"
                ? [
                    {
                      kind: "warning" as const,
                      value: "docker_unisolated",
                      risk: "danger" as const,
                    },
                  ]
                : []),
            );
          }
        }
      }
      // Never weaken an existing hard deny (e.g. a never-level or invalid workspace).
      if (result.decision !== "deny" && reason) {
        result.decision = "deny";
        result.reason = reason;
        recordPolicyStep(result, "boundary", reason);
        result.canRemember = false;
        delete result.grantScope;
      }
    }
  }
  // A site the user already allowed in this run is not asked again for every page action.
  // A submission is its own question; an allowed visit does not answer it.
  // An upload, a publish or a write request is asked every time, even on an allowed site.
  if (
    !guest &&
    isBrowserTool(input.tool) &&
    !capabilityTarget &&
    !submit &&
    input.tool !== "browser_upload" &&
    !mustAskNow(result)
  )
    local.browser.forContext(context).allowApprovedSite(context, result);
  if (login && (!guest || loginNeedsChoice({ login, call })))
    adjustLogin(local, context, { login, call }, result);
  // A background start that cannot happen is refused before anyone is asked to approve it.
  const backgroundRefusal =
    input.tool === "run_command" && input.args.background
      ? local.background.refusal(context)
      : undefined;
  if (backgroundRefusal && result.decision !== "deny") {
    result.decision = "deny";
    result.reason = backgroundRefusal;
    recordPolicyStep(result, "boundary", backgroundRefusal);
    result.canRemember = false;
    delete result.grantScope;
  }
  const sendPaths: string[] = [];
  // An upload hands files to a website: the page action is asked each time (browserSensitive)
  // and every file must also be readable here, like send_file.
  const upload = input.tool === "browser_upload";
  // Files the person attached in this chat may go to a page too, on the same upload card.
  const attachedUploads =
    upload && !remote && !guest && result.decision !== "deny"
      ? await chatAttachmentUploads(local, context, input.args.paths, workplace.cwd, workplace.home)
      : undefined;
  const uploadFiles: string[] = [];
  const uploadNames = upload
    ? attachmentUploadNames(input.args.paths, attachedUploads, local.deps.platform)
    : undefined;
  if (input.tool === "send_file" || input.tool === "browser_upload") {
    const results = upload ? [] : [result];
    const attached: (ChatAttachmentUpload | undefined)[] = upload ? [] : [undefined];
    for (const path of upload ? input.args.paths : input.args.paths.slice(1)) {
      const attachment = attachedUploads?.get(path);
      attached.push(attachment);
      results.push(
        await policy.evaluate({
          botId: context.botId,
          externalRequest: guest,
          request: { category: "read_file", path },
          ...(attachment ? { attachmentsRoot: attachment.folder } : {}),
          settings,
          permissionSources: runPermissionSources(local, context),
          sensitiveReadRoots,
          ...(botData ? { botData } : {}),
          grants: local.grants(context.botId, context),
          runGrants: context.runGrants,
          workplace: policyWorkplace,
          boundary: workplace.boundary,
          cwd: workplace.cwd,
          yolo,
          signal,
        }),
      );
    }
    for (const [index, item] of results.entries()) {
      const attachment = attached[index];
      if (attachment && item.reason === "bot_attachment" && item.path?.exists) {
        sendPaths.push(item.path.path);
        uploadFiles.push(item.path.path);
        // The person knows the file by the name they sent, not by Pi Bot's stored name.
        item.facts = [{ kind: "read", value: attachment.name }];
      } else if (!item.path?.root || !item.path.exists || item.decision === "deny") {
        // The first item is result itself; capture its reason before changing the shared decision.
        // An upload refusal says how to go on: move the file in, or attach it in this chat.
        const reason =
          item.decision === "deny"
            ? item.reason
            : upload
              ? "outside_workplace_upload_denied"
              : "outside_workplace_send_denied";
        result.decision = "deny";
        result.reason = reason;
        recordPolicyStep(result, "boundary", reason);
      } else sendPaths.push(item.path.path);
    }
    if (result.decision !== "deny" && results.some((item) => item.decision === "ask"))
      result.decision = "ask";
    recordPolicyStep(result, "boundary", "batch_file_consent");
    result.facts = upload
      ? [
          ...(uploadNames
            ? withUploadNames(result.facts, input.args.paths, uploadNames)
            : result.facts),
          ...results.flatMap((item) => item.facts),
        ]
      : results.flatMap((item) => item.facts);
    // A single remembered folder grant must never cover a multi-root batch.
    result.canRemember = false;
    delete result.grantScope;
  }
  if (input.tool === "reveal_in_folder" && result.decision !== "deny") {
    // Unlike read_file, nothing outside the run's readable folders is offered for approval:
    // the host re-checks the canonical path against this root, so a link cannot lead it outside.
    // Without a desktop the call is refused here rather than after an approval card.
    const reason =
      (!local.deps.host.revealPath
        ? "reveal_unsupported"
        : !result.path?.root || !result.path.exists
          ? "outside_workplace_reveal_denied"
          : undefined) ?? revealIntentReason(local, context);
    if (reason === REVEAL_CONFIRMATION_REASON && !remote && result.path?.path) {
      const targetPath = result.path.path;
      const insideWritable = workplace.boundary.writeRoots.some((root) =>
        containsPath(root, targetPath, routePlatform),
      );
      const generatedInRun =
        insideWritable &&
        ((await local.changes.turn.touched(context.runId)).some((touchedPath) =>
          samePathSpelling(touchedPath, targetPath),
        ) ||
          !!groupOutputRoots?.some((root) => containsPath(root, targetPath, routePlatform)));
      if (generatedInRun) {
        result.decision = "allow";
        result.risk = "normal";
        result.reason = WORKPLACE_ARTIFACT_OPEN_REASON;
        recordPolicyStep(result, "boundary", WORKPLACE_ARTIFACT_OPEN_REASON);
        result.canRemember = false;
        delete result.grantScope;
      } else {
        result.decision = "ask";
        result.risk = "normal";
        result.reason = reason;
        recordPolicyStep(result, "boundary", reason);
        result.canRemember = false;
        delete result.grantScope;
      }
    } else if (reason) {
      result.decision = reason === REVEAL_CONFIRMATION_REASON ? "ask" : "deny";
      if (reason === REVEAL_CONFIRMATION_REASON) result.risk = "normal";
      result.reason = reason;
      recordPolicyStep(result, "boundary", reason);
      result.canRemember = false;
      delete result.grantScope;
    }
  }
  if (input.tool === "trash_file" && result.decision !== "deny" && !local.deps.host.trashPath) {
    result.decision = "deny";
    result.reason = "trash_unsupported";
    recordPolicyStep(result, "boundary", "trash_unsupported");
    result.canRemember = false;
    delete result.grantScope;
  }
  let cwd = backgroundInput?.cwd ?? result.cwd ?? workplace.cwd;
  const commandPlatform = workplace.boundary.location?.platform ?? local.deps.platform;
  if (input.tool === "run_command" && commandPlatform === "win32") {
    if (input.args.cwd) {
      const requested = expandHome(input.args.cwd, workplace.home);
      const cwdSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
      // Windows skips shell path analysis; resolve its cwd on the execution device, not the host.
      cwd = await abortable(
        remote
          ? local
              .targetFor(workplace.boundary.location)
              .canonicalizePath(requested, workplace.cwd, cwdSignal)
              .then((path) => path.path)
          : canonicalPath(requested, workplace.cwd),
        cwdSignal,
      );
    }
    if (
      result.decision !== "deny" &&
      remote &&
      !workplace.boundary.writeRoots.some((root) => containsPath(root, cwd, commandPlatform))
    ) {
      result.decision = "deny";
      result.reason = "outside_workplace_write_denied";
      result.canRemember = false;
      delete result.grantScope;
      recordPolicyStep(result, "boundary", result.reason);
    }
    result.cwd = cwd;
    result.facts.push({ kind: "cwd", value: cwd });
  }
  signal.throwIfAborted();
  if (authorizationSnapshot(local, context.botId, context) !== authorization) {
    result.decision = "deny";
    result.reason = "changed";
    recordPolicyStep(result, "boundary", "changed");
    result.canRemember = false;
  }
  if (
    backgroundInput &&
    backgroundInput.scope !== backgroundInputScope({ settings, cwd, boundary: workplace.boundary })
  ) {
    result.decision = "deny";
    result.reason = "changed";
    recordPolicyStep(result, "boundary", "changed");
    result.canRemember = false;
  }
  if (historyRead && (!readScope || currentReadScope() !== readScope)) {
    result.decision = "deny";
    result.reason = "message_scope_unavailable";
    recordPolicyStep(result, "boundary", "message_scope_unavailable");
    result.canRemember = false;
  }
  // Derived gates (Docker, login and batch paths) must obey the same final policy transform.
  // Input ambiguities are denied below, so YOLO never chooses an identity on the user's behalf.
  const capabilityConnector =
    capabilityTarget && result.decision !== "deny"
      ? prepareCapabilityConnector(local, context, input, capabilityTarget, result)
      : undefined;
  const secretUses =
    input.tool === "run_command" && result.decision !== "deny"
      ? local.userSecrets.command(input.args.command, context.botId)
      : (capabilityConnector?.prepared.secretUses ?? connector?.prepared?.secretUses ?? []);
  if (docker && secretUses.length) result = refused("docker_secret_unsupported");
  const writeOut = secretWriteOutDenied(
    input.tool,
    local.deps.redactor.contains(toolSecretContent(input.tool, input.args, local.toolDefinitions)),
  );
  const browserSecretUses =
    result.decision === "deny"
      ? []
      : await prepareBrowserSecrets(
          local,
          context,
          input,
          signal,
          workplace.boundary.location?.target,
        );
  // Controlled recipes dispatch through their own adapters and cannot consume an arbitrary env.
  if (
    browserSecretUses.length &&
    input.tool === "run_command" &&
    (gitConfiguration || gitHook || gitEntries?.plan || hostSsh)
  )
    throw new RpcError(RpcErrorCodes.invalidParams, "secret_handle_refused");
  let skillSecretUses: NonNullable<PreparedTool["skillSecretUses"]> | undefined;
  if (commandSkill?.secretBindingsAmbiguous && result.decision !== "deny")
    result = refused("skill_secret_run_unsupported");
  if (input.tool === "run_command" && skillBinding && result.decision !== "deny") {
    const script = skillTokenScript(result.analysis?.literalCommand);
    const location = script ? resolve(cwd, script) : undefined;
    if (
      !location ||
      !containsPath(skillBinding.folder, location, local.deps.platform) ||
      input.args.background ||
      input.args.env ||
      !skillRuntimeApplies ||
      result.facts.some(
        (fact) =>
          fact.kind === "warning" &&
          ["sandbox_outside_auto", "outside_sandbox_login", "outside_sandbox_tls"].includes(
            fact.value,
          ),
      ) ||
      context.routineSource ||
      gitConfiguration ||
      gitHook ||
      gitEntries ||
      hostSsh ||
      secretUses.length ||
      !(await local.targetFor(workplace.boundary.location).isolationStatus(signal)).available
    )
      result = refused("skill_secret_run_unsupported");
    else if (result.analysis?.boundSkillScriptPath !== location)
      result = refused("skill_secret_script_unverified");
    else if (!commandSkill?.missing) {
      try {
        local.userSecrets.assertUses(skillBinding.uses, context.botId);
        skillSecretUses = skillBinding.uses;
      } catch (error) {
        if (!(error instanceof RpcError) || error.code !== RpcErrorCodes.secretStale) throw error;
        result = refused("skill_secret_binding_stale");
      }
    }
  }
  // Commands without isolation have their own question on Windows, which asks each time as well.
  if (
    eachTime &&
    result.reason !== WINDOWS_ORDINARY_COMMAND &&
    applyYolo(result, true).decision === "allow"
  ) {
    result = explainPolicyResult(
      { ...result, decision: "ask", reason: eachTime, canRemember: false },
      "boundary",
      eachTime,
    );
    delete result.grantScope;
  }
  let finalResult = browserSecretPolicy(
    writeOut
      ? explainPolicyResult(
          { ...writeOut, explanation: [...result.explanation, ...writeOut.explanation] },
          "secret",
          "secret_write_out",
        )
      : secretCommandPolicy(
          local,
          context,
          applyYolo(result, yolo),
          secretUses,
          yolo,
          input.tool === "run_command" ? "command" : "connector_config",
        ),
    browserSecretUses.length + (skillSecretUses?.length ?? 0),
  );
  if (memoryFacts && finalResult.decision === "ask")
    finalResult.facts = [
      ...memoryApprovalFacts(local, context.botId, memoryFacts),
      ...finalResult.facts.filter((fact) => fact.value !== "memory_scope_user"),
    ];
  if (wslFallback) {
    finalResult.facts.push({ kind: "warning", value: wslFallback });
    recordPolicyStep(finalResult, "boundary", wslFallback, "info");
  }
  if ((agentRecovery || context.delegatedHumanApproval) && finalResult.decision !== "deny") {
    if (
      await delegatedDataProtected(
        local,
        context,
        finalResult,
        signal,
        input.tool === "run_command" ? workplace.cwd : undefined,
      )
    )
      finalResult = refuseDelegated(finalResult, "agent_protected_data");
  }
  if (agentRecovery && finalResult.decision !== "deny") {
    const network = context.delegatedNetworkCalls?.has(call.id) === true;
    if (appSettings?.strictSandbox)
      finalResult = refuseDelegated(finalResult, "outside_sandbox_strict");
    else if (
      remote ||
      (local.deps.platform !== "darwin" && local.deps.platform !== "linux") ||
      requiresOutsideExecution(finalResult) ||
      (input.tool === "run_command" &&
        (input.args.outsideSandbox ||
          input.args.docker ||
          !!finalResult.privateTargets?.length ||
          (network && (!finalResult.analysis?.domains.length || finalResult.analysis.incomplete))))
    )
      finalResult = refuseDelegated(finalResult, "agent_isolation_required");
    else {
      if (input.tool === "run_command")
        finalResult.commandNetwork = {
          allowAll: false,
          domains: network ? [...new Set(finalResult.analysis?.domains ?? [])] : [],
        };
      // Broad permission levels cannot release an action retried beyond the agent's own sandbox.
      finalResult = explainPolicyResult(
        { ...finalResult, decision: "ask", reason: "agent_isolated_retry", canRemember: false },
        "boundary",
        "agent_isolated_retry",
      );
      delete finalResult.grantScope;
    }
  }
  const capabilityBinding = inspected?.binding ?? capability.binding;
  const browserTabMissingText =
    browserTabMissing === "closed_by_user"
      ? "用户关闭了刚才的标签页，未询问发布确认。请用 browser_open 重新打开页面、重新填入要发布的内容后再提交 / The user closed that tab, so no publish confirmation was asked. Reopen the page with browser_open, re-enter the content, and then publish"
      : browserTabMissing === "sleeping"
        ? "刚才的浏览器标签页已因空闲或切换而关闭，页面里填写的内容已不在，未询问发布确认。请用 browser_open 重新打开页面、重新填入要发布的内容后再提交 / That browser tab was closed while idle or evicted, so the drafted text is gone and no publish confirmation was asked. Reopen the page with browser_open, re-enter the content, and then publish"
        : browserTabMissing
          ? "找不到要操作的标签页，未询问发布确认。请用 browser_tabs 查看现有标签页或用 browser_open 重新打开页面、重新填入要发布的内容后再提交 / The target browser tab was not found, so no publish confirmation was asked. Check open tabs with browser_tabs or reopen the page with browser_open, re-enter the content, and then publish"
          : undefined;
  // Told only "protected", a Bot looking for its own file tried the next path in there.
  const ownData =
    botData && ["sensitive_path", "protected_path"].includes(result.reason) && result.path
      ? await ownDataRefusal({
          dataDir: local.deps.dataDir,
          path: result.path.path,
          write: result.reason === "protected_path",
          // A group run keeps its files in the group's folder, not in the Bot's own.
          home: context.groupId ? workplace.cwd : resolved.home,
          workFolder: workplace.cwd,
          platform: local.deps.platform,
        })
      : undefined;
  const refusalText =
    inspected?.refusalText ?? capability.refusalText ?? browserTabMissingText ?? ownData;
  return {
    ...(commandSkill && skillRuntimeApplies ? { commandSkill } : {}),
    ...(skillSecretUses ? { skillSecretUses } : {}),
    ...(context.delegatedRecoveryCalls?.get(call.id) === "create"
      ? { delegatedCreateOnly: true as const }
      : {}),
    ...(projectChange ? { projectNotesWrite: { expectedHash: projectChange.expectedHash } } : {}),
    ...(browserSecretUses.length ? { browserSecretUses } : {}),
    ...(browserPage ? { browserPage } : {}),
    ...(browserPublish && finalResult.decision !== "deny" ? { browserPublish } : {}),
    ...(gitConfiguration ? { gitConfiguration } : {}),
    ...(gitHook ? { gitHook } : {}),
    ...(gitEntries ? { gitEntries } : {}),
    ...(hostSsh ? { hostSsh } : {}),
    ...((inspected?.prepared ?? capability.prepared) === undefined
      ? {}
      : { capabilityPolicyData: inspected?.prepared ?? capability.prepared }),
    ...(capability.settingsAction ? { settingsAction: capability.settingsAction } : {}),
    ...(refusalText ? { refusalText } : {}),
    ...(botData && input.tool === "list_dir"
      ? { closedFolder: await realpath(local.deps.dataDir) }
      : {}),
    ...(capabilityBinding === undefined ? {} : { capabilityPolicyBinding: capabilityBinding }),
    ...(capability.modelOptions ? { capabilityModelOptions: capability.modelOptions } : {}),
    ...(memoryFacts ? { memorySafety: memorySafetySnapshot(memoryFacts) } : {}),
    ...(wslBinding ? { wslBinding } : {}),
    ...(secretUses.length ? { secretUses } : {}),
    ...(connector?.prepared ? { connector: connector.prepared, connectorPolicy: result } : {}),
    ...(capabilityConnector
      ? {
          connector: capabilityConnector.prepared,
          capabilityConnector: {
            capabilityId: capabilityConnector.capabilityId,
            input: capabilityConnector.input,
          },
          ...(connectorPolicy ? { connectorPolicy } : {}),
        }
      : {}),
    ...(docker ? { docker } : {}),
    ...(login ? { login } : {}),
    ...(historyRead ? { messageScope: readScope } : {}),
    ...(input.tool === "web_search" ? { searchRecipient } : {}),
    ...(input.tool === "send_file" || upload ? { sendPaths } : {}),
    ...(uploadFiles.length ? { uploadFiles } : {}),
    ...(uploadNames && result.decision !== "deny" ? { uploadNames } : {}),
    ...(sensitiveReadRoots ? { sensitiveReadRoots } : {}),
    call,
    result: finalResult,
    settings,
    roots: workplace.roots,
    cwd,
    // The Bot's own home, even for an external agent's request: `~` above was judged with the
    // home the agent uses, but a command Pi Bot runs for it (after allow) still runs as the Bot,
    // and execution refuses any home outside Pi Bot's data (it failed with invalid_input).
    home: resolved.home,
    authorization,
    boundary: workplace.boundary,
    displayFolders: workplace.displayFolders ?? workplace.value.folders,
  };
}

/**
 * Login card rules: several accounts on one site always need the user's pick (no remembered
 * grant or routine preauthorization can choose for them), and a site already allowed in this
 * run (two-step logins) is not asked again.
 */
function adjustLogin(
  local: LocalService,
  context: ToolRunContext,
  prepared: Pick<PreparedTool, "login" | "call">,
  result: PolicyResult,
) {
  const login = prepared.login as NonNullable<PreparedTool["login"]>;
  if (result.decision === "deny") return;
  if (
    !externalRequest(local, context) &&
    local.credentials.approvedInRun(context.runId, login.site)
  ) {
    result.decision = "allow";
    result.reason = "browser_login_run_approved";
    recordPolicyStep(result, "boundary", "browser_login_run_approved");
  } else if (loginNeedsChoice(prepared)) {
    result.decision = runYolo(local, context) ? "deny" : "ask";
    result.reason = "browser_login_choose";
    recordPolicyStep(result, "boundary", "browser_login_choose");
    result.canRemember = false;
    delete result.grantScope;
  }
}

export function groupAuthorization(local: LocalService, context: ToolRunContext): string {
  if (!context.groupId) return "";
  const group =
    local.collaboration?.workplaceGroup?.(context) ??
    new GroupsRepo(local.deps.db).get(context.groupId);
  const actual = context.conversationId
    ? new ConversationsRepo(local.deps.db).get(context.conversationId)
    : undefined;
  const task = context.threadId
    ? new GroupTasksRepo(local.deps.db, (t) => local.deps.redactor.redact(t)).forThread(
        context.threadId,
      )
    : undefined;
  // Plan runs retain their program-frozen folder selection; membership and permissions stay live.
  const owner = group?.coordinatorBotId;
  return JSON.stringify([
    context.botId,
    context.runId,
    context.messageId,
    context.conversationId,
    context.groupId,
    context.threadId,
    group
      ? {
          ...group,
          paused: undefined,
          updatedAt: undefined,
          topicTitle: undefined,
          memberWorkspaces: undefined,
          // Cosmetic settings (GroupService's COSMETIC_GROUP_FIELDS) change no authority; a
          // rename mid-step otherwise failed every later tool call and killed the running step.
          name: undefined,
          announcement: undefined,
          autoRoundLimit: undefined,
          externalAgentStepContext: undefined,
          // Starter suggestions are display text generated in the background after a group is
          // created; storing them mid-run otherwise failed the group's first member steps.
          quickStarts: undefined,
        }
      : null,
    actual?.kind,
    actual?.groupId,
    actual?.threadOf,
    task ? [task.id, task.assigneeBotId] : null,
    owner ? local.workplaces.repo.home(owner) : null,
  ]);
}
// Position of the Bot's remembered grants in `authorizationSnapshot` (see approvedUnchanged).
const GRANTS_AT = 6;

/**
 * Whether a tool re-prepared after its approval card is still the call the user approved. The
 * one authorization change the card itself makes is the grant "don't ask again" just stored, so
 * grants may only have been added; any other change (levels, workplaces, a revoked grant, a
 * different path or command) still counts as changed.
 */
export function approvedUnchanged(current: PreparedTool, original: PreparedTool, approved: string) {
  if (toolFingerprint(current) === approved) return true;
  const asApproved =
    siteRemembered(current, original) ??
    outsideRemembered(current, original) ??
    folderRemembered(current, original) ??
    current;
  if (toolFingerprint(asApproved, original.authorization) !== approved) return false;
  return authorizationUnchanged(original.authorization, current.authorization);
}

/**
 * Allowed by an answer the person gave earlier on a card that says the command runs directly on
 * Windows: "always" for this kind, trust in this folder, or "in this conversation".
 */
export const REMEMBERED_DIRECT_RUN = new Set<string>([
  "grant_matched",
  PROJECT_TRUST_REASON,
  CONVERSATION_COMMAND_REASON,
]);

/**
 * "Always allow", "allow in this conversation" or trusting the folder on a card for a command
 * outside the sandbox, or directly on Windows: judged again, the call is simply allowed, without
 * the card's own note and offer. The call as approved is returned when nothing else differs.
 */
function outsideRemembered(
  current: PreparedTool,
  original: PreparedTool,
): PreparedTool | undefined {
  const { result } = original;
  const next = current.result;
  const remembered =
    result.reason === OUTSIDE_SANDBOX_REASON
      ? next.outsideAllowed
      : result.reason === "windows_unisolated" && REMEMBERED_DIRECT_RUN.has(next.reason);
  if (result.risk !== "normal" || next.decision !== "allow" || !remembered) return undefined;
  const facts = (value: PolicyResult) =>
    JSON.stringify(
      value.facts.filter((fact) => fact.kind !== "warning" || fact.value !== "outside_sandbox"),
    );
  return facts(next) === facts(result)
    ? { ...current, result: { ...next, facts: result.facts, grantScope: result.grantScope } }
    : undefined;
}

/**
 * "Always allow this folder" on a card about a personal file: judged again, the read is simply
 * allowed, without the card's note and offer. The call as approved is returned when it opens the
 * same files with the same network.
 */
function folderRemembered(current: PreparedTool, original: PreparedTool): PreparedTool | undefined {
  const { result } = original;
  const next = current.result;
  if (
    (result.reason !== PERSONAL_FILE_READ_CONFIRM &&
      result.reason !== OUTSIDE_READ_NETWORK_REASON) ||
    result.grantScope?.kind !== "folder" ||
    next.decision !== "allow"
  )
    return undefined;
  const call = (value: PolicyResult) =>
    JSON.stringify([
      value.facts.filter(
        (fact) => fact.kind !== "warning" || fact.value !== OUTSIDE_READ_NETWORK_REASON,
      ),
      value.outsideReads,
      value.commandNetwork,
    ]);
  return call(next) === call(result)
    ? {
        ...current,
        result: {
          ...next,
          facts: result.facts,
          grantScope: result.grantScope,
          category: result.category,
        },
      }
    : undefined;
}

/** Notes the policy adds or drops on its own once the site of a command card is allowed. */
const SITE_NOTES = new Set(["command_network_confirmation", "incomplete_analysis"]);

/**
 * "Don't ask again" on a command card stores its one site. Judged again, the call no longer needs
 * that question: its note and the offered grant are gone, which used to read as a changed
 * permission, so the command just allowed was refused. The call as approved is returned when
 * nothing else differs and the command still reaches exactly the sites the card covered.
 */
function siteRemembered(current: PreparedTool, original: PreparedTool): PreparedTool | undefined {
  const { result } = original;
  const next = current.result;
  if (
    result.reason !== "command_network_confirmation" ||
    result.grantScope?.kind !== "domain" ||
    next.reason === result.reason
  )
    return undefined;
  const facts = (value: PolicyResult) =>
    JSON.stringify(
      value.facts.filter((fact) => fact.kind !== "warning" || !SITE_NOTES.has(fact.value)),
    );
  const network = (value: PolicyResult) =>
    value.commandNetwork?.allowAll === false
      ? JSON.stringify([...value.commandNetwork.domains].sort())
      : undefined;
  if (facts(next) !== facts(result) || !network(next) || network(next) !== network(result))
    return undefined;
  return {
    ...current,
    result: {
      ...next,
      facts: result.facts,
      grantScope: result.grantScope,
      commandNetwork: result.commandNetwork,
    },
  };
}

/**
 * Two `authorizationSnapshot` values describe the same authorization except for grants added
 * since (the "don't ask again" a card just stored). Exported for gates that keep their own
 * snapshot, like image generation.
 */
export function authorizationUnchanged(original: string, current: string) {
  if (original === current) return true;
  const before = JSON.parse(original) as unknown[];
  const after = JSON.parse(current) as unknown[];
  if (before.length !== after.length) return false;
  return before.every((value, index) => {
    if (index !== GRANTS_AT) return JSON.stringify(value) === JSON.stringify(after[index]);
    const now = new Set((after[index] as unknown[]).map((grant) => JSON.stringify(grant)));
    return (value as unknown[]).every((grant) => now.has(JSON.stringify(grant)));
  });
}

export function authorizationSnapshot(
  local: LocalService,
  botId: string,
  context?: ToolRunContext,
  searchSnapshot = local.deps.search?.snapshot(),
): string {
  return JSON.stringify([
    context ? groupAuthorization(local, context) : "",
    new BotsRepo(local.deps.db).get(botId)?.archivedAt ?? null,
    new BotsRepo(local.deps.db).get(botId)?.memoryMode ?? "auto",
    searchSnapshot,
    withoutPiLevels(
      context
        ? local.tasks.settings(context, runPermissions(local, context))
        : local.permissions.effective(botId),
    ),
    workplaceAuthorization(local, botId, context),
    local.grants(botId, context),
    // Package assignment changes invalidate prepared local calls; roots never become grants.
    local.skills?.packageIds?.(botId, context ? runPermissionScope(local, context) : undefined) ??
      [],
    ...(context ? topicAuthorization(local, context) : []),
    // Scope liveness, not whether consent was just granted: the first allowed call stays valid.
    ...(context?.groupId || context?.executionTaskId
      ? [local.approvals.taskWebIdentity(context) ?? null]
      : []),
  ]);
}

/**
 * The folders this conversation works in. The Bot's whole registry is not part of it, so
 * another topic picking a new folder does not void this one's approvals. Folder IDs are enough:
 * a registered folder's path never changes, and the run snapshot rechecks the real directories.
 */
function workplaceAuthorization(local: LocalService, botId: string, context?: ToolRunContext) {
  // Group folders are part of groupAuthorization (the group record carries them).
  if (context?.groupId) return null;
  if (context && (context.routineRunId || context.routineWorkplace))
    return routineSelection(local, context).selection;
  const topic = context?.conversationId
    ? new ConversationsRepo(local.deps.db).get(context.conversationId)
    : undefined;
  return topic?.kind === "dm"
    ? local.workplaces.topic(topic.id)
    : { selection: local.workplaces.initial(botId) };
}

function topicAuthorization(local: LocalService, context: ToolRunContext) {
  const snapshot = topicWorkplaceSnapshot(local, context);
  // Leave untouched legacy topics compatible; a bind/unbind revision still invalidates old consent.
  return snapshot && (snapshot.folderId !== null || snapshot.revision > 0) ? [snapshot] : [];
}

/**
 * The default Pi's tools carry the kernel's own answer to "is this Pi's direct chat, typed by the
 * person here"; the capability's constant request cannot set it, so policy refuses without it.
 */
function withMainDirect(
  local: LocalService,
  context: ToolRunContext,
  tool: string,
  input: Record<string, unknown>,
  request: PolicyRequest,
): PolicyRequest {
  if (request.category === "memory_read" && context.permissionGroupId)
    return { ...request, groupOnly: true };
  if (request.category === "settings_change") {
    const { languageOnly, ...rest } = request;
    return {
      ...rest,
      ...(languageOnly && tool === "settings_change" ? { languageOnly } : {}),
      mainDirect:
        local.deps.capabilityTools.specs[tool]?.mainBotOnly === true &&
        !context.executionDevice?.target.startsWith("runner:") &&
        mainDirectRun(local, context),
      unattended: !!(
        context.routineRunId ||
        context.routineSource ||
        context.routineWorkplace ||
        context.auditSource
      ),
    };
  }
  if (!local.deps.capabilityTools.specs[tool]?.mainBotOnly) return request;
  if (request.category === "pi_repair")
    return {
      ...request,
      mainDirect: mainDirectRun(local, context),
      ...(request.operation === "repair" ? { mustAsk: mustAsk(local, context, tool, input) } : {}),
    };
  if (request.category !== "bot_management" && request.category !== "work_dispatch")
    throw new Error("Main-only tool without a Pi manager category");
  if (request.category === "bot_management")
    return {
      ...request,
      mainDirect: mainDirectRun(local, context),
      acpCreate: request.operation === "change" && mainAcpCreationRun(local, context, tool, input),
    };
  const unattended = !!(
    context.routineRunId ||
    context.routineSource ||
    context.routineWorkplace ||
    context.auditSource
  );
  return {
    ...request,
    mainDirect: mainDirectRun(local, context),
    ...(!unattended && local.approvals.offersDispatchAutoApprove()
      ? { offerAutoApprove: true }
      : {}),
  };
}

/**
 * Owner decision 2026-11-25: some repairs (stopping a run that still has a live worker, ending a
 * plan, closing a task) show their card even with Pi's "always" level or YOLO. The capability says
 * which calls those are from current state; an answer it cannot give counts as "ask".
 */
function mustAsk(
  local: LocalService,
  context: ToolRunContext,
  tool: string,
  input: Record<string, unknown>,
): boolean {
  const judge = local.toolMustAsk.get(tool);
  if (!judge) return true;
  try {
    return judge(context, input) !== false;
  } catch {
    // Failing closed keeps the card; the call itself still re-checks its target when it runs.
    return true;
  }
}

/**
 * The default Pi's own levels stay out of the "did authorization change while the card was open"
 * snapshot: the card's own "don't ask again" sets one of them, which must not void the very call
 * it approved. A level lowered to never is still caught: policy judges the call again on allow.
 */
function withoutPiLevels<T>(settings: T): T {
  if (!settings || typeof settings !== "object" || !("levels" in settings)) return settings;
  const {
    bot_management: _manage,
    work_dispatch: _dispatch,
    pi_repair: _repair,
    settings_change: _settings,
    ...levels
  } = (settings as { levels: Record<string, unknown> }).levels;
  return { ...settings, levels } as T;
}
