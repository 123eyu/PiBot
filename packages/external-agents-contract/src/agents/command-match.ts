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

export function agentCommandMatch(program: string, platform?: string) {
  const name = agentProgramName(program);
  const builtin = AGENTS.find(
    (agent) =>
      agent.commands.includes(name) ||
      (Object.hasOwn(knownAliases, name) && knownAliases[name] === agent.id),
  );
  const preset =
    AGENT_PRESET_IDS.find((id) => presetCommand(id, platform) === name) ??
    (Object.hasOwn(presetAliases, name) ? presetAliases[name] : undefined);
  return { builtin, preset };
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
  if (name === "cline" || name === "gemini") {
    const separator = args.indexOf("--");
    const flags = separator < 0 ? args : args.slice(0, separator);
    if (!flags.includes("--acp") && !(name === "gemini" && flags.includes("--experimental-acp")))
      return "needsAcpFlag";
  }
  return undefined;
}
