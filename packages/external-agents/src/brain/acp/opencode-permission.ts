/**
 * How Pi Bot makes OpenCode ask before it changes files or runs commands. OpenCode allows both by
 * itself, and where it reads a stricter rule depends on its version:
 *
 * - 1.x reads `OPENCODE_PERMISSION`.
 * - 2.x no longer reads it. It takes a whole config document in `OPENCODE_CONFIG_CONTENT`, loaded
 *   after the person's own files, so their models, providers and keys stay as they are.
 */
import { isAgentVersionOld } from "@pibot/external-agents-contract";

const PERMISSION = {
  "*": "ask",
  // OpenCode's own default for reads, kept: secrets files still ask (Pi Bot judges the read).
  read: { "*": "allow", "*.env": "ask", "*.env.*": "ask", "*.env.example": "allow" },
  glob: "allow",
  grep: "allow",
  list: "allow",
  lsp: "allow",
  todowrite: "allow",
  task: "allow",
  skill: "allow",
  edit: "ask",
  bash: "ask",
};

export const OPENCODE_PERMISSION = JSON.stringify(PERMISSION);

/** The first version whose policies can demand a fresh answer for every call. */
const POLICY_VERSION = "2.4.4";
const ASK_POLICY = "experimental.tool.auto";

/**
 * The same choices as a policy, with 2.x's action names. A policy only ever tightens: unlike a
 * permission rule it cannot turn the person's own "deny" into a question, and their "allow", an
 * agent's own rules or a saved "always allow" cannot answer in Pi Bot's place. The last match in
 * a document decides, and `deny` here means "never without asking".
 */
const POLICIES = [
  { action: ASK_POLICY, resource: "*", effect: "deny" },
  ...["read", "glob", "grep", "list", "lsp", "todowrite", "subagent", "skill"].map((tool) => ({
    action: ASK_POLICY,
    resource: `${tool}:*`,
    effect: "allow",
  })),
  { action: ASK_POLICY, resource: "read:*.env", effect: "deny" },
  { action: ASK_POLICY, resource: "read:*.env.*", effect: "deny" },
  { action: ASK_POLICY, resource: "read:*.env.example", effect: "allow" },
];

type Config = Record<string, unknown>;

const isRecord = (value: unknown): value is Config =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The person's own document from the environment. It may hold their provider keys: it goes to their
 * own OpenCode and nowhere else. One with comments in it cannot be merged and is left out.
 */
function ownDocument(text: string | undefined): Config {
  if (!text) return {};
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

/** Pi Bot's rules, then what the person's own document refuses: the last match decides. */
function permissionRules(own: unknown) {
  const rules: Config = { ...PERMISSION };
  const entries = typeof own === "string" ? [["*", own] as const] : Object.entries(own ?? {});
  for (const [action, rule] of entries) {
    const before = rules[action] ?? "ask";
    const denied = isRecord(rule)
      ? Object.fromEntries(Object.entries(rule).filter(([, effect]) => effect === "deny"))
      : {};
    if (rule !== "deny" && !Object.keys(denied).length) continue;
    delete rules[action];
    rules[action] =
      rule === "deny" ? rule : { ...(isRecord(before) ? before : { "*": before }), ...denied };
  }
  return rules;
}

/** Which of the forms above an OpenCode of this version needs. */
export function openCodeForm(version: string | null | undefined) {
  // A build from the development branch calls itself 0.0.0 and may be either.
  const major = Number(/\b[vV]?(\d+)\.\d+\.\d+/.exec(version ?? "")?.[1] ?? 0);
  if (!major) return "unknown";
  if (major === 1) return "variable";
  return isAgentVersionOld(version, POLICY_VERSION) ? "rules" : "policy";
}

/**
 * The environment for an OpenCode of this version; `own` is the person's own
 * `OPENCODE_CONFIG_CONTENT`. 1.x gets nothing more: up to 1.17 it refuses to start on a setting it
 * does not know. A version Pi Bot could not read gets the plain rules alone, which each accepts.
 */
export function openCodeConfig(
  version: string | null | undefined,
  own?: string,
): Record<string, string> {
  const form = openCodeForm(version);
  if (form === "variable") return {};
  const document = (config: Config) => ({ OPENCODE_CONFIG_CONTENT: JSON.stringify(config) });
  if (form === "unknown") return document({ permission: PERMISSION });
  // OpenCode's own timers would run a stored command later, in a session Pi Bot never sees.
  // Recurring work goes through Pi Bot's routines, as with Claude.
  const config = { ...ownDocument(own), automations: false } as Config;
  if (form === "rules") {
    const { permissions, ...rest } = config;
    const denied = (Array.isArray(permissions) ? permissions : []).filter(
      (rule) => isRecord(rule) && rule.effect === "deny",
    );
    return document({
      ...rest,
      permission: permissionRules(config.permission),
      ...(denied.length ? { permissions: denied } : {}),
    });
  }
  const policies: unknown[] = Array.isArray(config.policies) ? config.policies : [];
  // Its older place, which OpenCode reads before `policies`.
  const older = isRecord(config.experimental) ? config.experimental.policies : undefined;
  // What the person themselves wants to be asked about comes last, so it is never loosened.
  const stricter = [...(Array.isArray(older) ? older : []), ...policies].filter(
    (policy) => isRecord(policy) && policy.action === ASK_POLICY && policy.effect === "deny",
  );
  return document({ ...config, policies: [...policies, ...POLICIES, ...stricter] });
}
