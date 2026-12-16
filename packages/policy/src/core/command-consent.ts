import {
  isSandboxDefaultAllowedHost,
  isTelemetryHost,
  SANDBOX_DEFAULT_ALLOWED_HOSTS,
} from "../targets/network-lists.ts";
import { isNetworkProgram } from "../targets/private-network.ts";
import type { PolicyTrace } from "./explain.ts";
import { effectiveLevel } from "./levels.ts";
import { isLocalServiceHost } from "./outside-read-reasons.ts";
import { isVerifiedSandbox, USER_GLOBAL_REGISTRY_REASON } from "./sandbox-level1.ts";
import type { CommandAnalysis, EvaluationInput, PolicyResult } from "./types.ts";

// A script's network use is opaque. Automatic execution uses a bounded list even with allowAll.
// The local sandbox checks private-network consent separately from this domain list.
export const COMMAND_PACKAGE_DOMAINS = SANDBOX_DEFAULT_ALLOWED_HOSTS;

export function isSensitiveWorkplace(
  input: Partial<Pick<EvaluationInput, "sensitiveFolder" | "workplace">>,
): boolean {
  return (
    input.sensitiveFolder === true ||
    input.workplace?.folders.some((folder) => folder.sensitive === true) === true
  );
}

export function commandNetwork(
  input: Pick<EvaluationInput, "boundary" | "settings" | "botOverrides" | "routineAllowedDomains"> &
    Partial<Pick<EvaluationInput, "sensitiveFolder" | "workplace" | "grants" | "isolation">>,
) {
  const local = !input.boundary?.location || input.boundary.location.target === "local";
  const sensitive = isSensitiveWorkplace(input);
  const webAllowed = effectiveLevel(input.settings.levels.web, input.botOverrides?.web) !== "never";
  const routineDomains = local && webAllowed ? (input.routineAllowedDomains ?? []) : [];
  const grantedDomains = (input.grants ?? [])
    .filter((grant) => grant.revokedAt === null && grant.scope.kind === "domain")
    .map((grant) => (grant.scope.kind === "domain" ? grant.scope.domain : ""))
    .filter(Boolean);
  const includeDefaultHosts =
    !sensitive &&
    webAllowed &&
    (input.settings.network.allowAll || isVerifiedSandbox(input.isolation));
  return {
    allowAll: false,
    domains: [
      ...new Set([
        ...(includeDefaultHosts ? SANDBOX_DEFAULT_ALLOWED_HOSTS : []),
        ...input.settings.network.domains.filter(
          (domain) => local || (!sensitive && isSandboxDefaultAllowedHost(domain)),
        ),
        ...(local ? grantedDomains : []),
        ...routineDomains,
      ]),
    ],
  };
}

