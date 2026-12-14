import { z } from "zod";
import type { JudgmentAnswer, JudgmentState, Questions } from "./decision/questions.ts";
import { type ScenarioId, scenarios } from "./decision/scenarios.ts";

export * from "./decision/questions.ts";
export * from "./decision/scenarios.ts";

export const JUDGMENT_PORT = "judgment";
export const JUDGMENT_PHONE_PORT = "judgment.phone";

/** Internal host-side access for the encrypted paired-phone session, never a renderer RPC. */
export interface JudgmentPhonePort {
  state(): {
    enabled: boolean;
    scenarioEnabled: boolean;
    hasKey: boolean;
    threshold: number;
  };
  key(): Promise<string | undefined>;
  onChanged(listener: () => void): () => void;
}

export interface JudgmentPort {
  ask(
    scenario: ScenarioId,
    state: JudgmentState,
    questions: Questions,
    options: { signal: AbortSignal },
  ): Promise<Record<string, JudgmentAnswer>>;
  /** True only when master switch, optional auto-allow, required scenarios are on and category is not muted. */
  autoAllowCategory?(category: string): boolean;
  /** True when master switch and the given scenario are active for this runtime. */
  isScenarioEnabled?(scenario: ScenarioId): boolean;
  /** Pre-warm the transport TLS socket without sending content or blocking callers. */
  warm?(options?: { minIdleMs?: number }): void;
}
export const ScenarioIdSchema = z.enum(scenarios.map((row) => row.id));
export const JudgmentSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  autoAllow: z.boolean(),
  screenshots: z.boolean(),
  scenarios: z.partialRecord(ScenarioIdSchema, z.boolean()),
  thresholds: z.partialRecord(ScenarioIdSchema, z.number().min(0.5).max(1)),
  autoAllowMuted: z.array(z.string().min(1).max(64)).max(16).optional(),
});
export type JudgmentSettings = z.infer<typeof JudgmentSettingsSchema>;
export const DEFAULT_JUDGMENT_SETTINGS: JudgmentSettings = {
  enabled: false,
  autoAllow: false,
  screenshots: false,
  scenarios: {},
  thresholds: {},
};
export const UsageSchema = z.strictObject({
  day: z.string(),
  calls: z.number().int().nonnegative(),
  characters: z.number().int().nonnegative(),
});
export const OutcomeSchema = z.enum([
  "ok",
  "unknown",
  "disabled",
  "no_key",
  "unsupported",
  "timeout",
  "cancelled",
  "busy",
  "invalid",
  "network",
  "authentication",
  "rate_limit",
  "provider_error",
  "storage_error",
]);
export type Outcome = z.infer<typeof OutcomeSchema>;
export const JudgmentViewSchema = z.strictObject({
  settings: JudgmentSettingsSchema,
  hasKey: z.boolean(),
  usage: z.array(UsageSchema).max(7),
});
export type JudgmentView = z.infer<typeof JudgmentViewSchema>;
const noParams = z.union([z.undefined(), z.strictObject({})]);
export const JudgmentMethods = {
  "judgment.get": { params: noParams, result: JudgmentViewSchema },
  "judgment.set": {
    params: z.strictObject({
      settings: JudgmentSettingsSchema,
      confirmEnabled: z.boolean().optional(),
      confirmAutoAllow: z.boolean().optional(),
      confirmScreenshots: z.boolean().optional(),
    }),
    result: JudgmentViewSchema,
  },
  "judgment.setKey": {
    params: z.strictObject({ apiKey: z.string().max(4096) }),
    result: JudgmentViewSchema,
  },
  "judgment.test": { params: noParams, result: z.strictObject({ outcome: OutcomeSchema }) },
  "judgment.muteAutoAllow": {
    params: z.strictObject({ category: z.string().min(1).max(64) }),
    result: JudgmentViewSchema,
  },
  "judgment.warm": { params: noParams, result: z.strictObject({ ok: z.literal(true) }) },
} as const;
