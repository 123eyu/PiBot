// The questions that follow from reading outside the work folders (rules on paths: outside-read.ts).
import { matchesGrant } from "../grants/grants.ts";
import { pathApi } from "../paths/paths.ts";
import type { PolicyTrace } from "./explain.ts";
import { containedIn, looksLikeKeyFile } from "./outside-read.ts";
import {
  isLocalServiceHost,
  OUTSIDE_READ_NETWORK_REASON,
  OUTSIDE_READ_OFFLINE_REASON,
  OUTSIDE_SHARE_REASON,
} from "./outside-read-reasons.ts";
import { isVerifiedSandbox } from "./sandbox-level1.ts";
import type { EvaluationInput, Platform, PolicyResult } from "./types.ts";

const OFFLINE = { allowAll: false, domains: [] as string[] };

const usesNetwork = (result: PolicyResult) =>
  (result.analysis?.network === true &&
    !(result.analysis.domains.length > 0 && result.analysis.domains.every(isLocalServiceHost))) ||
  !!result.explanation?.some((step) => step.code === "command_install_confirmation");

/** Remembering covers one folder, so it is offered only when every path shares it. */
function sharedFolder(paths: readonly string[], platform: Platform) {
  const folders = new Set(paths.map((path) => pathApi(platform).dirname(path)));
  return folders.size === 1 ? [...folders][0] : undefined;
}

function folderHeld(input: EvaluationInput, path: string, platform: Platform) {
  return [...(input.grants ?? []), ...(input.runGrants ?? [])].some((grant) =>
    matchesGrant(
      grant,
      { botId: input.botId, category: "read_file", scope: { kind: "folder", path } },
      platform,
    ),
  );
}

/** Last word on a command that opens outside paths: offline, or one question when it cannot be. */
export function applyOutsideReads(
  input: EvaluationInput,
  result: PolicyResult,
  platform: Platform,
  trace: PolicyTrace,
): PolicyResult {
  if (!result.outsideReads?.length || result.decision === "deny") return result;
  const keys = result.outsideReads.filter((path) => looksLikeKeyFile(path, platform));
  if (keys.length && result.decision === "allow") {
    result.decision = "ask";
    result.reason = "permission_ask";
    result.canRemember = false;
    delete result.grantScope;
    result.commandNetwork = OFFLINE;
    return trace.result(result, "boundary");
  }
  if (!usesNetwork(result)) {
    result.commandNetwork = OFFLINE;
    if (result.decision === "allow") result.reason = OUTSIDE_READ_OFFLINE_REASON;
    return result.decision === "allow" ? trace.result(result, "boundary") : result;
  }
  const personal = result.outsideReads.filter((path) =>
    containedIn(input.outsideReads?.personalRoots ?? [], path, platform),
  );
  if (
    !personal.length ||
    result.decision !== "allow" ||
    personal.every((path) => folderHeld(input, pathApi(platform).dirname(path), platform))
  )
    return result;
  result.decision = "ask";
  result.reason = OUTSIDE_READ_NETWORK_REASON;
  const folder = sharedFolder(personal, platform);
  result.canRemember = !!folder;
  if (folder) {
    // The remembered answer is the ordinary "may read this folder" grant, shown and revocable
    // with the others in Permissions.
    result.category = "read_file";
    result.grantScope = { kind: "folder", path: folder };
  } else delete result.grantScope;
  result.facts.push({ kind: "warning", value: OUTSIDE_READ_NETWORK_REASON });
  return trace.result(result, "boundary");
}

/**
 * Outside files were read and so was something strangers wrote, which may now be steering the
 * Bot. Network use is asked about once; a command that shows no network need runs without any.
 */
export function applyShareGate(
  input: EvaluationInput,
  result: PolicyResult,
  trace: PolicyTrace,
): PolicyResult {
  const earlier = input.outsideReads?.earlier;
  if (!earlier?.external || !earlier.paths.length || earlier.approved || result.decision === "deny")
    return result;
  const request = input.request;
  if (request.category === "web") {
    if (request.search) return result;
    // A routine's sites were chosen by the person beforehand; nobody is there to answer.
    if (input.routineRun && result.decision === "allow") return result;
  } else if (request.category === "run_command") {
    if (!usesNetwork(result) && request.outsideSandbox !== true) {
      if (isVerifiedSandbox(input.isolation)) result.commandNetwork = OFFLINE;
      return result;
    }
    const domains = result.analysis?.domains ?? [];
    if (
      input.routineRun &&
      domains.length &&
      domains.every((domain) => input.routineAllowedDomains?.includes(domain))
    )
      return result;
  } else return result;
  for (const value of earlier.paths.slice(0, 3)) result.facts.push({ kind: "read", value });
  result.facts.push({ kind: "warning", value: OUTSIDE_SHARE_REASON });
  if (result.decision === "ask") {
    trace.step("boundary", OUTSIDE_SHARE_REASON, "info");
    return result;
  }
  result.decision = "ask";
  result.reason = OUTSIDE_SHARE_REASON;
  result.canRemember = false;
  delete result.grantScope;
  return trace.result(result, "boundary");
}
