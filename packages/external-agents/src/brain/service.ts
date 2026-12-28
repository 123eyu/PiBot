import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { type BrainRedactor, type LocalService, unusedAvatar } from "@pibot/brain/kit";
import { windowsInstalledPath, wslPath, wslSelectedSandboxDistro } from "@pibot/execution";
import {
  AGENT_PRESETS,
  AGENTS,
  type AgentBotSummary,
  type AgentDetection,
  AgentDetectionSchema,
  type AgentPresetId,
  type AgentSessionOptions,
  agentAllowances,
  agentDescriptor,
  type CustomAgent,
  customAgentCommandIssue,
  type DetectedAgent,
  type ExternalAgentId,
  isAgentVersionOld,
  isNoAskMode,
  type KnownAgentId,
  presetCommand,
  type WslDetectedAgent,
} from "@pibot/external-agents-contract";
import { type Bot, RpcError } from "@pibot/external-agents-contract/full";
import { AGENT_COLORS, AGENT_LOGOS } from "@pibot/external-agents-contract/logos";
import type { Logger } from "@pibot/observability";
import { containsPath } from "@pibot/policy";
import { BotsRepo, SettingsRepo, transaction } from "@pibot/storage";
import {
  type AgentBotRecord,
  type AgentPreferences,
  confirmationSubject,
  ExternalAgentBotsRepo,
  ExternalAgentConfirmationsRepo,
  ExternalAgentSessionsRepo,
  mergePreferences,
} from "../store/index.ts";
import { probeAccount } from "./account-probe.ts";
import {
  AgentModelRefused,
  AgentSessions,
  AgentStartError,
  applyModel,
  type OpenInput,
} from "./acp/agent-sessions.ts";
import { CLAUDE_NATIVE_SESSION_OPTIONS, CLAUDE_SESSION_OPTIONS } from "./acp/claude-options.ts";
import { codexMissingModel } from "./acp/codex-model-failure.ts";
import { dshDefaultModel, dshLaunchPatch, dshTarget } from "./acp/dsh-patch.ts";
import type { LaunchDeps } from "./acp/launch.ts";
import { agentModelEndpoints, wslAgentModelEndpoints } from "./acp/model-endpoints.ts";
import { withMode, withPreferences, withSetting } from "./acp/session-options.ts";
import { type AdapterAgent, AdapterStore, isAdapterAgent } from "./adapters/adapter-install.ts";
import { CODEX_MANAGED_APPROVALS } from "./adapters/codex-adapter-patch.ts";
import { CODEX_PROFILE_MODE, codexLauncher } from "./adapters/codex-launch.ts";
import { pibotMcpServer } from "./bridge/bridge-config.ts";
import { PibotBridge } from "./bridge/bridge-server.ts";
import { AgentDelegations } from "./delegation/delegations.ts";
import {
  agentPrograms,
  agentVersion,
  findAgentProgram,
  rankAgentPrograms,
  resolveCustomProgram,
  resolveKnownAgentProgram,
  VersionCache,
} from "./detect/detect.ts";
import { detectWslAgents, findWslAgentInstallations } from "./detect/wsl-detect.ts";
import { AgentRunError } from "./run/agent-run.ts";

/** A saved no-ask mode the user never confirmed (saved before 0.1.3 asked) is not applied. */
function unconfirmedMode(agentId: ExternalAgentId, preferences: AgentPreferences) {
  return (
    !!preferences.mode &&
    isNoAskMode(agentId, preferences.mode) &&
    preferences.modeConfirmed !== preferences.mode
  );
}

/**
 * The preferences a session opens with: without an unconfirmed no-ask mode, and without a Codex
 * mode saved before Pi Bot hid the ones that cannot run in its sandbox.
 */
function workingPreferences(
  agentId: ExternalAgentId,
  isolation: "sandbox" | "unisolated",
  preferences: AgentPreferences,
): AgentPreferences {
  if (!preferences.mode) return preferences;
  const hiddenCodexMode =
    agentId === "codex" && isolation === "sandbox" && preferences.mode !== CODEX_PROFILE_MODE;
  if (!hiddenCodexMode && !unconfirmedMode(agentId, preferences)) return preferences;
  const { mode: _hidden, modeConfirmed: _confirmed, ...rest } = preferences;
  return rest;
}

export interface ServiceDeps extends LaunchDeps {
  version: string;
  db: DatabaseSync;
  local: LocalService;
  logger: Logger;
  redactor: BrainRedactor;
  language(): "zh" | "en";
  /** The agent changed its options or commands outside a call (views refetch). */
  optionsChanged?(key: { botId: string; conversationId?: string }): void;
  statusChanged?(
    botId: string,
    status: import("@pibot/external-agents-contract").AgentAccountStatus,
  ): void;
}

type Key = { botId: string; conversationId: string };

export class ExternalAgentsService {
  readonly bots: ExternalAgentBotsRepo;
  readonly sessionsRepo: ExternalAgentSessionsRepo;
  readonly confirmations: ExternalAgentConfirmationsRepo;
  readonly adapters: AdapterStore;
  readonly sessions: AgentSessions;
  /** Work other Bots handed to an agent Bot, by the agent run doing it. */
  readonly delegations = new AgentDelegations();
  /** Pi Bot's own MCP server for the agents' sessions. */
  readonly bridge: PibotBridge;
  private readonly accountStatuses = new Map<
    string,
    import("@pibot/external-agents-contract").AgentAccountStatus
  >();

  // Keep the last initialize result even after the process idles out.
  private readonly imageCapabilities = new Map<string, boolean>();

  constructor(private readonly deps: ServiceDeps) {
    this.bots = new ExternalAgentBotsRepo(deps.db);
    this.sessionsRepo = new ExternalAgentSessionsRepo(deps.db);
    this.confirmations = new ExternalAgentConfirmationsRepo(deps.db);
    this.adapters = new AdapterStore(deps.dataDir, deps.proxy, deps.logger);
    this.versions = new VersionCache(join(deps.dataDir, "runtimes", "agent-versions.json"));
    this.bridge = new PibotBridge({
      platform: deps.platform,
      tempDir: deps.tempDir,
      local: deps.local,
      log: (level, entry) =>
        deps.logger[level](JSON.stringify({ module: "external-agents", ...entry })),
    });
    const bridge = this.bridge;
    this.sessions = new AgentSessions(
      {
        ...deps,
        version: deps.version,
        bridge: () => bridge.endpoint(),
        sessionBridge: {
          open: (key) => {
            const address = bridge.current;
            if (!address) return undefined;
            const token = bridge.issue(key);
            const server = pibotMcpServer(address, token);
            if (server) return { token, servers: [server] };
            bridge.revoke(token);
            return undefined;
          },
          revoke: (token) => bridge.revoke(token),
        },
      },
      (entry) => deps.logger.info(JSON.stringify({ module: "external-agents", ...entry })),
      (key, options) => {
        this.sessionsRepo.saveOptions(key.botId, key.conversationId, options);
        this.rememberBotOptions(key.botId, options);
        deps.optionsChanged?.(key);
      },
      (botId, acceptsImages) => this.rememberImageCapability(botId, acceptsImages),
    );
  }

