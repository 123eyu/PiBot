import { IdSchema } from "@pibot/protocol-base";
import { z } from "zod";
import { CustomAgentSchema, ExternalAgentIdSchema } from "../agents/catalog.ts";
import { AGENT_PRESET_IDS } from "../agents/presets.ts";

/**
 * How this platform runs agents: the outer sandbox, or (Windows) unisolated once the user
 * confirmed that agent ("unconfirmed" until then).
 */
export const AgentIsolationSchema = z.enum(["sandbox", "unisolated", "unconfirmed", "unavailable"]);

const version = z.string().max(100);
const path = z.string().max(4096);

/** One agent as found on this computer. Only names and versions, never account data. */
export const DetectedAgentSchema = z.strictObject({
  agentId: ExternalAgentIdSchema,
  installed: z.boolean(),
  /** The resolved program path (the user's own installation). */
  program: path.nullable(),
  /** `--version` output (first line, capped); null when not run (Windows before confirm). */
  version: version.nullable(),
  adapter: z
    .strictObject({ version, bytes: z.number().int().min(0), installed: z.boolean() })
    .nullable(),
  /** Windows: the user confirmed running this agent without isolation. */
  confirmedUnisolated: z.boolean(),
});
export type DetectedAgent = z.infer<typeof DetectedAgentSchema>;

/** One external agent found inside a WSL2 distribution on Windows (after user consent). */
export const WslDetectedAgentSchema = z.strictObject({
  agentId: ExternalAgentIdSchema,
  distro: z.string().min(1).max(256),
  program: path,
  version: version.nullable(),
  adapter: z
    .strictObject({ version, bytes: z.number().int().min(0), installed: z.boolean() })
    .nullable(),
  /** True when this distro is Pi Bot's configured WSL2 isolation sandbox. */
  sandboxed: z.boolean(),
  confirmedUnisolated: z.boolean(),
  /** Adapter-based agents (Codex / Claude) need Linux Node.js inside the distro. */
  nodeAvailable: z.boolean().optional(),
});
export type WslDetectedAgent = z.infer<typeof WslDetectedAgentSchema>;

export const AgentBotSummarySchema = z.strictObject({
  botId: IdSchema,
  name: z.string().max(200),
  agentId: ExternalAgentIdSchema,
  custom: CustomAgentSchema.nullable(),
  adapterVersion: version.nullable(),
  /** The saved confirmation; strict sandbox can temporarily override it. */
  confirmedUnisolated: z.boolean(),
  runningUnisolated: z.boolean().optional(),
  shareUserMemory: z.boolean().optional(),
  shareScopedMemory: z.boolean().optional(),
  /** Windows: WSL2 distribution hosting this agent, if installed inside WSL. */
  wslDistro: z.string().min(1).max(256).nullable().optional(),
  /** True when this WSL Bot runs inside Pi Bot's WSL2 isolation sandbox. */
  wslSandboxed: z.boolean().optional(),
});
export type AgentBotSummary = z.infer<typeof AgentBotSummarySchema>;

export const AgentAccountStatusSchema = z.strictObject({
  kind: z.enum(["unknown", "login_required", "quota", "version_incompatible"]),
  checkedAt: z.string().datetime().nullable(),
  command: z.string().max(200).nullable(),
});
export type AgentAccountStatus = z.infer<typeof AgentAccountStatusSchema>;

const option = z.strictObject({ id: z.string().max(600), name: z.string().max(500) });
/** What the agent itself offers for a topic (ACP modes / select config options), last seen. */
export const AgentSessionOptionsSchema = z.strictObject({
  mode: z
    .strictObject({ current: z.string().max(200), options: z.array(option).max(256) })
    .nullable(),
  model: z
    .strictObject({
      configId: z.string().max(200),
      current: z.string().max(600),
      // OpenCode lists every model of every provider (650 on the owner's machine).
      options: z.array(option).max(4096),
    })
    .nullable(),
  /**
   * The agent's other select settings (ACP config options), in its own order and names: reasoning
   * effort (`thought_level`), speed (Codex `fast-mode`, Claude `fast`) and whatever else it offers.
   * Only what the agent offers is shown; older stored rows have none.
   */
  settings: z
    .array(
      z.strictObject({
        configId: z.string().max(200),
        name: z.string().max(200),
        kind: z.enum(["effort", "speed", "other"]),
        current: z.string().max(600),
        options: z.array(option).max(1024),
      }),
    )
    .max(32)
    .default([]),
  /**
   * A model id the user typed that the agent refused when its session opened (it then runs on its
   * own default); shown next to the model picker.
   */
  refusedModel: z.string().max(600).nullable().default(null),
  /** The configured default before Pi Bot applies a Bot or topic preference. */
  reportedDefaultModel: z.string().max(600).optional(),
  /** A model the Codex CLI explicitly reported missing metadata for. */
  modelMetadataMissing: z.string().max(120).optional(),
  /**
   * The agent's own slash commands and custom prompts (`available_commands_update`): typed as
   * `/name` at the start of a message, the agent runs them itself.
   */
  commands: z
    .array(
      z.strictObject({
        name: z.string().max(200),
        description: z.string().max(300),
        /** What to type after `/name ` (ACP `input.hint`); empty when it takes none. */
        hint: z.string().max(200).default(""),
      }),
    )
    .max(1000)
    .default([]),
});
export type AgentSessionOptions = z.infer<typeof AgentSessionOptionsSchema>;
export type AgentSetting = AgentSessionOptions["settings"][number];

