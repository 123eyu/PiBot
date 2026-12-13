import { CanonicalTimeSchema, IdSchema } from "@pibot/protocol-base";
import { z } from "zod";

/** Maximum stored snapshot size per routine (64 KB, local database only). */
export const ROUTINE_CHECK_SNAPSHOT_MAX_BYTES = 64 * 1024;
/** Maximum before/after diff text passed to the Bot on wake (4 KB). */
export const ROUTINE_CHECK_DIFF_MAX_CHARS = 4096;
/** Maximum seen feed item IDs retained per routine (oldest evicted FIFO). */
export const ROUTINE_CHECK_SEEN_IDS_MAX = 500;
/** Maximum response or command output bytes read during a single check (2 MB). */
export const ROUTINE_CHECK_BODY_MAX_BYTES = 2 * 1024 * 1024;
/** Web / feed / status check timeout (20 seconds). */
export const ROUTINE_CHECK_WEB_TIMEOUT_MS = 20_000;
/** Command check timeout (60 seconds). */
export const ROUTINE_CHECK_COMMAND_TIMEOUT_MS = 60_000;
/** Consecutive check failures before emitting one plain-language notice (no model call). */
export const ROUTINE_CHECK_FAILURE_NOTICE_THRESHOLD = 3;
/** Per-hostname rate limit across all checks (at most 6 checks per minute). */
export const ROUTINE_CHECK_DOMAIN_RATE_LIMIT_PER_MIN = 6;
/** Maximum exponential backoff duration on repeated check failures (1 hour). */
export const ROUTINE_CHECK_MAX_BACKOFF_MS = 60 * 60_000;
/** Maximum noise rules retained per routine (auto-detected and user-ignored combined). */
export const ROUTINE_CHECK_NOISE_RULES_MAX = 50;
/** Maximum length of a stored noise pattern, context anchor, or display sample. */
export const ROUTINE_CHECK_NOISE_PATTERN_MAX_CHARS = 200;
/** Consecutive small (1–2 line) web changes before suggesting to ignore the noisy line. */
export const ROUTINE_CHECK_NOISE_SUGGESTION_THRESHOLD = 3;
/** Maximum non-empty lines changed in a single check to qualify as a small noisy change. */
export const ROUTINE_CHECK_NOISE_SMALL_CHANGE_MAX_LINES = 2;
/** Maximum remembered rule IDs the person chose to keep watching (never re-suggested). */
export const ROUTINE_CHECK_NOISE_KEPT_MAX = 50;

/** Strict HTTP(S) URL without embedded credentials, bounded in length. */
export const CheckUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        !parsed.username &&
        !parsed.password &&
        parsed.hostname.length > 0
      );
    } catch {
      return false;
    }
  }, "Expected an http or https URL without credentials");

/**
 * The person's answer on the check's access card, saved with the check: this routine may read
 * this exact URL's origin on the local network (`local`), and/or read a site whose `web_fetch`
 * setting is "ask" in the background (`background`). Valid only while `url` equals the check's
 * URL; a changed URL or origin needs a new card. Never set by the Bot: proposals drop it.
 */
export const RoutineCheckAccessSchema = z.strictObject({
  url: CheckUrlSchema,
  origin: z.string().min(1).max(300),
  local: z.boolean(),
  background: z.boolean(),
});

/**
 * Lightweight check that runs before waking the Bot. When nothing changed, no conversation
 * message is written and no model call is made; only a change wakes the Bot with a bounded diff.
 */
export const RoutineCheckWebSchema = z.strictObject({
  kind: z.literal("web"),
  url: CheckUrlSchema,
  access: RoutineCheckAccessSchema.optional(),
  intervalMin: z.number().int().min(5).max(1440).default(5),
  /** Optional CSS selector to narrow the HTML region before extracting readable text. */
  selector: z.string().trim().min(1).max(300).optional(),
  /** Optional plain-text section/anchor filter applied to extracted readable text. */
  textFilter: z.string().trim().min(1).max(300).optional(),
});

export const RoutineCheckFeedSchema = z.strictObject({
  kind: z.literal("feed"),
  url: CheckUrlSchema,
  access: RoutineCheckAccessSchema.optional(),
  intervalMin: z.number().int().min(5).max(1440).default(5),
});

