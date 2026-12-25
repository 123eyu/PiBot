// The questions that follow from reading outside the work folders (rules on paths: outside-read.ts).
import { matchesGrant } from "../grants/grants.ts";
import { containsPath, pathApi } from "../paths/paths.ts";
import { BROAD_LISTING_CONFIRM, PERSONAL_FILE_READ_CONFIRM } from "./confirmation-reasons.ts";
import { yoloMustAsk } from "./connection-confirmation.ts";
import type { PolicyTrace } from "./explain.ts";
import {
  asksAboutBroadFolders,
  asksAboutHomeFolders,
  containedIn,
  isBroadFolder,
  isKeyFile,
} from "./outside-read.ts";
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

function folderHeld(input: EvaluationInput, path: string, platform: Platform, online = false) {
  return [...(input.grants ?? []), ...(input.runGrants ?? [])].some(
    (grant) =>
      // Only the card about reading and using the network at once stores a folder without a
      // target. Every other folder answer is about looking, so it never covers the network; the
      // person's own routines keep the wider meaning it had before.
      (!online ||
        !asksAboutHomeFolders(input) ||
        (grant.scope.kind === "folder" && grant.scope.target === undefined)) &&
      matchesGrant(
        grant,
        { botId: input.botId, category: "read_file", scope: { kind: "folder", path } },
        platform,
      ),
  );
}

/**
 * The one folder a card about unnamed files may offer to remember: every path is a single
 * ordinary file in it, inside a personal folder, and the call sends nothing. A folder listing,
 * a key, or files from several folders keep the question that is asked each time.
 */
function folderToRemember(
  input: EvaluationInput,
  result: PolicyResult,
  unnamed: readonly string[],
  files: readonly string[],
  platform: Platform,
  home: string | undefined,
) {
  const roots = input.outsideReads?.personalRoots ?? [];
  if (
    !input.outsideReads?.rememberFolder ||
    input.externalRequest ||
    input.routineRun ||
    usesNetwork(result) ||
    result.outsideReads?.some((path) => isKeyFile(result, path, platform)) ||
    !unnamed.every((path) => files.includes(path) && containedIn(roots, path, platform))
  )
    return undefined;
  const folder = sharedFolder(unnamed, platform);
  return folder && containedIn(roots, folder, platform) && !isBroadFolder(folder, home, platform)
    ? folder
    : undefined;
}

/**
 * The other project a command goes to work in (`cd ~/Projects/other && npm test`): one folder
 * inside home, never home, a disk root, a personal folder or app data; nothing outside it is read
 * and nothing is sent.
 */
function workFolderToRemember(
  input: EvaluationInput,
  result: PolicyResult,
  shown: readonly string[],
  startedIn: readonly string[],
  platform: Platform,
  home: string | undefined,
) {
  const roots = input.outsideReads?.personalRoots ?? [];
  const folder = startedIn.find((path) =>
    [...shown, ...(result.outsideReads ?? [])].every((other) =>
      containsPath(path, other, platform),
    ),
  );
  if (
    !folder ||
    !home ||
    !input.outsideReads?.rememberFolder ||
    input.externalRequest ||
    input.routineRun ||
    usesNetwork(result) ||
    result.outsideReads?.some(
      (path) => isKeyFile(result, path, platform) || containedIn(roots, path, platform),
    ) ||
    isBroadFolder(folder, home, platform) ||
    containedIn(roots, folder, platform) ||
    roots.some((root) => containsPath(folder, root, platform)) ||
    /^(?:\.|Library$|Library[\\/]|AppData$|AppData[\\/])/i.test(
      pathApi(platform).relative(home, folder),
    )
  )
    return undefined;
  return folder;
}

/**
 * Allowed, or a weaker question (the network, an install) that YOLO or a routine's auto-approve
 * answers later on: `ls ~ && curl …` must not lose the question about home that way.
 */
const mayGoAhead = (result: PolicyResult) => result.decision === "allow" || !yoloMustAsk(result);

/**
 * The network of a command once the person allowed what it reads. One that also names a site or
 * installs keeps its sites, as the card says; cut off, it would fail after the yes. Anything else
 * runs offline, and so does one that opens a key unless its site was a question of its own.
 */
function networkAfterYes(input: EvaluationInput, result: PolicyResult, platform: Platform) {
  const roots = input.outsideReads?.personalRoots ?? [];
  const reads = [...(result.shownFolders ?? []), ...(result.outsideReads ?? [])];
  const key = reads.some((path) => isKeyFile(result, path, platform));
  if (!usesNetwork(result) || (key && result.decision === "allow")) result.commandNetwork = OFFLINE;
  else if (
    // Home and a disk root are above the personal folders, and reading them reads those too.
    reads.some(
      (path) =>
        containedIn(roots, path, platform) ||
        roots.some((root) => containsPath(path, root, platform)),
    )
  )
    result.facts.push({ kind: "warning", value: OUTSIDE_READ_NETWORK_REASON });
}

