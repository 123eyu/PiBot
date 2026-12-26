import { stat } from "node:fs/promises";
import { join, win32 } from "node:path";
import type { BrainRedactor } from "@pibot/brain/kit";
import {
  type AgentBridgeEndpoint,
  type AliasFileSystem,
  type ConnectorServerStream,
  startExternalAgent,
} from "@pibot/execution";
import {
  agentAllowances,
  agentDescriptor,
  type CustomAgent,
  type ExternalAgentId,
} from "@pibot/external-agents-contract";
import { agentNodeVersion } from "../detect/npm-package.ts";
import { agentModelEndpoints, withEndpoints, wslAgentModelEndpoints } from "./model-endpoints.ts";
import { OPENCODE_PERMISSION, openCodeConfig } from "./opencode-permission.ts";

type NetworkProxy = { url: string };

/** What the capability needs from the brain host to start an agent process. */
/** Linux: placeholder names agent sandboxes may have left; cleaned at the next start. */
export const agentPlaceholderLedger = (dataDir: string) =>
  join(dataDir, "agent-placeholders.jsonl");

export interface LaunchDeps {
  dataDir: string;
  platform: "darwin" | "linux" | "win32";
  /** The brain's own, already reduced environment; only allowlisted names are copied. */
  env: Readonly<NodeJS.ProcessEnv>;
  userHome: string;
  tempDir: string;
  /** Packaged resources (ripgrep, seccomp helper); absent when running from the workspace. */
  resourcesDir?: string;
  /** Physical file access for link scans: Electron's own shows `.asar` files as folders. */
  aliasFileSystem?: AliasFileSystem;
  proxy?: () => NetworkProxy | undefined;
  redactor: BrainRedactor;
  /** Pi Bot's MCP bridge endpoint, once listening; the sandbox lets the agent reach it. */
  bridge?: () => AgentBridgeEndpoint | undefined;
  /** Recheck consent at spawn, after asynchronous path and agent discovery. */
  authorizeUnisolated?(input: LaunchInput): void;
  unisolatedStarted?(input: LaunchInput): void;
}

/**
 * Names an agent needs to find itself and its login, and nothing that carries a credential: Pi
 * Bot never hands its own API keys to an agent.
 */
const POSIX_ENV = ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "USER", "LOGNAME", "SHELL", "TERM"];
const WINDOWS_ENV = [
  "PATH",
  "PATHEXT",
  "SystemRoot",
  "SystemDrive",
  "windir",
  "ComSpec",
  "USERPROFILE",
  "USERNAME",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramData",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "TEMP",
  "TMP",
];

export function agentEnvironment(
  deps: LaunchDeps,
  extra: Record<string, string> = {},
  agentId?: ExternalAgentId,
  isolation: LaunchInput["isolation"] = "sandbox",
  openCodeVersion?: string | null,
) {
  const names = deps.platform === "win32" ? WINDOWS_ENV : POSIX_ENV;
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(deps.env))
    if (value !== undefined && names.some((name) => name.toUpperCase() === key.toUpperCase()))
      env[key] = value;
  if (deps.platform === "win32") env.USERPROFILE ??= deps.userHome;
  return {
    ...env,
    ...extra,
    ...(agentId && agentId !== "custom" ? agentDescriptor(agentId).environment : {}),
    // OpenCode defaults to allowing most actions without an ACP permission request. This
    // process-local override (opencode-permission.ts: 1.x and 2.x read different ones) sends edits,
    // commands, web fetch, web search and MCP calls to Pi Bot's policy and approvals, leaving its
    // own reads, searches and bookkeeping allowed, without changing the person's config.
    ...(agentId === "opencode" && (isolation === "sandbox" || deps.platform === "win32")
      ? {
          OPENCODE_PERMISSION,
          ...openCodeConfig(openCodeVersion, deps.env.OPENCODE_CONFIG_CONTENT),
        }
      : {}),
  };
}

/**
 * DeepSeek Harness reads these at start (its `dsh-base` profile). Its usage telemetry and the
 * collector it reports to stay off. Inside Pi Bot's sandbox its own one cannot start (macOS
 * cannot nest Seatbelt; bubblewrap cannot nest in SRT), so every command would fail: full access
 * hands the boundary to Pi Bot's sandbox, whose refusals Pi Bot then offers to run with approval.
 * Windows has no outer sandbox, so there it keeps its own (workspace writes, asking for more).
 */
function dshEnvironment(isolation: LaunchInput["isolation"]): Record<string, string> {
  return {
    DSH_TELEMETRY_DISABLED: "1",
    DSH_TELEMETRY_MODE: "DISABLED",
    ...(isolation === "sandbox" ? { DSH_PERMISSION_MODE: "danger-full-access" } : {}),
  };
}

