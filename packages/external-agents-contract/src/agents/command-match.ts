import { AGENTS, type KnownAgentId } from "./catalog.ts";
import { AGENT_PRESET_IDS, type AgentPresetId, presetCommand } from "./presets.ts";

const knownAliases: Readonly<Record<string, KnownAgentId>> = {
  agent: "cursor",
  antigravity: "antigravity",
  "deepseek-harness": "dsh",
};

const presetAliases: Readonly<Record<string, AgentPresetId>> = {
  amp: "amp",
  crush: "crush",
  kiro: "kiro",
  vibe: "vibe",
  zcode: "zcode",
};

export function agentProgramName(program: string) {
  return (program.trim().split(/[\\/]/).at(-1) ?? "")
    .replace(/\.(exe|cmd|bat|ps1)$/i, "")
    .toLowerCase();
}

export function agentCommandMatch(program: string, platform?: string, args?: readonly string[]) {
  const name = agentProgramName(program);
  // `npx @openai/codex` and similar name the built-in agent through the runner's arguments.
  const viaRunner = args ? rawAdapterCliAgent(name, args) : undefined;
  if (viaRunner)
    return {
      builtin: AGENTS.find((agent) => agent.id === viaRunner),
      preset: undefined,
      viaRunner: true,
    };
  const builtin = AGENTS.find(
    (agent) =>
      agent.commands.includes(name) ||
      (Object.hasOwn(knownAliases, name) && knownAliases[name] === agent.id),
  );
  const preset =
    AGENT_PRESET_IDS.find((id) => presetCommand(id, platform) === name) ??
    (Object.hasOwn(presetAliases, name) ? presetAliases[name] : undefined);
  return { builtin, preset, viaRunner: false };
}

export function customAgentCommandIssue(
  program: string,
  args: readonly string[],
  platform?: string,
) {
  const name = agentProgramName(program);
  if (platform === "win32" && name === "cmd") return "systemShell";
  if (platform === "win32" && /\.(bat|ps1)$/i.test(program.trim())) return "shellScript";
  // Codex and Claude Code CLIs do not speak ACP directly; spawning them as raw custom agents
  // fails with "stdin is not a terminal" or rejected flags instead of using Pi Bot's ACP adapter.
  if (name === "codex" || name === "claude") return "requiresBuiltinAdapter";
  if (rawAdapterCliAgent(name, args)) return "requiresBuiltinAdapter";
  if (name === "cline" || name === "gemini") {
    const separator = args.indexOf("--");
    const flags = separator < 0 ? args : args.slice(0, separator);
    if (!flags.includes("--acp") && !(name === "gemini" && flags.includes("--experimental-acp")))
      return "needsAcpFlag";
  }
  return undefined;
}

// Package runners and node can start the same raw CLIs; only the exact Codex / Claude Code
// packages are matched so their ACP adapters (codex-acp, claude-agent-acp) stay allowed.
const rawCliPackages: Readonly<Record<string, KnownAgentId>> = {
  codex: "codex",
  "@openai/codex": "codex",
  claude: "claude",
  "@anthropic-ai/claude-code": "claude",
  // Not the official package; people type it by mistake and would run someone else's program.
  "claude-code": "claude",
};
const packageRunners = new Set(["npx", "pnpx", "bunx"]);
const runnerSubcommands = new Set(["dlx", "x", "exec"]);

function packageName(spec: string) {
  const at = spec.lastIndexOf("@");
  return (at > 0 ? spec.slice(0, at) : spec).toLowerCase();
}

function rawCliPackage(spec: string): KnownAgentId | undefined {
  const name = packageName(spec);
  return Object.hasOwn(rawCliPackages, name) ? rawCliPackages[name] : undefined;
}

function rawAdapterCliAgent(name: string, args: readonly string[]): KnownAgentId | undefined {
  const operands = args.filter((arg) => !arg.startsWith("-"));
  if (packageRunners.has(name)) return rawCliPackage(operands[0] ?? "");
  const [sub, spec] = operands;
  if ((name === "pnpm" || name === "bun" || name === "yarn") && sub && runnerSubcommands.has(sub))
    return rawCliPackage(spec ?? "");
  if (name === "node" || name === "bun") {
    const script = (operands[0] ?? "").replaceAll("\\", "/").toLowerCase();
    if (script.includes("/@anthropic-ai/claude-code/")) return "claude";
    if (script.includes("/@openai/codex/") || /(?:^|\/)codex\.js$/.test(script)) return "codex";
  }
  return undefined;
}