export const AgentDetectionSchema = z.strictObject({
  isolation: AgentIsolationSchema,
  agents: z.array(DetectedAgentSchema).max(10),
  /** Windows: whether WSL2 distros exist and whether the user consented to inspecting them. */
  wslScan: z
    .strictObject({
      available: z.boolean(),
      consented: z.boolean(),
      distros: z.array(z.string().min(1).max(256)).max(64),
      sandboxDistro: z.string().min(1).max(256).nullable(),
    })
    .optional(),
  /** Agents detected inside WSL2 distros (populated only when wslScan.consented is true). */
  wslAgents: z.array(WslDetectedAgentSchema).max(128).optional(),
});
export type AgentDetection = z.infer<typeof AgentDetectionSchema>;

export const ExternalAgentMethods = {
  "externalAgents.setMemorySharing": {
    params: z.strictObject({
      botId: IdSchema,
      enabled: z.boolean(),
      scope: z.enum(["user", "scoped"]).optional(),
    }),
    result: z.strictObject({ enabled: z.boolean() }),
  },
  /**
   * The brain detects in the background shortly after start and keeps the result (owner
   * 2026-11-14): this returns it at once and refreshes in the background (`externalAgents.detected`
   * reports a change). `refresh` waits for a fresh result (the "detect again" link). Detection
   * looks at PATH and fixed install folders and reads versions without a process where it can.
   */
  "externalAgents.detect": {
    params: z.strictObject({ refresh: z.literal(true).optional() }),
    result: AgentDetectionSchema,
  },
  /** Windows: grant or revoke read-only inspection inside WSL2 distros for installed agents. */
  "externalAgents.setWslScan": {
    params: z.strictObject({ enabled: z.boolean() }),
    result: AgentDetectionSchema,
  },
  /** User-triggered filesystem lookup for a community preset or custom command. No process is started. */
  "externalAgents.detectPreset": {
    params: z.union([
      z.strictObject({ presetId: z.enum(AGENT_PRESET_IDS) }),
      z.strictObject({ command: path.min(1).max(1024) }),
    ]),
    result: z.strictObject({ installed: z.boolean() }),
  },
  "externalAgents.list": {
    params: z.strictObject({}),
    result: z.strictObject({ bots: z.array(AgentBotSummarySchema).max(200) }),
  },
  "externalAgents.checkStatus": {
    params: z.strictObject({ botId: IdSchema, force: z.boolean().optional() }),
    result: AgentAccountStatusSchema,
  },
  "externalAgents.status": {
    params: z.strictObject({ botId: IdSchema }),
    result: AgentAccountStatusSchema,
  },
  "externalAgents.prewarm": {
    params: z.strictObject({ botId: IdSchema, conversationId: IdSchema }),
    result: z.strictObject({ started: z.boolean() }),
  },
  /** User consent is this call (the "download and create" button); pinned version, checked. */
  "externalAgents.installAdapter": {
    params: z.strictObject({ agentId: ExternalAgentIdSchema }),
    result: z.strictObject({ version }),
  },
  "externalAgents.removeAdapter": {
    params: z.strictObject({ agentId: ExternalAgentIdSchema }),
    result: z.strictObject({ removed: z.boolean() }),
  },
  /** Only the local desktop can confirm running without Pi Bot isolation. */
  "externalAgents.confirmUnisolated": {
    params: z.strictObject({
      agentId: ExternalAgentIdSchema,
      /** Required for a custom command: the confirmation covers that Bot's exact command. */
      botId: IdSchema.optional(),
      confirmed: z.literal(true),
      dangerConfirmed: z.literal(true).optional(),
    }),
    result: z.strictObject({ confirmed: z.boolean() }),
  },
  "externalAgents.revokeUnisolated": {
    params: z.strictObject({ agentId: ExternalAgentIdSchema, botId: IdSchema.optional() }),
    result: z.strictObject({ revoked: z.boolean() }),
  },
  "externalAgents.restart": {
    params: z.strictObject({ botId: IdSchema }),
    result: z.strictObject({ stopped: z.boolean() }),
  },
  "externalAgents.createBot": {
    params: z.strictObject({
      agentId: ExternalAgentIdSchema,
      name: z.string().trim().min(1).max(60).optional(),
      custom: CustomAgentSchema.optional(),
      program: path.min(1).max(1024).optional(),
      wslDistro: z.string().min(1).max(256).optional(),
      confirmUnisolated: z.literal(true).optional(),
      dangerConfirmed: z.literal(true).optional(),
    }),
    result: z.strictObject({ botId: IdSchema }),
  },
  "externalAgents.chooseProgram": {
    params: z.strictObject({ botId: IdSchema, program: path.nullable() }),
    result: z.strictObject({ saved: z.boolean() }),
  },
  "externalAgents.bot": {
    params: z.strictObject({ botId: IdSchema }),
    result: z.strictObject({
      bot: AgentBotSummarySchema,
      isolation: AgentIsolationSchema,
      strictSandbox: z.boolean().optional(),
      unisolatedNeedsDangerConfirmation: z.boolean().optional(),
      detected: DetectedAgentSchema.nullable(),
      installations: z
        .array(z.strictObject({ program: path, version: version.nullable() }))
        .optional(),
      chosenProgram: path.nullable().optional(),
      allowances: z.strictObject({
        readWrite: z.array(path).max(16),
        readOnly: z.array(path).max(8),
        network: z.array(z.string().max(253)).max(32),
        unixSockets: z.array(path).max(4),
        /** Model addresses the person set in the agent itself, opened for it at launch. */
        modelEndpoints: z.array(z.string().max(260)).max(12).optional(),
      }),
    }),
  },
  /**
   * A topic's options (what the agent offered there, with the user's picks), or without a topic
   * the Bot's: the last options any of its topics saw, with the Bot's defaults.
   */
  "externalAgents.sessionOptions": {
    params: z.strictObject({ botId: IdSchema, conversationId: IdSchema.optional() }),
    result: AgentSessionOptionsSchema.extend({
      /** Last ACP initialize capability; null until the agent has initialized. */
      acceptsImages: z.boolean().nullable().optional(),
      unisolated: z.boolean().optional(),
      /** True while background default-option discovery is still running for this Bot. */
      loading: z.boolean().optional(),
      /** What Pi Bot tells the user about this agent here (Codex command approvals). */
      notices: z
        // no_ask_mode_reset: a no-ask mode saved before confirmations existed is not applied.
        .array(z.enum(["codex_command_approvals", "no_ask_mode_reset"]))
        .max(4)
        .default([]),
    }),
  },
  /**
   * In a topic: remembered for it, applied to the live session now when the agent is idle
   * (otherwise when it opens), and kept as the Bot's default for new topics. Without a topic
   * (the Bot profile): the Bot's default only.
   */
  "externalAgents.setOption": {
    params: z
      .strictObject({
        botId: IdSchema,
        conversationId: IdSchema.optional(),
        kind: z.enum(["mode", "model", "config"]),
        /** Required for `config`: which of the agent's settings. */
        configId: z.string().min(1).max(200).optional(),
        value: z.string().min(1).max(600),
        /**
         * The user confirmed a mode in which the agent acts without asking (`isNoAskMode`); the
         * brain refuses such a mode without it (`agent_mode_needs_confirmation`).
         */
        confirmed: z.literal(true).optional(),
        dangerConfirmed: z.literal(true).optional(),
      })
      .refine((p) => (p.kind === "config") === !!p.configId, "configId goes with config"),
    result: AgentSessionOptionsSchema,
  },
} as const;

export const ExternalAgentEvents = {
  /** A background detection finished with a result different from the last one. */
  "externalAgents.detected": AgentDetectionSchema,
  /**
   * An agent changed its own options or commands (`available_commands_update` and the like), also
   * between turns: views of that Bot refetch `externalAgents.sessionOptions`.
   */
  "externalAgents.optionsChanged": z.strictObject({
    botId: IdSchema,
    conversationId: IdSchema.optional(),
  }),
  "externalAgents.statusChanged": z.strictObject({
    botId: IdSchema,
    status: AgentAccountStatusSchema,
  }),
} as const;
