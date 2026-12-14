/**
 * Community ACP configurations shipped with Pi Bot. These invoke local programs only.
 * Install commands are text for the user to copy and run outside Pi Bot.
 */
export const AGENT_PRESET_IDS = [
  "goose",
  "kilo",
  "oh-my-pi",
  "hermes",
  "grok",
  "kiro",
  "vibe",
  "droid",
  "auggie",
  "command-code",
  "muse",
  "zcode",
  "crush",
  "amp",
  "autohand",
] as const;

export type AgentPresetId = (typeof AGENT_PRESET_IDS)[number];

interface AgentPreset {
  name: string;
  command: string;
  windowsCommand?: string;
  args: readonly string[];
  folders: readonly string[];
  domains: readonly string[];
  install: readonly string[];
  installWindows?: readonly string[];
  installUrl: string;
  /** Process-local vendor settings for the stock command. These never come from user input. */
  environment?: Readonly<Record<string, string>>;
}

export const AGENT_PRESETS: Readonly<Record<AgentPresetId, AgentPreset>> = {
  goose: {
    name: "Goose",
    command: "goose",
    args: ["acp"],
    folders: [".config/goose", ".local/share/goose"],
    domains: [],
    install: [
      "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash",
    ],
    installWindows: ["npm install -g @aaif/goose-acp"],
    installUrl:
      "https://github.com/aaif-goose/goose/blob/main/documentation/docs/getting-started/installation.md",
    // Goose otherwise runs tools without asking by default.
    environment: { GOOSE_MODE: "approve" },
  },
  kilo: {
    name: "Kilo Code",
    command: "kilo",
    args: ["acp"],
    folders: [".config/kilo", ".local/share/kilo"],
    domains: ["ai-gateway.kilo.ai", "api.kilo.ai"],
    install: ["npm install -g @kilocode/cli"],
    installUrl: "https://kilo.ai/docs/code-with-ai/platforms/cli",
  },
  "oh-my-pi": {
    name: "oh-my-pi",
    command: "omp",
    args: ["acp"],
    folders: [".omp"],
    domains: [],
    install: ["bun install -g @oh-my-pi/pi-coding-agent"],
    installUrl: "https://github.com/can1357/oh-my-pi#install",
    environment: { PI_NO_PTY: "1" },
  },
  hermes: {
    name: "Hermes Agent",
    command: "hermes",
    args: ["acp"],
    folders: [".hermes"],
    domains: [],
    install: [
      "curl -fsSL https://hermesagent.com/install.sh | bash",
      "cd ~/.hermes/hermes-agent && python -c \"import pm; pm.sync_venv(['acp'], explicit=True)\"",
    ],
    installWindows: ["iex (irm https://hermesagent.com/install.ps1)"],
    installUrl: "https://hermesagent.com/docs/user-guide/features/acp#installation",
  },
  grok: {
    name: "Grok Build",
    command: "grok",
    args: ["agent", "stdio"],
    folders: [".grok"],
    domains: ["api.x.ai"],
    install: ["curl -fsSL https://x.ai/cli/install.sh | bash"],
    installWindows: ["irm https://x.ai/cli/install.ps1 | iex"],
    installUrl: "https://github.com/xai-org/grok-build#installing-the-released-binary",
  },
  kiro: {
    name: "Kiro",
    command: "kiro-cli",
    args: ["acp"],
    folders: [".kiro"],
    domains: ["runtime.us-east-1.kiro.dev"],
    install: ["curl -fsSL https://cli.kiro.dev/install | bash"],
    installWindows: ["irm https://cli.kiro.dev/install.ps1 | iex"],
    installUrl: "https://kiro.dev/docs/getting-started/installation/#cli",
  },
  vibe: {
    name: "Mistral Vibe",
    command: "vibe-acp",
    args: [],
    folders: [".vibe"],
    domains: ["api.mistral.ai"],
    install: ["uv tool install --python 3.14 mistral-vibe"],
    installUrl: "https://github.com/mistralai/mistral-vibe#get-started",
  },
  droid: {
    name: "Factory Droid",
    command: "droid",
    args: ["exec", "--output-format", "acp-daemon"],
    folders: [".factory"],
    domains: ["api.factory.ai", "api.eu.factory.ai"],
    install: ["curl -fsSL https://app.factory.ai/cli | sh"],
    installWindows: ["npm install -g droid"],
    installUrl: "https://docs.factory.com/droid-cli/quickstart",
    environment: {
      DROID_DISABLE_AUTO_UPDATE: "true",
      FACTORY_DROID_AUTO_UPDATE_ENABLED: "false",
    },
  },
  auggie: {
    name: "Auggie",
    command: "auggie",
    args: ["--acp"],
    folders: [".augment"],
    domains: ["api.augmentcode.com"],
    install: ["npm install -g @augmentcode/auggie"],
    installUrl: "https://www.augmentcode.com/product/cli",
    environment: { AUGMENT_DISABLE_AUTO_UPDATE: "1" },
  },
  "command-code": {
    name: "Command Code",
    command: "cmd",
    // The vendor ships this alias so Windows never selects its own cmd.exe.
    windowsCommand: "cmdc",
    args: ["acp"],
    folders: [".commandcode"],
    domains: ["api.commandcode.ai"],
    install: ["npm install -g command-code"],
    installUrl: "https://commandcode.ai/docs/acp",
  },
  muse: {
    name: "Muse Code",
    command: "muse",
    args: ["acp"],
    folders: [".config/muse", ".local/share/muse"],
    domains: ["api.meta.ai"],
    install: ["curl -fsSL https://dev.meta.ai/install.sh | bash"],
    installWindows: ["irm https://dev.meta.ai/install.ps1 | iex"],
    installUrl: "https://dev.meta.ai/docs/muse-code",
  },
  zcode: {
    name: "ZCode",
    command: "zcode-acp-server",
    args: [],
    folders: [".zcode", ".config/zcode-acp"],
    domains: ["api.z.ai", "open.bigmodel.cn"],
    install: ["npm install -g zcode-acp-server"],
    installUrl: "https://github.com/william0wang/zcode-acp#install",
  },
  crush: {
    name: "Crush",
    command: "crush-acp",
    args: [],
    folders: [".config/crush", ".local/share/crush"],
    domains: [],
    install: ["npm install -g @charmland/crush", "npm install -g crush-acp"],
    installUrl: "https://www.npmjs.com/package/crush-acp",
  },
  amp: {
    name: "Amp",
    command: "amp-acp",
    args: [],
    folders: [".config/amp", ".local/share/amp"],
    domains: ["ampcode.com"],
    install: ["curl -fsSL https://ampcode.com/install.sh | bash", "npm install -g amp-acp"],
    installWindows: ["npm install -g amp-acp"],
    installUrl: "https://github.com/tao12345666333/amp-acp#installation",
  },
  autohand: {
    name: "Autohand Code",
    command: "autohand",
    args: ["--acp"],
    folders: [".autohand"],
    domains: ["api.autohand.ai", "inference.autohand.ai"],
    install: ["npm install -g autohand-cli"],
    installUrl: "https://github.com/autohandai/code-cli/blob/main/docs/guides/ACP.md",
    environment: { AUTOHAND_SKIP_UPDATE_CHECK: "1" },
  },
};

export function presetCommand(presetId: AgentPresetId, platform: string | undefined) {
  const preset = AGENT_PRESETS[presetId];
  return platform === "win32" ? (preset.windowsCommand ?? preset.command) : preset.command;
}

export function matchesPresetCommand(
  presetId: AgentPresetId,
  command: string,
  args: readonly string[],
) {
  const preset = AGENT_PRESETS[presetId];
  return (
    (command === preset.command || command === preset.windowsCommand) &&
    args.length === preset.args.length &&
    args.every((value, index) => value === preset.args[index])
  );
}