export function commandConfirmation(input: EvaluationInput, result: PolicyResult) {
  const request = input.request;
  const analysis = result.analysis;
  if (request.category !== "run_command" || !analysis) return undefined;
  const sensitive = isSensitiveWorkplace(input);
  const install = analysis.commands.some(({ program, args }) => {
    const name = program
      .split(/[\\/]/)
      .at(-1)
      ?.replace(/\.exe$/i, "")
      .toLowerCase();
    const installer =
      /^(?:npm|pnpm|yarn|bun|pip\d*(?:\.\d+)?|uv|uvx|pipx|poetry|pdm|brew|apt|apt-get|dnf|yum|pacman|apk|conda|mamba|gem|cargo|go|winget|choco|scoop)$/;
    // Only the package manager's own subcommand counts: everything after `exec` / `run` / `--`
    // belongs to the program being run (`pnpm exec biome check`, `pnpm run x -- add`).
    const own = args.slice(
      0,
      ((index) => (index < 0 ? args.length : index))(
        args.findIndex((arg) => arg === "exec" || arg === "run" || arg === "--"),
      ),
    );
    // `pnpm exec` / `yarn exec` / `bun exec` run an already installed local binary; `npm exec`
    // fetches a missing package like npx, so it stays an install.
    const fetchingExec = name === "npm" && args.includes("exec");
    return (
      (installer.test(name ?? "") &&
        (fetchingExec ||
          own.some((arg) =>
            /^(?:i|install|ci|add|update|upgrade|sync|tool|dlx|create)$/.test(arg),
          ))) ||
      name === "uvx" ||
      name === "npx" ||
      (name === "yarn" && args.length === 0) ||
      (["uv", "pipx", "poetry", "pdm"].includes(name ?? "") &&
        args.some((arg) => arg === "run" || arg === "venv")) ||
      (/^python\d*(?:\.\d+)*$/.test(name ?? "") &&
        args.some(
          (arg, index) => arg === "-m" && /^(?:pip|ensurepip|venv)$/.test(args[index + 1] ?? ""),
        ))
    );
  });
  const allowedDomains = new Set(commandNetwork(input).domains);
  const grantedDomains = new Set(
    (input.grants ?? [])
      .filter((grant) => grant.revokedAt === null && grant.scope.kind === "domain")
      .map((grant) => (grant.scope.kind === "domain" ? grant.scope.domain : ""))
      .filter(Boolean),
  );
  // A local port is not a website: the sandbox refuses it or offers its own one-port card.
  const localPort = (domain: string) =>
    !!input.outsideReads &&
    isVerifiedSandbox(input.isolation) &&
    request.outsideSandbox !== true &&
    isLocalServiceHost(domain);
  const nonTelemetryDomains = analysis.domains.filter(
    (domain) => !isTelemetryHost(domain) && !localPort(domain),
  );
  const unknownGlobalRegistry = nonTelemetryDomains
    .map((domain) =>
      input.userGlobalRegistries?.find(
        (entry) => entry.host === domain && !allowedDomains.has(domain),
      ),
    )
    .find(Boolean);
  if (unknownGlobalRegistry) {
    result.userGlobalRegistry = unknownGlobalRegistry;
    result.domain = unknownGlobalRegistry.host;
    return USER_GLOBAL_REGISTRY_REASON;
  }
  const domainAutoAllowed = (domain: string) =>
    (!sensitive && isSandboxDefaultAllowedHost(domain)) || grantedDomains.has(domain);
  const hasUnallowedDomain = nonTelemetryDomains.some((domain) => !domainAutoAllowed(domain));
  if (install) {
    if (hasUnallowedDomain) return "command_network_confirmation";
    return "command_install_confirmation";
  }
  if (
    request.background ||
    analysis.warnings.includes("background_command") ||
    analysis.commands.some(({ program }) =>
      ["nohup", "setsid", "disown"].includes(program.split(/[\\/]/).at(-1) ?? ""),
    )
  )
    return "command_background_confirmation";
  if (
    analysis.network &&
    !readonlyDownload(input, analysis) &&
    ((analysis.domains.length === 0 && !nonTelemetryDomains.length) || hasUnallowedDomain)
  )
    return "command_network_confirmation";
  return undefined;
}

/**
 * A proven read-only download (`curl` GET/HEAD) to hosts the
 * command's network list allows is judged like reading a web page, by the network rules: every
 * host must be on the list the sandbox proxy enforces for commands (allowAll alone is not enough,
 * the bound automatic runs get) and the web level must not be "never". It then needs no separate
 * network card; the run-command level and grants decide as for any read-only command. Every
 * other network use keeps its card.
 */
export function readonlyDownload(input: EvaluationInput, analysis: CommandAnalysis | undefined) {
  if (input.request.category !== "run_command" || !analysis?.network || !analysis.readonly)
    return false;
  if (analysis.incomplete || !analysis.domains.length) return false;
  if (
    analysis.commands.some(
      ({ program }) => isNetworkProgram(program) && program.split(/[\\/]/u).at(-1) !== "curl",
    )
  )
    return false;
  if (effectiveLevel(input.settings.levels.web, input.botOverrides?.web) === "never") return false;
  const allowed = commandNetwork(input).domains;
  return analysis.domains.every((domain) => allowed.includes(domain));
}

/** As above, and the web level is "always": reading those sites needs no question at all. */
export function automaticDownload(input: EvaluationInput, analysis: CommandAnalysis | undefined) {
  return (
    readonlyDownload(input, analysis) &&
    effectiveLevel(input.settings.levels.web, input.botOverrides?.web) === "always"
  );
}

export function confirmCommand(result: PolicyResult, reason: string, trace: PolicyTrace) {
  result.decision = "ask";
  result.reason = reason;
  result.canRemember = false;
  delete result.grantScope;
  result.facts.push({ kind: "warning", value: reason });
  return trace.result(result, "boundary");
}