export interface LaunchInput {
  agent: { id: ExternalAgentId; custom: CustomAgent | null };
  /** `program`: the user's installed agent; `adapter`: a pinned script run by Pi Bot's Node. */
  target:
    | {
        kind: "program";
        path: string;
        args: readonly string[];
        /** Read-only folders in Pi Bot's data the program reads (DeepSeek Harness's overlay). */
        readRoots?: readonly string[];
      }
    | {
        kind: "adapter";
        entry: string;
        folder: string;
        /** Further read-only folders in Pi Bot's data the adapter needs (Codex's launcher). */
        readRoots?: readonly string[];
      };
  cwd: string;
  writeRoots: readonly string[];
  /** Read-only folders strictly inside `writeRoots`, enforced as unwritable by the sandbox. */
  denyWriteRoots?: readonly string[];
  /** The agent Bot: its own default folder in Pi Bot's data may be a write root. */
  botId?: string;
  /** A group plan step: the group's default folder in Pi Bot's data may be a write root. */
  groupId?: string;
  isolation: "sandbox" | "unisolated";
  /** Detection runs `--version` with no network at all. */
  offline?: boolean;
  env?: Record<string, string>;
  /**
   * OpenCode: what `--version` said (null when unreadable), which decides how it is told to ask.
   * `reported` hears of another version the started program gave.
   */
  openCode?: { version: string | null; reported?(version: string): void };
  /** Windows: launch an external agent installed inside a WSL2 distribution. */
  wsl?: {
    distro: string;
    nodePath?: string;
    isNodeEntry?: boolean;
    appVersion?: string;
  };
  signal: AbortSignal;
}

export async function launchAgent(
  deps: LaunchDeps,
  input: LaunchInput,
): Promise<ConnectorServerStream> {
  const effectivePlatform = input.wsl ? "linux" : deps.platform;
  // Detection runs offline; a custom agent declares its own domains.
  const allowances =
    input.offline || input.agent.id === "custom"
      ? agentAllowances(input.agent, effectivePlatform)
      : withEndpoints(
          agentAllowances(input.agent, effectivePlatform),
          input.wsl
            ? await wslAgentModelEndpoints(input.agent.id, deps.env, input.wsl.distro, input.signal)
            : await agentModelEndpoints(input.agent.id, deps.userHome, deps.platform, input.signal),
        );
  const nodePackage =
    input.agent.id === "custom" ? undefined : agentDescriptor(input.agent.id).nodePackage;
  const nodeEntry = input.wsl
    ? input.target.kind === "program" && !!input.wsl.isNodeEntry
    : input.target.kind === "program" &&
      nodePackage &&
      (await agentNodeVersion(input.target.path, nodePackage, deps.platform)) !== undefined;
  // Detection (offline) never talks to Pi Bot; Windows and WSL have no local bridge socket.
  const bridge = input.offline || input.wsl ? undefined : deps.bridge?.();
  const kimiShell =
    !input.wsl && deps.platform === "win32" && input.agent.id === "kimi"
      ? Object.entries(deps.env).find(([name]) => name.toUpperCase() === "KIMI_SHELL_PATH")?.[1]
      : undefined;
  const kimiEnvironment: Record<string, string> =
    kimiShell &&
    win32.isAbsolute(kimiShell) &&
    win32.basename(kimiShell).toLowerCase() === "bash.exe" &&
    (await stat(kimiShell).catch(() => undefined))?.isFile()
      ? { KIMI_SHELL_PATH: kimiShell }
      : {};
  const stream = await startExternalAgent({
    platform: deps.platform,
    isolation: input.isolation,
    ...(input.wsl
      ? {
          wsl: {
            distro: input.wsl.distro,
            ...(input.wsl.nodePath ? { nodePath: input.wsl.nodePath } : {}),
            ...(input.wsl.appVersion ? { appVersion: input.wsl.appVersion } : {}),
          },
        }
      : {}),
    ...(deps.authorizeUnisolated
      ? { beforeUnisolatedSpawn: () => deps.authorizeUnisolated?.(input) }
      : {}),
    program:
      input.target.kind === "adapter"
        ? { kind: "node", script: input.target.entry, args: [] }
        : // Detection resolved the package's own entry script (detect.ts); Node runs it.
          nodeEntry
          ? { kind: "node", script: input.target.path, args: input.target.args }
          : { kind: "program", path: input.target.path, args: input.target.args },
    cwd: input.cwd,
    env: agentEnvironment(
      deps,
      {
        ...(input.agent.id === "dsh" ? dshEnvironment(input.isolation) : {}),
        ...input.env,
        ...kimiEnvironment,
      },
      input.agent.id,
      input.isolation,
      input.openCode?.version,
    ),
    sandbox: {
      agentKind: input.agent.id,
      systemHome: deps.userHome,
      env: deps.env,
      dataDir: deps.dataDir,
      writeRoots: input.writeRoots,
      ...(input.denyWriteRoots?.length ? { denyWriteRoots: input.denyWriteRoots } : {}),
      ...(input.botId ? { botId: input.botId } : {}),
      ...(input.groupId ? { groupId: input.groupId } : {}),
      readRoots:
        input.target.kind === "adapter"
          ? [input.target.folder, ...(input.target.readRoots ?? [])]
          : (input.target.readRoots ?? []),
      allowances: input.offline ? { ...allowances, network: [], loopbackPorts: [] } : allowances,
      ...(deps.proxy?.() ? { parentProxy: deps.proxy()?.url } : {}),
      tempDir: deps.tempDir,
      ...(deps.resourcesDir ? { resourcesDir: deps.resourcesDir } : {}),
      ...(deps.aliasFileSystem ? { aliasFileSystem: deps.aliasFileSystem } : {}),
      ...(bridge && input.isolation === "sandbox" ? { bridge } : {}),
    },
    tempDir: deps.tempDir,
    placeholderLedger: agentPlaceholderLedger(deps.dataDir),
    signal: input.signal,
    redactor: deps.redactor,
  });
  if (input.isolation === "unisolated") {
    try {
      deps.unisolatedStarted?.(input);
    } catch (error) {
      await stream.close();
      throw error;
    }
  }
  return stream;
}