  private rememberImageCapability(botId: string, acceptsImages: boolean) {
    if (this.imageCapabilities.get(botId) === acceptsImages) return;
    this.imageCapabilities.set(botId, acceptsImages);
    this.deps.optionsChanged?.({ botId });
  }

  acceptsImages(botId: string): boolean | null {
    return this.imageCapabilities.get(botId) ?? null;
  }

  accountStatus(botId: string) {
    return (
      this.accountStatuses.get(botId) ?? {
        kind: "unknown" as const,
        checkedAt: null,
        command: null,
      }
    );
  }

  rememberAccountStatus(
    botId: string,
    kind: "unknown" | "login_required" | "quota" | "version_incompatible",
    command: string | null = null,
  ) {
    const record = this.bots.get(botId);
    command ??=
      record && record.agentId !== "custom" ? agentDescriptor(record.agentId).loginCommand : null;
    const status = { kind, checkedAt: new Date().toISOString(), command } as const;
    this.accountStatuses.set(botId, status);
    this.deps.statusChanged?.(botId, status);
  }

  private readonly statusAttempts = new Map<string, number>();
  private readonly statusPending = new Set<string>();

  async checkAccount(botId: string, signal: AbortSignal, force = false) {
    if (this.statusPending.has(botId)) return this.accountStatus(botId);
    if (!force && Date.now() - (this.statusAttempts.get(botId) ?? 0) < 600_000)
      return this.accountStatus(botId);
    const record = this.bots.get(botId);
    if (!record) throw new RpcError(-32602, "Unknown agent Bot");
    this.statusAttempts.set(botId, Date.now());
    this.statusPending.add(botId);
    const prior = this.accountStatus(botId);
    const deadline = AbortSignal.any([
      signal,
      this.deps.local.shutdown.signal,
      AbortSignal.timeout(15_000),
    ]);
    try {
      const isolation = this.isolation(record);
      if (isolation !== "sandbox" && isolation !== "unisolated") return prior;
      if (record.agentId === "custom") return prior;
      if (record.wslDistro) {
        const installs = await findWslAgentInstallations(
          this.deps,
          record.wslDistro,
          record.agentId,
          deadline,
        );
        const chosen = this.chosenProgram(botId);
        const install = (chosen && installs.find((i) => i.program === chosen)) || installs[0];
        if (!install) return prior;
        if (agentDescriptor(record.agentId).minimumVersion) {
          if (force) await this.probeDefaultOptions(record, deadline);
          return this.accountStatus(botId);
        }
        const kind = await probeAccount(
          this.deps,
          record.agentId,
          install.program,
          deadline,
          isolation,
          botId,
          {
            distro: install.distro,
            ...(install.nodePath ? { nodePath: install.nodePath } : {}),
            isNodeEntry: install.isNodeEntry,
            appVersion: this.deps.version,
          },
        );
        if (this.accountStatus(botId).checkedAt === prior.checkedAt) {
          if (kind === "login_required") this.rememberAccountStatus(botId, kind);
          else if (
            kind === "signed_in" &&
            (prior.kind === "login_required" || prior.kind === "unknown")
          )
            this.rememberAccountStatus(botId, "unknown");
        }
        return this.accountStatus(botId);
      }
      const program = await this.program(record, deadline);
      if (!program) return prior;
      if (agentDescriptor(record.agentId).minimumVersion) {
        if (force) await this.probeDefaultOptions(record, deadline);
        return this.accountStatus(botId);
      }
      const kind = await probeAccount(
        this.deps,
        record.agentId,
        program,
        deadline,
        isolation,
        botId,
      );
      // A concurrent completed run is newer evidence than this probe.
      if (this.accountStatus(botId).checkedAt === prior.checkedAt) {
        // Unsupported status queries provide no new evidence. A positive sign-in only proves
        // login, not quota or protocol compatibility; a completed ACP turn clears those.
        if (kind === "login_required") this.rememberAccountStatus(botId, kind);
        else if (
          kind === "signed_in" &&
          (prior.kind === "login_required" || prior.kind === "unknown")
        )
          this.rememberAccountStatus(botId, "unknown");
      }
    } catch {
      // Unsupported CLI versions, cancellation and inaccessible credentials prove no account state.
    } finally {
      this.statusPending.delete(botId);
    }
    return this.accountStatus(botId);
  }

  strictSandbox() {
    return new SettingsRepo(this.deps.db).get().strictSandbox === true;
  }

  confirmationKey(record: Pick<AgentBotRecord, "botId" | "agentId" | "custom" | "wslDistro">) {
    return confirmationSubject(record, record.botId, this.deps.platform !== "win32");
  }

  private wslSandboxDistro: string | null = null;

  wslScanConsented() {
    return this.deps.platform === "win32" && this.confirmations.wslScanConsented();
  }

  isWslSandboxDistro(distro: string | undefined) {
    return (
      !!distro &&
      this.wslSandboxDistro !== null &&
      this.wslSandboxDistro.toLowerCase() === distro.toLowerCase()
    );
  }

  /** Registry + state file only (never wakes a distro). */
  async refreshWslSandboxDistro(signal: AbortSignal) {
    if (this.deps.platform !== "win32") return null;
    this.wslSandboxDistro = await wslSelectedSandboxDistro(
      this.deps.dataDir,
      this.deps.env,
      signal,
    ).catch(() => this.wslSandboxDistro);
    return this.wslSandboxDistro;
  }

  hasNoAskPreference(record: AgentBotRecord) {
    return [
      this.bots.defaults(record.botId).preferences,
      ...this.sessionsRepo.preferences(record.botId),
    ].some(
      ({ mode, modeConfirmed }) =>
        !!mode && (mode === modeConfirmed || isNoAskMode(record.agentId, mode)),
    );
  }

  isolation(
    record: Pick<AgentBotRecord, "botId" | "agentId" | "custom" | "wslDistro">,
  ): "sandbox" | "unisolated" | "unconfirmed" | "unavailable" {
    if (record.wslDistro) {
      if (this.isWslSandboxDistro(record.wslDistro)) {
        return !this.strictSandbox() && this.confirmations.confirmed(this.confirmationKey(record))
          ? "unisolated"
          : "sandbox";
      }
      if (this.strictSandbox()) return "unavailable";
      return this.confirmations.confirmed(this.confirmationKey(record))
        ? "unisolated"
        : "unconfirmed";
    }
    if (this.deps.platform === "win32") {
      if (this.strictSandbox()) return "unavailable";
      return this.confirmations.confirmed(this.confirmationKey(record))
        ? "unisolated"
        : "unconfirmed";
    }
    return !this.strictSandbox() && this.confirmations.confirmed(this.confirmationKey(record))
      ? "unisolated"
      : "sandbox";
  }

