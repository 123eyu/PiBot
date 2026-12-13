import type { CommandAnalysis, CommandInvocation, Platform } from "../core/types.ts";

/** Logged-in account CLI read-only inspection (rememberable per Bot + program + folder). */
export const ACCOUNT_CLI_READ_REASON = "account_cli_read_confirmation";
/** Logged-in account CLI mutation or unknown subcommand (asks every time, never YOLO). */
export const ACCOUNT_CLI_WRITE_REASON = "account_cli_write_confirmation";

export interface AccountCliClassification {
  program: string;
  access: "read" | "write";
}

function baseProgram(program: string, platform: Platform): string {
  const leaf = program.replaceAll("\\", "/").split("/").at(-1) ?? program;
  return platform === "win32" ? leaf.toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, "") : leaf;
}

const ACCOUNT_CLI_PROGRAMS = new Set(["gh", "aws", "gcloud", "kubectl", "ssh"]);

function positionalArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--") break;
    if (arg.startsWith("-")) {
      // Skip separate flag value for common short/long flags on account CLIs.
      if (
        !arg.includes("=") &&
        [
          "-R",
          "--repo",
          "-n",
          "--namespace",
          "--context",
          "--profile",
          "--region",
          "--project",
          "-o",
          "--output",
          "--format",
          "-q",
          "--jq",
          "-L",
          "--limit",
        ].includes(arg)
      )
        i++;
      continue;
    }
    out.push(arg);
  }
  return out;
}

function isGhRead(args: readonly string[]): boolean {
  const pos = positionalArgs(args);
  const group = pos[0];
  const action = pos[1];
  if (!group) return false;
  if (group === "status" || group === "search") return true;
  if (group === "auth" && action === "status") return true;
  if (group === "config" && (action === "get" || action === "list")) return true;
  const readByGroup: Readonly<Record<string, ReadonlySet<string>>> = {
    pr: new Set(["list", "view", "status", "checks", "diff"]),
    issue: new Set(["list", "view", "status"]),
    repo: new Set(["view", "list"]),
    release: new Set(["list", "view"]),
    run: new Set(["list", "view"]),
    workflow: new Set(["list", "view"]),
    gist: new Set(["list", "view"]),
    label: new Set(["list"]),
    secret: new Set(["list"]),
    variable: new Set(["list"]),
  };
  if (action && readByGroup[group]?.has(action)) return true;
  if (group === "api") {
    const hasWriteFlag = args.some(
      (arg, idx) =>
        arg === "-f" ||
        arg === "-F" ||
        arg === "--field" ||
        arg === "--raw-field" ||
        arg === "--input" ||
        arg.startsWith("--field=") ||
        arg.startsWith("--raw-field=") ||
        arg.startsWith("--input=") ||
        ((arg === "-X" || arg === "--method") && (args[idx + 1] ?? "").toUpperCase() !== "GET") ||
        (/^(?:--method=|-X)(?!GET$)/i.test(arg) && !/^--method=GET$/i.test(arg)),
    );
    return !hasWriteFlag;
  }
  return false;
}

function isAwsRead(args: readonly string[]): boolean {
  const pos = positionalArgs(args);
  const service = pos[0];
  const op = pos[1];
  if (!service || !op) return false;
  if (service === "sts" && op === "get-caller-identity") return true;
  if (service === "s3" && op === "ls") return true;
  return /^(?:describe|list|get)-/i.test(op);
}

function isGcloudRead(args: readonly string[]): boolean {
  const pos = positionalArgs(args);
  if (pos.length < 2) return false;
  const last = pos.at(-1) ?? "";
  return ["list", "describe", "get", "get-value", "info", "version"].includes(last);
}

function isKubectlRead(args: readonly string[]): boolean {
  const pos = positionalArgs(args);
  const action = pos[0];
  return (
    !!action &&
    [
      "get",
      "describe",
      "logs",
      "top",
      "version",
      "cluster-info",
      "api-resources",
      "api-versions",
      "explain",
      "diff",
    ].includes(action)
  );
}

function classifyInvocation(
  invocation: CommandInvocation,
  platform: Platform,
): AccountCliClassification | undefined {
  const program = baseProgram(invocation.program, platform);
  if (program === "git") {
    const pos = positionalArgs(invocation.args);
    const sub = pos[0];
    const usesSsh = invocation.args.some((arg) => /^ssh(?:[+:]|:\/\/)/i.test(arg));
    if (!usesSsh) return undefined;
    if (sub && ["fetch", "pull", "clone", "ls-remote"].includes(sub))
      return { program: "git", access: "read" };
    return { program: "git", access: "write" };
  }
  if (!ACCOUNT_CLI_PROGRAMS.has(program)) return undefined;
  if (program === "gh") return { program, access: isGhRead(invocation.args) ? "read" : "write" };
  if (program === "aws") return { program, access: isAwsRead(invocation.args) ? "read" : "write" };
  if (program === "gcloud")
    return { program, access: isGcloudRead(invocation.args) ? "read" : "write" };
  if (program === "kubectl")
    return { program, access: isKubectlRead(invocation.args) ? "read" : "write" };
  // Arbitrary remote commands over SSH cannot be proved read-only in general.
  return { program, access: "write" };
}

/**
 * Classifies logged-in account CLI invocations into read-only ("look with your account") vs
 * mutating ("act with your account"). Any compound command containing a write or unknown
 * subcommand is conservatively treated as "write".
 */
export function classifyAccountCli(
  analysis: CommandAnalysis | undefined,
  platform: Platform,
): AccountCliClassification | undefined {
  if (!analysis?.commands.length) return undefined;
  let found: AccountCliClassification | undefined;
  for (const invocation of analysis.commands) {
    const current = classifyInvocation(invocation, platform);
    if (!current) continue;
    if (current.access === "write") return current;
    found ??= current;
  }
  return found;
}