export const RoutineCheckStatusSchema = z.strictObject({
  kind: z.literal("status"),
  url: CheckUrlSchema,
  access: RoutineCheckAccessSchema.optional(),
  /** GET or HEAD only; when `keyword` is set, the runner always sends GET to inspect the body. */
  method: z.enum(["GET", "HEAD"]).default("HEAD"),
  intervalMin: z.number().int().min(5).max(1440).default(5),
  /** Optional keyword to verify in the response body (bounded plain text). */
  keyword: z.string().trim().min(1).max(300).optional(),
  /** Alert when keyword is missing ("present") or when keyword appears ("absent"). */
  keywordMode: z.enum(["present", "absent"]).default("present"),
  /** Alert when response latency exceeds this threshold in milliseconds (500..20000). */
  maxLatencyMs: z.number().int().min(500).max(20_000).optional(),
});

/**
 * Advanced command check. Runs strictly inside the execution sandbox (no network, read-only
 * workplace); never offers an outside-sandbox option.
 */
export const RoutineCheckCommandSchema = z.strictObject({
  kind: z.literal("command"),
  command: z.string().trim().min(1).max(2000),
  intervalMin: z.number().int().min(1).max(1440).default(5),
  mode: z.enum(["exit_or_output", "exit_nonzero", "output_changed"]).default("exit_or_output"),
});

export const RoutineCheckSchema = z.discriminatedUnion("kind", [
  RoutineCheckWebSchema,
  RoutineCheckFeedSchema,
  RoutineCheckStatusSchema,
  RoutineCheckCommandSchema,
]);

export const RoutineCheckKindSchema = z.enum(["web", "feed", "status", "command"]);
export const RoutineCheckOutcomeSchema = z.enum(["unchanged", "changed", "failed", "baseline"]);

export const RoutineCheckDailyStatsSchema = z.strictObject({
  dayKey: z.iso.date(),
  checks: z.number().int().nonnegative().safe(),
  changes: z.number().int().nonnegative().safe(),
  wakes: z.number().int().nonnegative().safe(),
  failures: z.number().int().nonnegative().safe(),
  totalDurationMs: z.number().int().nonnegative().safe(),
});

export const RoutineCheckNoiseRuleSchema = z.strictObject({
  id: z.string().min(1).max(64),
  pattern: z.string().min(1).max(ROUTINE_CHECK_NOISE_PATTERN_MAX_CHARS),
  /** Optional preceding stable line pattern for purely numeric lines so unrelated numbers stay watched. */
  context: z.string().min(1).max(ROUTINE_CHECK_NOISE_PATTERN_MAX_CHARS).optional(),
  /** Bounded excerpt of the noisy line so the person can recognize and restore it. */
  sample: z.string().min(1).max(ROUTINE_CHECK_NOISE_PATTERN_MAX_CHARS),
  source: z.enum(["auto", "user"]),
  createdAt: CanonicalTimeSchema,
});

export const RoutineCheckNoiseCandidateSchema = z.strictObject({
  id: z.string().min(1).max(64),
  pattern: z.string().min(1).max(ROUTINE_CHECK_NOISE_PATTERN_MAX_CHARS),
  context: z.string().min(1).max(ROUTINE_CHECK_NOISE_PATTERN_MAX_CHARS).optional(),
  sample: z.string().min(1).max(ROUTINE_CHECK_NOISE_PATTERN_MAX_CHARS),
});

export const RoutineCheckNoiseSuggestionSchema = z.strictObject({
  rules: z
    .array(RoutineCheckNoiseCandidateSchema)
    .min(1)
    .max(ROUTINE_CHECK_NOISE_SMALL_CHANGE_MAX_LINES),
  sample: z.string().min(1).max(ROUTINE_CHECK_NOISE_PATTERN_MAX_CHARS),
  consecutiveCount: z.number().int().min(ROUTINE_CHECK_NOISE_SUGGESTION_THRESHOLD).max(10_000),
  suggestedAt: CanonicalTimeSchema,
});

export const RoutineCheckSummarySchema = z.strictObject({
  today: RoutineCheckDailyStatsSchema,
  lastCheckedAt: CanonicalTimeSchema.nullable(),
  lastChangedAt: CanonicalTimeSchema.nullable(),
  lastOutcome: RoutineCheckOutcomeSchema.nullable(),
  lastErrorCode: z.string().max(100).nullable(),
  lastErrorMessage: z.string().max(300).nullable(),
  consecutiveFailures: z.number().int().nonnegative().safe(),
  failureNoticeActive: z.boolean(),
  nextCheckAt: CanonicalTimeSchema.nullable(),
  /**
   * All-time totals from the per-day ledger. Optional: an older computer does not send it, and
   * clients then show no cumulative line.
   */
  total: z
    .strictObject({
      checks: z.number().int().nonnegative().safe(),
      wakes: z.number().int().nonnegative().safe(),
    })
    .optional(),
  /** Rolling 7-day check and wake counts from routine_check_daily. */
  week: z
    .strictObject({
      checks: z.number().int().nonnegative().safe(),
      wakes: z.number().int().nonnegative().safe(),
    })
    .optional(),
  /**
   * Estimated USD saved this week by skipped checks, derived strictly from observed routine run
   * budgets or known catalog prices of the Bot's model. Null/omitted when pricing is unknown.
   */
  estimatedSavedUsd: z.number().nonnegative().nullable().optional(),
  /** Active suggestion when a web check changed 1–2 lines 3 times in a row. */
  noiseSuggestion: RoutineCheckNoiseSuggestionSchema.nullable().optional(),
  /** Active ignored noise rules (auto-detected and user-ignored) for reversible management. */
  noiseRules: z.array(RoutineCheckNoiseRuleSchema).max(ROUTINE_CHECK_NOISE_RULES_MAX).optional(),
});