  platformIsolation() {
    return this.deps.platform === "win32" ? ("unisolated" as const) : ("sandbox" as const);
  }

  async program(
    record: Pick<AgentBotRecord, "agentId" | "custom" | "program"> & { botId?: string },
    signal?: AbortSignal,
  ) {
    if (record.agentId === "custom")
      return record.custom ? resolveCustomProgram(record.custom, this.deps) : undefined;
    const chosen = record.botId ? this.bots.defaults(record.botId).preferences.program : undefined;
    if (typeof chosen === "string") {
      const installed = await agentPrograms(record.agentId, this.deps, undefined, signal);
      return installed.includes(chosen) ? chosen : undefined;
    }
    if (chosen === undefined && record.program)
      return resolveKnownAgentProgram(record.agentId, record.program, this.deps, signal);
    return findAgentProgram(
      record.agentId,
      this.deps,
      undefined,
      signal,
      this.versions,
      this.confirmations.confirmed(record.agentId),
    );
  }

  async installations(id: KnownAgentId, signal: AbortSignal, registeredPath?: readonly string[]) {
    return rankAgentPrograms(
      id,
      this.deps,
      await agentPrograms(id, this.deps, registeredPath, signal),
      signal,
      this.versions,
      this.confirmations.confirmed(id),
    );
  }

  chosenProgram(botId: string) {
    const preference = this.bots.defaults(botId).preferences.program;
    return preference !== undefined ? preference : (this.bots.get(botId)?.program ?? null);
  }

  async chooseProgram(record: AgentBotRecord, program: string | null, signal: AbortSignal) {
    if (record.agentId === "custom") throw new RpcError(-32602, "agent_unavailable");
    if (program) {
      const available = record.wslDistro
        ? (
            await findWslAgentInstallations(this.deps, record.wslDistro, record.agentId, signal)
          ).map((item) => item.program)
        : await agentPrograms(record.agentId, this.deps, undefined, signal);
      if (!available.includes(program)) throw new RpcError(-32602, "agent_unavailable");
    }
    signal.throwIfAborted();
    if (program === this.chosenProgram(record.botId)) return;
    transaction(this.deps.db, () => {
      this.bots.setDefault(record.botId, { program });
      this.bots.saveOptions(record.botId, null);
    });
    this.optionRefreshAttempted.delete(record.botId);
    this.statusAttempts.delete(record.botId);
    await this.sessions.retireBot(record.botId);
    this.deps.optionsChanged?.({ botId: record.botId });
  }

  async detectPreset(presetId: AgentPresetId) {
    return !!(await resolveCustomProgram(
      { presetId, command: presetCommand(presetId, this.deps.platform) },
      this.deps,
    ));
  }

  async detectCommand(command: string) {
    return !!(await resolveCustomProgram({ command }, this.deps));
  }

  private readonly versions: VersionCache;
  private lastDetection?: AgentDetection;
  private detecting?: Promise<AgentDetection>;
  private detectionWrite?: Promise<void>;

  /**
   * The last result at once (memory, else the copy kept in Pi Bot's data) and a background
   * refresh; `onChange` hears a refresh that differs. Without any earlier result it waits.
   */
  async detection(onChange: (result: AgentDetection) => void, refresh = false) {
    const known = this.lastDetection ?? (await this.storedDetection());
    const fresh = this.refreshDetection(onChange);
    if (known && !refresh) {
      fresh.catch(() => undefined);
      return known;
    }
    return fresh;
  }

