// Prepare trusted filesystem and workspace facts for one policy decision.
import type { ScriptInputs } from "../commands/scripts.ts";
import { decisionFileSystem } from "../paths/paths.ts";
import { PolicyTargetError } from "./errors.ts";
import type { PolicyTrace } from "./explain.ts";
import { outsideReadApplies, sharedTempPath } from "./outside-read.ts";
import { prepareRequestFacts, type RequestFacts } from "./request-facts.ts";
import type {
  CommandAnalysis,
  EvaluationInput,
  PathContext,
  PolicyOptions,
  PolicyResult,
} from "./types.ts";

export async function preparePolicyFacts(
  input: EvaluationInput,
  options: PolicyOptions,
  analyze: (
    command: string,
    platform?: PolicyOptions["platform"],
    home?: string,
    inputs?: ScriptInputs,
  ) => CommandAnalysis,
  trace: PolicyTrace,
): Promise<RequestFacts> {
  const platform = input.boundary?.location?.platform ?? options.platform;
  const wsl = input.wslCommand === true && platform === "win32";
  const signal = input.signal;
  const remoteTarget = input.boundary?.location?.target?.startsWith("runner:") === true;
  const unresolvedRemoteFileSystem = {
    async realpath() {
      throw new PolicyTargetError("target_realpath_unavailable");
    },
  };
  const context: PathContext = {
    platform,
    // The shell HOME can sit beside the workspace; it is only used to resolve shell paths.
    home:
      input.request.category === "run_command"
        ? (input.commandHome ?? input.workplace.home)
        : input.workplace.home,
    protectionHome: remoteTarget ? input.workplace.home : options.userHome,
    ...(platform === "win32" && !remoteTarget
      ? {
          windowsSystemDrive: options.windowsSystemDrive,
          windowsSystemTrees: options.windowsSystemTrees,
          ...((input.boundary?.location?.target ?? "local") === "local"
            ? { windowsUserPaths: options.windowsUserPaths ?? {} }
            : {}),
        }
      : {}),
    cwd: input.workplace.home,
    roots: [],
    fs: input.realpath
      ? {
          realpath: input.realpath,
          ...(input.canonicalize ? { canonicalize: input.canonicalize } : {}),
        }
      : remoteTarget
        ? unresolvedRemoteFileSystem
        : (options.fs ?? decisionFileSystem(platform)),
    signal,
  };
  let prepared: RequestFacts;
  try {
    prepared = await prepareRequestFacts(
      input,
      context,
      (command, inputs) => {
        const result = analyze(
          command,
          wsl ? "linux" : platform,
          wsl ? undefined : context.home,
          inputs,
        );
        if (wsl) {
          const hostPath = (path: string) =>
            path.replace(
              /^\/mnt\/([a-z])(?:\/|$)/i,
              (_prefix, drive: string) => `${drive.toUpperCase()}:/`,
            );
          // The guest's own /tmp is private to this command: it is neither a Windows path nor a
          // place anything else reads, so there is nothing to ask about.
          const guestTemp = (path: string) =>
            outsideReadApplies(input) && sharedTempPath(path, "linux");
          result.reads = result.reads.filter((path) => !guestTemp(path)).map(hostPath);
          result.writes = result.writes.filter((path) => !guestTemp(path)).map(hostPath);
        }
        return result;
      },
      trace,
    );
  } catch (error) {
    signal.throwIfAborted();
    if (
      error instanceof PolicyTargetError ||
      (error instanceof Error &&
        "code" in error &&
        ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG"].includes(
          String(error.code),
        ))
    )
      return {
        incomplete: true,
        result: trace.result(
          {
            decision: "deny",
            reason: error instanceof PolicyTargetError ? error.check : "path_resolution_failed",
            risk: "normal",
            facts: [],
            canRemember: false,
          },
          "boundary",
        ),
      };
    throw error;
  }
  signal.throwIfAborted();
  // Shown on the card (and part of what is approved) so a background start is never
  // mistaken for a command that ends by itself.
  if (input.request.category === "run_command" && input.request.background)
    prepared.result.facts.push({ kind: "warning", value: "background_command" });
  await noteKeynoteFiles(input, prepared.result, context);
  return prepared;
}

/** Keynote presentations end in `.key` like keys do; what is in the file tells them apart. */
async function noteKeynoteFiles(
  input: EvaluationInput,
  result: PolicyResult,
  { fs, signal }: PathContext,
) {
  if (!input.outsideReads || !fs.isKeynote || result.decision === "deny") return;
  const paths = [
    ...(result.path?.exists ? [result.path.path] : []),
    ...(result.outsideReads ?? []),
  ];
  const found: string[] = [];
  for (const path of new Set(paths))
    if (/\.key$/i.test(path) && (await fs.isKeynote(path, signal))) found.push(path);
  if (found.length) result.keynoteFiles = found;
}