export const RoutineCheckNowResultSchema = z.strictObject({
  outcome: RoutineCheckOutcomeSchema,
  durationMs: z.number().int().nonnegative().safe(),
  summary: z.string().max(ROUTINE_CHECK_DIFF_MAX_CHARS).nullable(),
  httpStatus: z.number().int().min(100).max(599).nullable().optional(),
  exitCode: z.number().int().nullable().optional(),
  errorCode: z.string().max(100).nullable(),
  errorMessage: z.string().max(300).nullable(),
  checkedAt: CanonicalTimeSchema,
});

/**
 * What saving a check needs: nothing, the access card (local-network origin and/or background
 * reading of an "ask" site), or a refusal no card can lift (cloud metadata, Pi Bot's own
 * services, loopback or mixed local/public answers).
 */
export const RoutineCheckAccessNeedsSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("none") }),
  z.strictObject({
    status: z.literal("confirm"),
    origin: z.string().min(1).max(300),
    host: z.string().min(1).max(253),
    local: z.boolean(),
    background: z.boolean(),
  }),
  z.strictObject({
    status: z.literal("refused"),
    reason: z.enum(["cloud_metadata_denied", "pibot_local_service_denied", "local_network_denied"]),
  }),
]);
export type RoutineCheckAccess = z.infer<typeof RoutineCheckAccessSchema>;
export type RoutineCheckAccessNeeds = z.infer<typeof RoutineCheckAccessNeedsSchema>;

export const RoutineCheckWorkplaceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("bot") }),
  z.strictObject({
    kind: z.literal("folder"),
    folderId: z.union([z.literal("home"), IdSchema]),
    readonly: z.array(IdSchema).max(32).optional(),
    cwd: z.union([z.literal("home"), IdSchema]).optional(),
  }),
]);

export const RoutineCheckNowParamsSchema = z.union([
  z.strictObject({
    id: IdSchema,
    /** Optional unsaved check config to test without mutating stored check state. */
    check: RoutineCheckSchema.optional(),
    /** When testing the saved check (no override), wake the Bot if a change is detected. */
    wakeOnChange: z.boolean().optional(),
  }),
  z.strictObject({
    botId: IdSchema,
    check: RoutineCheckSchema,
    workplace: RoutineCheckWorkplaceSchema.optional(),
  }),
]);

export type RoutineCheckWeb = z.output<typeof RoutineCheckWebSchema>;
export type RoutineCheckFeed = z.output<typeof RoutineCheckFeedSchema>;
export type RoutineCheckStatus = z.output<typeof RoutineCheckStatusSchema>;
export type RoutineCheckCommand = z.output<typeof RoutineCheckCommandSchema>;
export type RoutineCheck = z.output<typeof RoutineCheckSchema>;
export type RoutineCheckInput = z.input<typeof RoutineCheckSchema>;
export type RoutineCheckKind = z.infer<typeof RoutineCheckKindSchema>;
export type RoutineCheckOutcome = z.infer<typeof RoutineCheckOutcomeSchema>;
export type RoutineCheckDailyStats = z.infer<typeof RoutineCheckDailyStatsSchema>;
export type RoutineCheckNoiseRule = z.infer<typeof RoutineCheckNoiseRuleSchema>;
export type RoutineCheckNoiseCandidate = z.infer<typeof RoutineCheckNoiseCandidateSchema>;
export type RoutineCheckNoiseSuggestion = z.infer<typeof RoutineCheckNoiseSuggestionSchema>;
export type RoutineCheckSummary = z.infer<typeof RoutineCheckSummarySchema>;
export type RoutineCheckNowParams = z.input<typeof RoutineCheckNowParamsSchema>;
export type RoutineCheckNowResult = z.infer<typeof RoutineCheckNowResultSchema>;