  /** One detection at a time; a caller that arrives meanwhile shares it. */
  refreshDetection(onChange: (result: AgentDetection) => void) {
    this.detecting ??= (async () => {
      try {
        const before = this.lastDetection ?? (await this.storedDetection());
        const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(60_000)]);
        signal.throwIfAborted();
        const consented = this.wslScanConsented();
        const [agents, wsl] = await Promise.all([
          this.detect(signal),
          detectWslAgents(this.deps, consented, signal).catch(() => undefined),
        ]);
        signal.throwIfAborted();
        if (wsl) this.wslSandboxDistro = wsl.sandboxDistro;
        const wslAgents: WslDetectedAgent[] | undefined =
          wsl && consented
            ? await Promise.all(
                wsl.installs.map(async (item) => {
                  const descriptor = agentDescriptor(item.agentId);
                  const adapter = isAdapterAgent(item.agentId)
                    ? {
                        version: this.adapters.manifest(item.agentId).version,
                        bytes:
                          descriptor.launch.kind === "adapter"
                            ? descriptor.launch.adapter.bytes
                            : 0,
                        installed: await this.adapters.installed(item.agentId),
                      }
                    : null;
                  return {
                    agentId: item.agentId,
                    distro: item.distro,
                    program: item.program,
                    version: item.version,
                    adapter,
                    sandboxed: item.sandboxed,
                    confirmedUnisolated: false,
                    nodeAvailable: !!item.nodePath,
                  };
                }),
              )
            : undefined;
        const result: AgentDetection = {
          isolation: this.platformIsolation(),
          agents,
          ...(wsl
            ? {
                wslScan: {
                  available: wsl.available,
                  consented,
                  distros: wsl.distros,
                  sandboxDistro: wsl.sandboxDistro,
                },
              }
            : {}),
          ...(wslAgents ? { wslAgents } : {}),
        };
        signal.throwIfAborted();
        this.lastDetection = result;
        if (JSON.stringify(before) !== JSON.stringify(result)) {
          this.detectionWrite = this.storeDetection(result).catch(() => undefined);
          await this.detectionWrite;
          if (!this.lifetime.signal.aborted) onChange(result);
        }
        return result;
      } finally {
        this.detecting = undefined;
      }
    })();
    return this.detecting;
  }

  async setWslScan(enabled: boolean, onChange: (result: AgentDetection) => void) {
    this.confirmations.setWslScanConsented(enabled);
    this.lastDetection = undefined;
    return this.refreshDetection(onChange);
  }

  private detectionFile() {
    return join(this.deps.dataDir, "runtimes", "agent-detection.json");
  }
  private async storedDetection() {
    const text = await readFile(this.detectionFile(), "utf8").catch(() => undefined);
    if (!text) return undefined;
    try {
      return AgentDetectionSchema.parse(JSON.parse(text));
    } catch {
      // A damaged copy is only a cache: the next detection replaces it.
      return undefined;
    }
  }
  private async storeDetection(result: AgentDetection) {
    const file = this.detectionFile();
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(result), { mode: 0o600 });
    await rename(temporary, file);
  }

  async detect(signal: AbortSignal): Promise<DetectedAgent[]> {
    const registeredPath =
      this.deps.platform === "win32"
        ? await windowsInstalledPath(this.deps.env, signal)
        : undefined;
    return Promise.all(AGENTS.map((agent) => this.detectOne(agent.id, signal, registeredPath)));
  }

  async detectOne(
    id: KnownAgentId,
    signal: AbortSignal,
    registeredPath?: readonly string[],
    selection?: {
      program: string | null;
      installations: Awaited<ReturnType<ExternalAgentsService["installations"]>>;
    },
  ): Promise<DetectedAgent> {
    const agent = agentDescriptor(id);
    const installs =
      selection?.installations ?? (await this.installations(id, signal, registeredPath));
    const active = selection?.program
      ? installs.find((install) => install.program === selection.program)
      : installs[0];
    const adapter = isAdapterAgent(id)
      ? {
          version: this.adapters.manifest(id).version,
          bytes: agent.launch.kind === "adapter" ? agent.launch.adapter.bytes : 0,
          installed: await this.adapters.installed(id),
        }
      : null;
    signal.throwIfAborted();
    return {
      agentId: id,
      installed: !!active,
      program: active?.program ?? null,
      version: active?.version ?? null,
      adapter,
      confirmedUnisolated: this.confirmations.confirmed(id),
    };
  }

  summary(record: AgentBotRecord): AgentBotSummary | undefined {
    const bot = new BotsRepo(this.deps.db).get(record.botId);
    if (!bot) return undefined;
    return {
      botId: record.botId,
      shareUserMemory: this.bots.defaults(record.botId).preferences.shareUserMemory === true,
      shareScopedMemory: this.bots.defaults(record.botId).preferences.shareScopedMemory === true,
      name: bot.name,
      agentId: record.agentId,
      custom: record.custom,
      adapterVersion: record.adapterVersion,
      confirmedUnisolated: this.confirmations.confirmed(this.confirmationKey(record)),
      ...(this.sessions.hasUnisolated(record.botId, true) ? { runningUnisolated: true } : {}),
      ...(record.wslDistro
        ? {
            wslDistro: record.wslDistro,
            wslSandboxed: this.isWslSandboxDistro(record.wslDistro),
          }
        : {}),
    };
  }

  /** What the profile shows, including the model address read from the agent's own config. */
  async allowanceView(record: AgentBotRecord, signal?: AbortSignal) {
    const platform = record.wslDistro ? "linux" : this.deps.platform;
    const allowances = agentAllowances({ id: record.agentId, custom: record.custom }, platform);
    const endpoints =
      record.agentId === "custom"
        ? { domains: [], loopbackPorts: [] }
        : record.wslDistro
          ? await wslAgentModelEndpoints(
              record.agentId,
              this.deps.env,
              record.wslDistro,
              signal ?? AbortSignal.timeout(8_000),
            )
          : await agentModelEndpoints(
              record.agentId,
              this.deps.userHome,
              this.deps.platform,
              signal,
            );
    return {
      readWrite: [...allowances.readWrite].map((path) => `~/${path}`),
      readOnly: [...allowances.readOnly].map((path) => `~/${path}`),
      network: [...allowances.network],
      unixSockets: [...allowances.unixSockets],
      modelEndpoints: [
        ...endpoints.domains,
        ...endpoints.loopbackPorts.map((port) => `localhost:${port}`),
      ],
    };
  }

  async createBot(
    params: {
      agentId: ExternalAgentId;
      name?: string;
      custom?: CustomAgent;
      program?: string;
      wslDistro?: string;
    },
    onCreate?: (record: AgentBotRecord) => void,
  ) {
    if (
      (params.agentId === "custom") !== !!params.custom ||
      (params.custom && (params.program || params.wslDistro))
    )
      throw new AgentRunError("agent_unavailable");
    let resolvedProgram: string | undefined;
    let resolvedDistro: string | undefined;
    if (params.wslDistro) {
      if (this.deps.platform !== "win32" || params.agentId === "custom")
        throw new AgentRunError("agent_unavailable");
      const signal = AbortSignal.timeout(20_000);
      await this.refreshWslSandboxDistro(signal);
      const installs = await findWslAgentInstallations(
        this.deps,
        params.wslDistro,
        params.agentId,
        signal,
      );
      const picked = params.program
        ? installs.find((item) => item.program === params.program)
        : installs[0];
      if (!picked) throw new AgentRunError("agent_unavailable");
      if (isAdapterAgent(params.agentId) && !picked.nodePath)
        throw new AgentRunError("agent_unavailable");
      resolvedProgram = picked.program;
      resolvedDistro = picked.distro;
    } else {
      const record = {
        agentId: params.agentId,
        custom: params.custom ?? null,
        program: params.program,
      };
      resolvedProgram = await this.program(record);
      if (!resolvedProgram) throw new AgentRunError("agent_unavailable");
    }
    if (isAdapterAgent(params.agentId) && !(await this.adapters.installed(params.agentId)))
      throw new AgentRunError("agent_unavailable");
    const descriptor = params.agentId === "custom" ? undefined : agentDescriptor(params.agentId);
    const displayName = params.name ?? params.custom?.name ?? descriptor?.name ?? "Agent";
    const zh = this.deps.language() === "zh";
    const description = zh
      ? `外部 Agent：用你电脑上的 ${displayName}，用它自己的账号写代码、改文件、跑命令`
      : `External agent: runs your own ${displayName} with its own account to write code, edit files and run commands`;
    const repo = new BotsRepo(this.deps.db);
    const bot = transaction(this.deps.db, () => {
      const created = repo.create({
        kind: "agent",
        name: this.deps.redactor.redact(displayName),
        systemPrompt: "",
        description,
        isMain: false,
        ...unusedAvatar(new Set()),
        ...(descriptor ? { avatarColor: AGENT_COLORS[descriptor.id] } : {}),
        ...(descriptor && descriptor.id in AGENT_LOGOS
          ? { avatarImage: AGENT_LOGOS[descriptor.id as keyof typeof AGENT_LOGOS] }
          : {}),
        modelProvider: null,
        modelId: null,
        thinkingLevel: "off",
        permissionOverrides: {},
        // Optional extraction uses Pi Bot chat records, so requires separate user consent.
        memoryMode: "ask",
        memoryExtraction: false,
      });
      const agentBot = {
        botId: created.id,
        agentId: params.agentId,
        custom: params.custom ?? null,
        ...(resolvedDistro
          ? { program: resolvedProgram, wslDistro: resolvedDistro }
          : params.program
            ? { program: params.program }
            : {}),
        adapterVersion: isAdapterAgent(params.agentId)
          ? this.adapters.manifest(params.agentId).version
          : null,
      };
      this.bots.create(agentBot);
      onCreate?.(agentBot);
      return created;
    });
    return bot;
  }

  private async launchTarget(
    record: AgentBotRecord,
    signal: AbortSignal,
    isolation: "sandbox" | "unisolated",
  ) {
    if (record.wslDistro) {
      if (this.deps.platform !== "win32" || record.agentId === "custom")
        throw new AgentRunError("agent_unavailable");
      const installs = await findWslAgentInstallations(
        this.deps,
        record.wslDistro,
        record.agentId,
        signal,
      );
      const chosen = this.chosenProgram(record.botId);
      const picked =
        (chosen ? installs.find((item) => item.program === chosen) : undefined) ?? installs[0];
      if (!picked) throw new AgentRunError("agent_unavailable");
      const descriptor = agentDescriptor(record.agentId);
      if (descriptor.minimumVersion && isAgentVersionOld(picked.version, descriptor.minimumVersion))
        throw new AgentStartError("agent_version_incompatible");
      const wsl = {
        distro: picked.distro,
        ...(picked.nodePath ? { nodePath: picked.nodePath } : {}),
        isNodeEntry: picked.isNodeEntry,
        appVersion: this.deps.version,
      };
      if (record.agentId === "dsh" && descriptor.launch.kind === "native") {
        const overlay = await dshLaunchPatch(this.deps.dataDir);
        return {
          target: {
            kind: "program" as const,
            path: picked.program,
            args: ["--patch", wslPath(overlay.path), ...descriptor.launch.args],
            readRoots: [overlay.folder],
          },
          env: {},
          wsl,
        };
      }
      if (descriptor.launch.kind === "native") {
        return {
          target: {
            kind: "program" as const,
            path: picked.program,
            args:
              isolation === "sandbox"
                ? descriptor.launch.args
                : this.nativeArgs(record.agentId, descriptor.launch.args, true),
          },
          env: {},
          ...(record.agentId === "opencode" ? { openCode: { version: picked.version } } : {}),
          wsl,
        };
      }
      const agent = record.agentId as AdapterAgent;
      if (!(await this.adapters.installed(agent)) || !picked.nodePath)
        throw new AgentRunError("agent_unavailable");
      const env: Record<string, string> = {
        [descriptor.launch.adapter.programEnv]: picked.program,
      };
      const readRoots: string[] = [];
      if (record.agentId === "codex")
        env[CODEX_MANAGED_APPROVALS] = isolation === "unisolated" ? "native" : "outer";
      if (record.agentId === "codex" && isolation === "sandbox") {
        const launcher = await codexLauncher(this.deps.dataDir, picked.program);
        env[descriptor.launch.adapter.programEnv] = wslPath(launcher.path);
        env.INITIAL_AGENT_MODE = CODEX_PROFILE_MODE;
        readRoots.push(launcher.folder);
      }
      return {
        target: {
          kind: "adapter" as const,
          entry: this.adapters.entry(agent),
          folder: this.adapters.folder(agent),
          ...(readRoots.length ? { readRoots } : {}),
        },
        env,
        wsl,
      };
    }
    if (
      record.agentId === "custom" &&
      record.custom &&
      customAgentCommandIssue(record.custom.command, record.custom.args, this.deps.platform) ===
        "needsAcpFlag"
    ) {
      // A plain CLI may treat the ACP initialize frame on its stdin as a one-shot prompt.
      throw new AgentStartError("agent_failed", { startReason: "arguments" });
    }
    const program = await this.program(record, signal);
    if (!program) throw new AgentRunError("agent_unavailable");
    if (record.agentId === "custom") {
      const presetId = record.custom?.presetId;
      return {
        target: { kind: "program" as const, path: program, args: record.custom?.args ?? [] },
        env: { ...(presetId ? AGENT_PRESETS[presetId].environment : undefined) },
        wsl: undefined,
      };
    }
    const descriptor = agentDescriptor(record.agentId);
    if (descriptor.minimumVersion) {
      const version = await agentVersion(
        this.deps,
        record.agentId,
        program,
        signal,
        this.versions,
        this.confirmations.confirmed(record.agentId),
      );
      if (isAgentVersionOld(version, descriptor.minimumVersion))
        throw new AgentStartError("agent_version_incompatible");
    }
    if (record.agentId === "dsh" && descriptor.launch.kind === "native")
      return {
        target: await dshTarget(this.deps, program, descriptor.launch.args),
        env: {},
        wsl: undefined,
      };
    if (descriptor.launch.kind === "native")
      return {
        target: {
          kind: "program" as const,
          path: program,
          args:
            isolation === "sandbox"
              ? descriptor.launch.args
              : this.nativeArgs(record.agentId, descriptor.launch.args),
        },
        env: {},
        ...(record.agentId === "opencode"
          ? {
              openCode: {
                version: await agentVersion(
                  this.deps,
                  record.agentId,
                  program,
                  signal,
                  this.versions,
                  this.confirmations.confirmed(record.agentId),
                ),
                reported: (version: string) =>
                  void VersionCache.key(program)
                    .then((key) => this.versions.set(key, version))
                    .catch(() => undefined),
              },
            }
          : {}),
        wsl: undefined,
      };
    const agent = record.agentId as AdapterAgent;
    if (!(await this.adapters.installed(agent))) throw new AgentRunError("agent_unavailable");
    const env: Record<string, string> = { [descriptor.launch.adapter.programEnv]: program };
    const readRoots: string[] = [];
    if (record.agentId === "codex")
      env[CODEX_MANAGED_APPROVALS] = isolation === "unisolated" ? "native" : "outer";
    if (record.agentId === "codex" && isolation === "sandbox") {
      const launcher = await codexLauncher(this.deps.dataDir, program);
      env[descriptor.launch.adapter.programEnv] = launcher.path;
      env.INITIAL_AGENT_MODE = CODEX_PROFILE_MODE;
      readRoots.push(launcher.folder);
    }
    return {
      target: {
        kind: "adapter" as const,
        entry: this.adapters.entry(agent),
        folder: this.adapters.folder(agent),
        ...(readRoots.length ? { readRoots } : {}),
      },
      env,
      wsl: undefined,
    };
  }

  private nativeArgs(agentId: ExternalAgentId, args: readonly string[], posixGuest = false) {
    if (this.deps.platform === "win32" && !posixGuest) return args;
    // These flags were injected by Pi Bot to avoid nesting the vendor's protection.
    if (agentId === "cursor")
      return args.filter((arg) => arg !== "--sandbox" && arg !== "disabled");
    if (agentId === "qwen")
      return args.filter((arg) => arg !== "--approval-mode" && arg !== "default");
    return args;
  }

  async openProcess(
    record: AgentBotRecord,
    _bot: Bot,
    input: {
      conversationId: string;
      cwd: string;
      writeRoots: readonly string[];
      denyWriteRoots?: readonly string[];
      isolation: "sandbox" | "unisolated";
      /** A group plan step: the group's own default folder may be the write root. */
      groupId?: string;
      signal: AbortSignal;
    },
  ) {
    const key = { botId: record.botId, conversationId: input.conversationId };
    const stored = this.sessionsRepo.get(key.botId, key.conversationId);
    // Listening before the first launch: the sandbox can only admit an endpoint that exists.
    await this.bridge.start();
    const open = async () => {
      const launch = await this.launchTarget(record, input.signal, input.isolation);
      const defaultModel = record.agentId === "dsh" ? await dshDefaultModel(this.deps) : undefined;
      const defaultMode =
        record.agentId === "custom" || input.isolation === "unisolated"
          ? undefined
          : agentDescriptor(record.agentId).defaultMode;
      const options: OpenInput = {
        key,
        agentId: record.agentId,
        launch: {
          agent: { id: record.agentId, custom: record.custom },
          target: launch.target,
          env: launch.env,
          cwd: input.cwd,
          writeRoots: input.writeRoots,
          ...(input.denyWriteRoots?.length ? { denyWriteRoots: input.denyWriteRoots } : {}),
          botId: record.botId,
          ...(input.groupId ? { groupId: input.groupId } : {}),
          isolation: input.isolation,
          ...("openCode" in launch ? { openCode: launch.openCode } : {}),
          ...(launch.wsl ? { wsl: launch.wsl } : {}),
        },
        ...(stored?.sessionId ? { stored: { sessionId: stored.sessionId, cwd: stored.cwd } } : {}),
        // The topic's own picks over the Bot's defaults for new topics.
        preferences: workingPreferences(
          record.agentId,
          input.isolation,
          mergePreferences(this.bots.defaults(record.botId).preferences, stored?.preferences ?? {}),
        ),
        ...(record.agentId === "claude"
          ? {
              // Claude's own sandbox cannot nest in Pi Bot's; bypass mode stays unavailable.
              sessionMeta: {
                claudeCode: {
                  options:
                    input.isolation === "sandbox"
                      ? CLAUDE_SESSION_OPTIONS
                      : CLAUDE_NATIVE_SESSION_OPTIONS,
                },
              },
              // "default" asks before edits and commands, so Pi Bot's policy decides them.
              ...(input.isolation === "sandbox" ? { defaultMode: "default" } : {}),
            }
          : {}),
        ...(defaultMode ? { defaultMode } : {}),
        ...(defaultModel ? { defaultModel } : {}),
        signal: input.signal,
      };
      return this.sessions.open(options);
    };
    // No retry without Codex's profile: its default mode would start Codex's own sandbox, which
    // cannot nest in Pi Bot's, and its full-access mode never asks. Failing is the honest result.
    const process = await open();
    this.sessionsRepo.save(key.botId, key.conversationId, {
      sessionId: process.sessionId,
      cwd: input.cwd,
      options: process.options,
    });
    const modelMetadataMissing =
      record.agentId === "codex"
        ? codexMissingModel(
            process.connection.stderrTail(),
            process.options.reportedDefaultModel ?? process.options.model?.current,
          )
        : undefined;
    this.rememberBotOptions(
      key.botId,
      modelMetadataMissing ? { ...process.options, modelMetadataMissing } : process.options,
    );
    this.deps.optionsChanged?.({ botId: key.botId, conversationId: key.conversationId });
    return process;
  }

  async prewarm(
    record: AgentBotRecord,
    input: {
      conversationId: string;
      cwd: string;
      writeRoots: readonly string[];
      denyWriteRoots?: readonly string[];
      isolation: "sandbox" | "unisolated";
      signal: AbortSignal;
    },
  ) {
    await this.bridge.start();
    const launch = await this.launchTarget(record, input.signal, input.isolation);
    const stored = this.sessionsRepo.get(record.botId, input.conversationId);
    return this.sessions.prewarm({
      key: { botId: record.botId, conversationId: input.conversationId },
      agentId: record.agentId,
      launch: {
        agent: { id: record.agentId, custom: record.custom },
        target: launch.target,
        env: launch.env,
        cwd: input.cwd,
        writeRoots: input.writeRoots,
        ...(input.denyWriteRoots?.length ? { denyWriteRoots: input.denyWriteRoots } : {}),
        botId: record.botId,
        isolation: input.isolation,
        ...("openCode" in launch ? { openCode: launch.openCode } : {}),
        ...(launch.wsl ? { wsl: launch.wsl } : {}),
      },
      ...(stored?.sessionId ? { stored: { sessionId: stored.sessionId, cwd: stored.cwd } } : {}),
      preferences: workingPreferences(
        record.agentId,
        input.isolation,
        mergePreferences(this.bots.defaults(record.botId).preferences, stored?.preferences ?? {}),
      ),
      signal: input.signal,
    });
  }

  /**
   * The Bot's last known options. A session that opened before the agent loaded its lists (Cursor:
   * an empty model list) keeps the lists the Bot already knew instead of erasing them.
   */
  private rememberBotOptions(botId: string, options: AgentSessionOptions) {
    const known = this.bots.defaults(botId).options;
    this.bots.saveOptions(botId, {
      ...options,
      mode: options.mode?.options.length ? options.mode : (known?.mode ?? options.mode),
      model: options.model?.options.length ? options.model : (known?.model ?? options.model),
      settings: options.settings.length ? options.settings : (known?.settings ?? []),
      commands: options.commands.length ? options.commands : (known?.commands ?? []),
      ...(known?.reportedDefaultModel && !options.reportedDefaultModel
        ? { reportedDefaultModel: known.reportedDefaultModel }
        : {}),
      ...(known?.modelMetadataMissing && !options.modelMetadataMissing
        ? { modelMetadataMissing: known.modelMetadataMissing }
        : {}),
    });
  }

  rememberCodexModelWarning(botId: string, model: string) {
    const options = this.bots.defaults(botId).options;
    if (options && options.modelMetadataMissing !== model) {
      this.bots.saveOptions(botId, { ...options, modelMetadataMissing: model });
      this.deps.optionsChanged?.({ botId });
    }
  }

  private readonly optionRefreshAttempted = new Set<string>();
  private readonly optionRefreshes = new Map<string, Promise<void>>();
  private readonly lifetime = new AbortController();

  isRefreshingOptions(botId: string) {
    return this.optionRefreshes.has(botId);
  }

  /** No prompt or bridge token: discovery cannot execute a delegated Pi Bot action. */
  refreshDefaultOptions(record: AgentBotRecord) {
    const options = this.bots.defaults(record.botId).options;
    if (
      this.lifetime.signal.aborted ||
      this.optionRefreshAttempted.has(record.botId) ||
      (options && (!options.model || options.model.options.length > 0))
    )
      return;
    this.optionRefreshAttempted.add(record.botId);
    const work = this.probeDefaultOptions(record)
      .catch(() =>
        this.deps.logger.warn(
          JSON.stringify({
            module: "external-agents",
            event: "agent_options_refresh_failed",
            botId: record.botId,
          }),
        ),
      )
      .finally(() => {
        this.optionRefreshes.delete(record.botId);
        this.deps.optionsChanged?.({ botId: record.botId });
      });
    this.optionRefreshes.set(record.botId, work);
  }

  private async probeDefaultOptions(record: AgentBotRecord, requested?: AbortSignal) {
    const isolation = this.deps.platform === "win32" ? this.isolation(record) : "sandbox";
    if (isolation !== "sandbox" && isolation !== "unisolated") return;
    const signal = AbortSignal.any([
      this.lifetime.signal,
      AbortSignal.timeout(120_000),
      ...(requested ? [requested] : []),
    ]);
    const catalog = record.agentId === "custom" ? undefined : agentDescriptor(record.agentId);
    const previous = this.accountStatus(record.botId);
    const remember = (kind: typeof previous.kind) => {
      if (
        catalog?.minimumVersion &&
        this.accountStatus(record.botId).checkedAt === previous.checkedAt
      )
        this.rememberAccountStatus(record.botId, kind);
    };
    const cwd = join(this.deps.dataDir, "bots", record.botId, "home");
    await mkdir(cwd, { recursive: true });
    // Discovery also leaves an empty session in the agent's history, even without a prompt.
    const sessions = new AgentSessions(
      { ...this.deps, version: this.deps.version },
      () => {},
      undefined,
      (botId, acceptsImages) => this.rememberImageCapability(botId, acceptsImages),
    );
    let options: AgentSessionOptions;
    try {
      const launch = await this.launchTarget(record, signal, isolation);
      const session = await sessions.open({
        key: { botId: record.botId, conversationId: record.botId },
        agentId: record.agentId,
        launch: {
          agent: { id: record.agentId, custom: record.custom },
          target: launch.target,
          env: launch.env,
          cwd,
          writeRoots: [cwd],
          botId: record.botId,
          isolation,
          ...("openCode" in launch ? { openCode: launch.openCode } : {}),
          ...(launch.wsl ? { wsl: launch.wsl } : {}),
        },
        preferences: {},
        ...(catalog?.defaultMode ? { defaultMode: catalog.defaultMode } : {}),
        ...(record.agentId === "claude"
          ? {
              sessionMeta: {
                claudeCode: {
                  options:
                    isolation === "sandbox"
                      ? CLAUDE_SESSION_OPTIONS
                      : CLAUDE_NATIVE_SESSION_OPTIONS,
                },
              },
            }
          : {}),
        signal,
      });
      options = session.options;
      // Discovery publishes only after its own process has confirmed shutdown.
      await session.connection.close();
      if (record.agentId === "codex") {
        const missing = codexMissingModel(
          session.connection.stderrTail(),
          options.reportedDefaultModel ?? options.model?.current,
        );
        if (missing) options = { ...options, modelMetadataMissing: missing };
      }
      if (previous.kind === "login_required" || previous.kind === "version_incompatible")
        remember("unknown");
    } catch (error) {
      if (error instanceof AgentStartError && error.code === "agent_login_required")
        remember("login_required");
      else if (error instanceof AgentStartError && error.code === "agent_version_incompatible")
        remember("version_incompatible");
      throw error;
    } finally {
      await sessions.dispose();
    }
    signal.throwIfAborted();
    // A normal turn may have populated the defaults while discovery was running.
    if (
      !options.model?.options.length ||
      !this.bots.get(record.botId) ||
      this.bots.defaults(record.botId).options?.model?.options.length
    )
      return;
    this.rememberBotOptions(record.botId, options);
    this.deps.optionsChanged?.({ botId: record.botId });
  }

  /** A topic's options with its picks, else the Bot's last offered options with its defaults. */
  options(botId: string, conversationId?: string): AgentSessionOptions {
    return this.present(botId, this.rawOptions(botId, conversationId));
  }

  private rawOptions(botId: string, conversationId?: string): AgentSessionOptions {
    const empty = { mode: null, model: null, settings: [], commands: [], refusedModel: null };
    const defaults = this.bots.defaults(botId);
    const record = this.bots.get(botId);
    // What a session would open with, so an unconfirmed no-ask mode is not shown as current.
    const working = (preferences: AgentPreferences) =>
      record
        ? workingPreferences(
            record.agentId,
            this.isolation(record) === "sandbox" ? "sandbox" : "unisolated",
            preferences,
          )
        : preferences;
    if (!conversationId)
      return withPreferences(defaults.options ?? empty, working(defaults.preferences));
    const live = this.sessions.get({ botId, conversationId })?.options;
    if (live) return live;
    const stored = this.sessionsRepo.get(botId, conversationId);
    return withPreferences(
      stored?.options ?? defaults.options ?? empty,
      working(mergePreferences(defaults.preferences, stored?.preferences ?? {})),
    );
  }

  /** A no-ask mode saved without a confirmation (before 0.1.3 asked), which Pi Bot does not apply. */
  modeNeedsConfirmation(botId: string, conversationId?: string): boolean {
    const agentId = this.bots.get(botId)?.agentId;
    if (!agentId) return false;
    const defaults = this.bots.defaults(botId).preferences;
    const preferences = conversationId
      ? mergePreferences(defaults, this.sessionsRepo.get(botId, conversationId)?.preferences ?? {})
      : defaults;
    return unconfirmedMode(agentId, preferences);
  }

  /**
   * Codex under Pi Bot's sandbox (macOS / Linux): its own sandboxed modes (Read-only, Workspace
   * access, Auto review) fail every command, because Codex's sandbox cannot nest in Pi Bot's
   * (`sandbox_apply: Operation not permitted`). Pi Bot offers its own permission
   * profile under a readable name.
   */
  private present(botId: string, options: AgentSessionOptions): AgentSessionOptions {
    const agentId = this.bots.get(botId)?.agentId;
    if (agentId === "cline")
      return {
        ...options,
        settings: options.settings.filter(({ configId }) => configId !== "auto_approve"),
      };
    if (agentId !== "codex") return options;
    // Native review does not accept per-turn policy overrides. Pi Bot's own review remains available.
    const presented = {
      ...options,
      commands: options.commands.filter(({ name }) => !/^review(?:-branch|-commit)?$/.test(name)),
    };
    const record = this.bots.get(botId);
    if (!record || this.isolation(record) !== "sandbox" || !options.mode) return presented;
    const profile = options.mode.options.find((item) => item.id === CODEX_PROFILE_MODE);
    if (!profile) return presented;
    const zh = this.deps.language() === "zh";
    return {
      ...presented,
      mode: {
        ...options.mode,
        options: [
          {
            ...profile,
            name: zh ? "Pi Bot 沙箱（命令审批）" : "Pi Bot sandbox (command approvals)",
          },
        ],
      },
    };
  }

  /**
   * In a topic: remembered for it and as the Bot's default, applied now when the agent is idle,
   * else when its session opens. Without a topic: the Bot's default only.
   */
  async setOption(
    botId: string,
    conversationId: string | undefined,
    change: {
      kind: "mode" | "model" | "config";
      configId?: string;
      value: string;
      confirmed?: true;
    },
    signal: AbortSignal,
    authorizeNoAsk?: () => void,
  ) {
    const agentId = this.bots.get(botId)?.agentId;
    if (agentId === "cline" && change.kind === "config" && change.configId === "auto_approve")
      throw new RpcError(-32602, "agent_mode_needs_confirmation");
    const noAsk =
      change.kind === "mode" &&
      !!agentId &&
      isNoAskMode(agentId, {
        id: change.value,
        name: this.rawOptions(botId, conversationId).mode?.options.find(
          (item) => item.id === change.value,
        )?.name,
      });
    // Checked here, not only in the window: any caller (a phone, an old window) gets the refusal.
    if (noAsk && !change.confirmed) throw new RpcError(-32602, "agent_mode_needs_confirmation");
    if (noAsk) authorizeNoAsk?.();
    const patch: AgentPreferences =
      change.kind === "config" && change.configId
        ? { config: { [change.configId]: change.value } }
        : change.kind === "mode"
          ? // Any other mode clears an earlier confirmation, so it never covers a later pick.
            { mode: change.value, modeConfirmed: noAsk ? change.value : undefined }
          : { [change.kind]: change.value };
    // The topic's own session, idle: another topic's turn on the same process does not matter,
    // the change names this session only.
    const session = conversationId ? this.sessions.get({ botId, conversationId }) : undefined;
    const live = session && !session.active && !session.connection.isClosed ? session : undefined;
    if (live && conversationId) {
      const options = live.options;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      const offered = (list?: { options: { id: string }[] } | null) =>
        !!list?.options.some((option) => option.id === change.value);
      // The agent's answer decides a typed model id; a refusal keeps the old choice and is shown.
      if (change.kind === "model")
        await applyModel(live, change.value, deadline).catch((error: unknown) => {
          if (error instanceof AgentModelRefused) throw new RpcError(-32602, "agent_model_refused");
          throw error;
        });
      if (change.kind === "mode" && offered(options.mode)) {
        await live.connection.request(
          "session/set_mode",
          { sessionId: live.sessionId, modeId: change.value },
          deadline,
        );
        live.options = withMode(options, change.value);
      }
      const setting =
        change.kind === "config"
          ? options.settings.find((item) => item.configId === change.configId)
          : undefined;
      if (setting && offered(setting)) {
        await live.connection.request(
          "session/set_config_option",
          { sessionId: live.sessionId, configId: setting.configId, value: change.value },
          deadline,
        );
        live.options = withSetting(options, setting.configId, change.value);
      }
      this.sessionsRepo.saveOptions(botId, conversationId, live.options);
      this.rememberBotOptions(botId, live.options);
    }
    // Remembered after the agent accepted it (or, with no live session, for its next start).
    if (noAsk) authorizeNoAsk?.();
    this.bots.setDefault(botId, patch);
    if (conversationId) this.sessionsRepo.setPreference(botId, conversationId, patch);
    return this.options(botId, conversationId);
  }

  /** Stops the process serving the topic, with any other topic's idle session on it. */
  /** Agents that were told to end and have not, with the folders they may still write in. */
  private readonly ending = new Map<string, { ended: Promise<boolean>; roots: string[] }>();
  /** Whether the agent is really gone. */
  async stopProcess(key: Key, roots: readonly string[] = []): Promise<boolean> {
    const name = `${key.botId}:${key.conversationId}`;
    const ended = this.sessions.stop(name).catch(() => false);
    const entry = { ended, roots: [...roots] };
    this.ending.set(name, entry);
    const gone = await ended;
    if (gone && this.ending.get(name) === entry) this.ending.delete(name);
    return gone;
  }
  /** A turn must not start in a folder where an agent that could not be ended may still write. */
  async endedBefore(key: Key, roots: readonly string[], waitMs: number): Promise<boolean> {
    const { platform } = this.deps;
    const before = [...this.ending].flatMap(([name, entry]) =>
      name === `${key.botId}:${key.conversationId}` ||
      entry.roots.some((held) =>
        roots.some(
          (root) => containsPath(held, root, platform) || containsPath(root, held, platform),
        ),
      )
        ? [entry.ended]
        : [],
    );
    if (!before.length) return true;
    return Promise.race([
      Promise.all(before).then((gone) => gone.every(Boolean)),
      new Promise<boolean>((resolve) => setTimeout(resolve, waitMs, false)),
    ]);
  }
  releaseProcess(key: Key) {
    this.sessions.release(key);
    // Linux: bubblewrap's deny placeholders (.claude/settings.json, opencode.json, ...) exist in
    // the user's folder for as long as the sandbox runs, and removing them under a live sandbox
    // would lift those denies inside it. So the agent stops after each turn (its placeholders are
    // removed on exit) and the next turn resumes its session with session/load; the cost is the
    // agent's start time per turn on Linux (OpenCode ~7 s on kali, 2026-11-14). Topics that share
    // the process lose nothing: a released process runs no other turn, and they resume likewise.
    if (this.deps.platform === "linux")
      void this.sessions
        .stop(`${key.botId}:${key.conversationId}`)
        .catch(() =>
          this.deps.logger.warn(
            JSON.stringify({ module: "external-agents", event: "stop_failed" }),
          ),
        );
  }
  stderrTail(key: Key) {
    return this.sessions.get(key)?.connection.stderrTail();
  }
  async dispose() {
    this.lifetime.abort();
    // Flush only disk writes. A slow external program must not delay shutdown.
    await Promise.allSettled([
      this.versions.close(),
      this.detectionWrite,
      ...this.optionRefreshes.values(),
    ]);
    await this.sessions.dispose();
    await this.bridge.dispose();
  }

  knownAgent(id: ExternalAgentId): id is KnownAgentId {
    return id !== "custom";
  }
}