/** Last word on a command that opens outside paths: offline, or one question when it cannot be. */
export function applyOutsideReads(
  input: EvaluationInput,
  result: PolicyResult,
  platform: Platform,
  trace: PolicyTrace,
  home?: string,
  outsideFiles: readonly string[] = [],
  startedIn: readonly string[] = [],
): PolicyResult {
  if (result.decision === "deny") return result;
  // The same places through a command that only shows them: asked like the file tools' listings.
  const shown = (result.shownFolders ?? []).filter(
    (path) =>
      (isBroadFolder(path, home, platform)
        ? asksAboutBroadFolders(input)
        : asksAboutHomeFolders(input) &&
          !input.userReferencedPaths?.some((ref) => containsPath(ref, path, platform))) &&
      !folderHeld(input, path, platform),
  );
  if (shown.length && mayGoAhead(result)) {
    // A remembered folder would not answer the weaker question, so it is offered without one only.
    const folder =
      result.decision === "allow"
        ? workFolderToRemember(input, result, shown, startedIn, platform, home)
        : undefined;
    if (!folder) networkAfterYes(input, result, platform);
    // A card that offers to remember must run as the remembered folder will: see further down.
    else if (result.outsideReads?.length) result.commandNetwork = OFFLINE;
    result.decision = "ask";
    result.reason = folder ? PERSONAL_FILE_READ_CONFIRM : BROAD_LISTING_CONFIRM;
    result.canRemember = !!folder;
    if (folder) {
      result.category = "read_file";
      result.grantScope = { kind: "folder", path: folder, target: "local" };
    } else delete result.grantScope;
    result.shownFolders = shown;
    return trace.result(result, "boundary");
  }
  if (!result.outsideReads?.length) return result;
  // A command that opens home itself, a disk root or a personal folder (Desktop, Documents,
  // Downloads, …) puts what it finds there in front of the model, offline or not: `ls ~/Desktop`
  // ran without a card while the same listing through the file tools asked. Asked each time,
  // like those listings, unless the person named the place or keeps a grant for it. For single
  // files the card also offers to remember their folder, for reading only. A name covers
  // that file or folder and what is inside it, never its parent; naming home or a disk root is
  // not consent to show everything there, as for the file tools.
  const unnamed = result.outsideReads.filter(
    (path) =>
      (isBroadFolder(path, home, platform)
        ? asksAboutBroadFolders(input)
        : asksAboutHomeFolders(input) &&
          containedIn(input.outsideReads?.personalRoots ?? [], path, platform) &&
          !input.userReferencedPaths?.some((ref) => containsPath(ref, path, platform))) &&
      !folderHeld(input, path, platform) &&
      !folderHeld(input, pathApi(platform).dirname(path), platform),
  );
  if (unnamed.length && mayGoAhead(result)) {
    // A file tool names the one file itself; a command's paths were looked up.
    const files =
      input.request.category === "read_file" && input.request.enumerates !== true
        ? result.outsideReads
        : outsideFiles;
    const folder =
      result.decision === "allow"
        ? folderToRemember(input, result, unnamed, files, platform, home)
        : undefined;
    if (!folder) networkAfterYes(input, result, platform);
    else result.commandNetwork = OFFLINE;
    result.decision = "ask";
    result.reason = folder ? PERSONAL_FILE_READ_CONFIRM : BROAD_LISTING_CONFIRM;
    result.canRemember = !!folder;
    if (folder) {
      result.category = "read_file";
      result.grantScope = { kind: "folder", path: folder, target: "local" };
    } else delete result.grantScope;
    return trace.result(result, "boundary");
  }
  const keys = result.outsideReads.filter((path) => isKeyFile(result, path, platform));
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
    // A file tool's read keeps saying that the person's remembered folder answered it.
    const remembered =
      input.request.category !== "run_command" && /grant_matched$/.test(result.reason);
    if (result.decision === "allow" && !remembered) result.reason = OUTSIDE_READ_OFFLINE_REASON;
    return result.decision === "allow" ? trace.result(result, "boundary") : result;
  }
  const personal = result.outsideReads.filter((path) =>
    containedIn(input.outsideReads?.personalRoots ?? [], path, platform),
  );
  if (
    !personal.length ||
    result.decision !== "allow" ||
    personal.every((path) => folderHeld(input, pathApi(platform).dirname(path), platform, true))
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

/** The card says so plainly when the folder it offers to remember is all of Documents, say. */
export function noteWholeFolder(
  input: EvaluationInput,
  result: PolicyResult,
  platform: Platform,
): PolicyResult {
  const scope = result.canRemember ? result.grantScope : undefined;
  if (
    scope?.kind === "folder" &&
    input.outsideReads?.personalRoots.some((root) => containsPath(scope.path, root, platform))
  )
    result.wholePersonalFolder = true;
  return result;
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
