import { z } from "zod";
import { ComputerApprovalRequestSchema } from "../computer/apps.ts";
import { DraftContentSchema, DraftMetadataSchema } from "../connectors/drafts.ts";
import { ConnectorNetworkSiteSchema } from "../connectors/network.ts";
import { IdSchema } from "../core/ids.ts";
import { BotPageSchema, PageSchema } from "../core/page.ts";
import { LoginApprovalRequestSchema } from "../credentials/site.ts";
import { ModelPreferenceSchema } from "../providers/providers.ts";
import { GrantScopeSchema } from "./grants.ts";
import { computerCardText } from "./island-text.ts";
import { PolicyStepSchema } from "./policy-explain.ts";
import { CategorySchema, DomainSchema, IsolationSchema } from "./settings.ts";
import { SpokenNoSchema } from "./spoken-approval.ts";
import {
  RoutineNonRememberableReasonSchema,
  RoutinePreauthInputSchema,
} from "./unattended-preauth.ts";

const text = z.string().min(1);
const time = z.iso.datetime();
const count = z.number().int().nonnegative().safe();
export const ApprovalCategorySchema = z.union([CategorySchema, z.literal("memory")]);
export const RiskSchema = z.enum(["normal", "danger"]);
export const ApprovalStatusSchema = z.enum([
  "pending",
  "allowed",
  "denied",
  "auto_denied",
  "cancelled",
  "expired",
]);
export const ApprovalFinalStatusSchema = ApprovalStatusSchema.exclude(["pending"]);
export const ApprovalFactSchema = z.strictObject({
  kind: z.enum(["program", "read", "write", "network", "cwd", "warning"]),
  value: text,
  risk: RiskSchema.optional(),
  /**
   * Row name in the card's own language, for cards that list a change field by field (the
   * default Pi's management and dispatch cards); absent rows are named by `kind`.
   */
  label: z.string().min(1).max(80).optional(),
  labelKey: z
    .enum([
      "library",
      "note",
      "diff",
      "videoModel",
      "memoryUser",
      "memoryBot",
      "memoryGroup",
      "memoryProject",
      "memoryChange",
      "memoryRemove",
      "memoryNote",
      // A publishing browser step: the account, the final text, the attached files, a translation note.
      "publishAccount",
      "publishText",
      "publishFiles",
      "translation",
    ])
    .optional(),
});
// The card's title and facts in each UI language, so a language switch also changes
// cards created before it. Optional: older approvals only have `title` / `facts`.
export const ApprovalTextSchema = z.strictObject({
  title: text,
  /** One sentence under the title that says what happens after "allow". */
  lead: z.string().max(1000).optional(),
  facts: z.array(ApprovalFactSchema),
});
export const ApprovalModelOptionSchema = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  label: z.string().min(1).max(500),
  localized: z.strictObject({ zh: ApprovalTextSchema, en: ApprovalTextSchema }),
});
export type ApprovalModelOption = z.infer<typeof ApprovalModelOptionSchema>;
export const ApprovalPreflightItemSchema = z.strictObject({
  kind: z.enum(["domain", "folder", "outside_program"]),
  target: text.max(512),
  why: z.string().max(400),
});
export type ApprovalPreflightItem = z.infer<typeof ApprovalPreflightItemSchema>;
export const ApprovalPlainSummarySchema = z.strictObject({
  /** Which user-facing areas this action touches: files, accounts/money, computer, or privacy. */
  concerns: z.array(z.enum(["files", "account_money", "computer", "privacy"])).max(4),
  undoable: z.boolean(),
  recommended: z.enum(["allow", "allow_once", "deny"]),
  targetLabel: z.strictObject({ zh: z.string().max(300), en: z.string().max(300) }).optional(),
  dataExposure: z.strictObject({ zh: z.string().max(400), en: z.string().max(400) }).optional(),
  denyImpact: z.strictObject({ zh: z.string().max(400), en: z.string().max(400) }).optional(),
});
export type ApprovalPlainSummary = z.infer<typeof ApprovalPlainSummarySchema>;
export const ApprovalSchema = z
  .strictObject({
    id: IdSchema,
    botId: IdSchema,
    runId: IdSchema,
    messageId: IdSchema,
    conversationId: IdSchema.nullable().optional(),
    toolCallId: text,
    source: z.enum(["chat", "routine", "trial"]).optional(),
    routineRunId: IdSchema.nullable().optional(),
    canPreauthorize: z.boolean().optional(),
    /** Primary action hint for routine cards: "Always allow for this routine" is primary, "only once" secondary. */
    preauthorizeDefault: z.literal(true).optional(),
    /** Narrowed scope (folder, command/script hash, domain, app) remembered when preauthorize is chosen. */
    preauthorizeScope: RoutinePreauthInputSchema.optional(),
    /** Why this routine/trial operation cannot be remembered into routine pre-authorizations. */
    nonPreauthorizableReason: RoutineNonRememberableReasonSchema.optional(),
    category: ApprovalCategorySchema,
    risk: RiskSchema,
    title: text,
    conversationWebDomain: DomainSchema.optional(),
    taskWebRead: z.literal(true).optional(),
    /** ACP editor terminal: the card may be answered "allow for this session" (never a grant). */
    editorSession: z.literal(true).optional(),
    /** The ACP client may show status, but must not offer a permission decision. */
    pibotConfirmation: z.literal(true).optional(),
    searchDisclosure: z
      .strictObject({
        provider: z.enum(["duckduckgo", "bing", "keyless"]),
        querySummary: text.max(240),
      })
      .optional(),
    command: text.optional(),
    url: text.optional(),
    domain: DomainSchema.optional(),
    facts: z.array(ApprovalFactSchema),
    explanation: z.array(PolicyStepSchema).max(200).optional(),
    localized: z.strictObject({ zh: ApprovalTextSchema, en: ApprovalTextSchema }).optional(),
    videoModel: ModelPreferenceSchema.optional(),
    modelOptions: z.array(ApprovalModelOptionSchema).optional(),
    grantScope: z.lazy(() => GrantScopeSchema).optional(),
    // Display only: a paid image scope names its provider by id, which is not for people.
    grantScopeProviderName: z.string().max(200).optional(),
    /**
     * The phone's screen when a Bot asked to act on it, so the person sees what the step targets.
     * Downscaled JPEG/PNG; display only, the decision is bound by the call itself.
     */
    screenshot: z
      .strictObject({
        mimeType: z.enum(["image/jpeg", "image/png"]),
        data: z
          .string()
          .min(1)
          .max(1_400_000)
          .regex(/^[A-Za-z0-9+/]+={0,2}$/),
      })
      .optional(),
    // Grant card payload; resolved through `computer.grant.resolve`, never remembered.
    computer: ComputerApprovalRequestSchema.optional(),
    // First-login card; resolved through `credentials.login.resolve` (account choice).
    login: LoginApprovalRequestSchema.optional(),
    connectorNetworkSite: ConnectorNetworkSiteSchema.optional(),
    connectorConsent: z
      .strictObject({
        connectorId: IdSchema,
        revision: count.positive(),
        display: z
          .strictObject({
            name: z.strictObject({ zh: z.string().max(512), en: z.string().max(512) }),
            tool: z.string().max(4096),
            description: z.string().max(4096),
          })
          .optional(),
      })
      .optional(),
    // Display only: a connection tool card names the connection and the tool in words. The
    // decision is bound by the call itself (connector id, catalog version), never by this text.
    connectorCall: z
      .strictObject({
        bot: z.string().max(200),
        name: z.string().max(512),
        tool: z.string().max(4096),
        label: z.strictObject({ zh: z.string().max(4096), en: z.string().max(4096) }).optional(),
      })
      .optional(),
    secretUses: z
      .array(
        z.strictObject({
          name: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
          revision: z.number().int().positive().safe(),
        }),
      )
      .max(200)
      .optional(),
    rememberOnly: z.literal("secrets").optional(),
    canRememberSecrets: z.boolean().optional(),
    draft: DraftMetadataSchema.optional(),
    /** What a file or memory tool does, where the category alone does not tell. */
    action: z
      .enum(["send", "write", "trash", "memoryAdd", "memoryChange", "memoryDelete"])
      .optional(),
    /** A computer step that leaves this computer. */
    outward: z
      .strictObject({
        /** Absent when what the step does could not be told. */
        deed: z.enum(["send", "pay", "delete", "discard"]).optional(),
        /** The person asked for it themselves, typed or by voice. */
        asked: z.literal(true).optional(),
        /** Part of the window was not read, so the card cannot say everything. */
        partial: z.literal(true).optional(),
        /**
         * What is filled in in that window, for whoever answers at this computer. It is not sent to
         * phones, and is dropped once the card is closed.
         */
        fields: z
          .array(z.strictObject({ label: z.string().max(80).optional(), value: text }))
          .max(6)
          .optional(),
      })
      .optional(),
    canRemember: z.boolean(),
    /** Direct-run choice. False means only a one-time approval is available. */
    directRunRemember: z
      .union([z.strictObject({ folder: text.max(4096), program: text.max(256) }), z.literal(false)])
      .optional(),
    canAddWritableFolder: z.boolean().optional(),
    /**
     * A dispatch card that can also switch YOLO on for the topic the task opens: the person
     * chooses on the card ("auto-approve this task"), answered with `autoApproveTask`.
     */
    taskAutoApprove: z.literal(true).optional(),
    /**
     * Windows only, set when this computer has not agreed to run ordinary commands directly: on a
     * dispatch card, auto-approve would still leave the task's commands asking.
     */
    windowsCommandsAsk: z.literal(true).optional(),
    /**
     * An ordinary Windows command card on a computer without that consent: "Agree and run
     * directly" records the consent and allows this round, answered with `grantWindowsConsent`.
     */
    windowsConsentOffer: z.literal(true).optional(),
    /**
     * Unisolated Windows command card when WSL cannot be enabled and the native Windows sandbox
     * fallback is available to install right from the card.
     */
    winNativeSandboxOffer: z.literal(true).optional(),
    /** Plain-language summary rendered above collapsible technical details. */
    plainSummary: ApprovalPlainSummarySchema.optional(),
    /** Redacted source label when requested after reading untrusted web or email content. */
    afterUntrustedSource: z.string().min(1).max(200).optional(),
    /** Prompt shown on the 3rd+ approval card of one task to offer broader folder trust or remembering. */
    repeatSuggestion: z
      .strictObject({
        count: z.number().int().min(3),
        kind: z.string().min(1).max(64),
        projectFolder: z.boolean(),
        folderPath: z.string().min(1).max(4096).optional(),
      })
      .optional(),
    /** Declared level-2 needs for a single preflight approval card before a task begins. */
    preflightItems: z.array(ApprovalPreflightItemSchema).min(1).max(32).optional(),
    /** Shared identifier grouping concurrent level-2 cards emitted in the same assistant turn. */
    batchGroupId: IdSchema.optional(),
    expiresAt: time,
    isolation: IsolationSchema,
    status: ApprovalStatusSchema,
    remembered: z.boolean(),
    /**
     * A paused card closed because its conversation moved on (later turns, a closed task): no run
     * can take its answer any more, so it shows as out of date instead of a plain expiry.
     */
    superseded: z.literal(true).optional(),
    createdAt: time,
    resolvedAt: time.nullable(),
  })
  .refine((a) => {
    const source = a.source ?? (a.routineRunId ? "routine" : "chat");
    return (
      (source === "chat") === (a.routineRunId == null) &&
      (source === "chat" ||
        !a.canRemember ||
        (a.category === "send_out" && a.draft?.canRememberTool === true)) &&
      (!a.canPreauthorize || (source === "routine" && a.risk === "normal")) &&
      (!a.preauthorizeDefault || a.canPreauthorize === true) &&
      (!a.preauthorizeScope || a.canPreauthorize === true)
    );
  }, "Invalid approval origin")
  .refine(
    (a) => a.category !== "memory" || (!a.canRemember && !a.canPreauthorize && !a.grantScope),
    "Memory confirmation cannot grant authority",
  )
  .refine(
    (a) =>
      !a.connectorNetworkSite || (a.category === "connector" && !a.canRemember && !a.grantScope),
    "Invalid connection network approval",
  )
  .refine(
    (a) => !a.computer || (a.category === "computer" && !a.canRemember),
    "Invalid computer approval",
  )
  .refine(
    (a) =>
      (!a.conversationWebDomain && !a.taskWebRead) ||
      (a.category === "web" &&
        a.risk === "normal" &&
        !a.routineRunId &&
        !a.login &&
        !a.computer &&
        !a.searchDisclosure &&
        !a.secretUses?.length &&
        !(a.conversationWebDomain && a.taskWebRead)),
    "Invalid conversation website consent",
  )
  .refine(
    (a) =>
      !a.editorSession ||
      (a.category === "run_command" &&
        a.risk === "normal" &&
        !a.canRemember &&
        !a.routineRunId &&
        !a.secretUses?.length),
    "Invalid session command consent",
  )
  .refine((a) => !a.login || (a.category === "web" && !a.computer), "Invalid login approval")
  .refine(
    (a) =>
      a.directRunRemember === undefined ||
      (a.category === "run_command" &&
        // Recoverable project work outside the sandbox may be remembered by kind instead.
        (a.directRunRemember === false
          ? !a.canRemember || a.risk === "normal"
          : !a.canRemember && !a.routineRunId && !a.secretUses?.length)),
    "Invalid direct-run consent",
  )
  .refine(
    (a) =>
      !a.connectorConsent ||
      (a.category === "connector" &&
        a.canRemember &&
        a.risk === "normal" &&
        a.grantScope?.kind === "connector" &&
        a.grantScope.connectorId === a.connectorConsent.connectorId &&
        !a.draft &&
        !a.routineRunId &&
        !a.computer &&
        !a.login &&
        !a.secretUses?.length),
    "Invalid connector consent",
  );
export const ApprovalEvents = {
  "approval.requested": ApprovalSchema,
  "approval.resolved": z.strictObject({
    id: IdSchema,
    status: ApprovalFinalStatusSchema,
    remembered: z.boolean(),
    superseded: z.literal(true).optional(),
  }),
} as const;
export const ApprovalPageSchema = BotPageSchema.extend({
  source: z.enum(["chat", "routine", "trial"]).optional(),
  routineRunId: IdSchema.optional(),
});
const _botId = z.strictObject({ botId: IdSchema });
const ok = z.strictObject({ ok: z.literal(true) });
export const PhoneDraftReviewSchema = z.strictObject({
  kind: z.literal("draft"),
  content: DraftContentSchema,
  target: DraftMetadataSchema.shape.target,
  contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
export type PhoneDraftReview = z.output<typeof PhoneDraftReviewSchema>;
export const ApprovalMethods = {
  "approvals.phoneReview": {
    params: z.strictObject({ id: IdSchema }),
    result: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("desktop") }),
      z.strictObject({ kind: z.literal("ready") }),
      PhoneDraftReviewSchema,
    ]),
  },
  "approvals.addWritableFolder": {
    params: z.strictObject({ id: IdSchema }),
    result: z.strictObject({ added: z.boolean() }),
  },
  "approvals.resolve": {
    params: z.strictObject({
      id: IdSchema,
      decision: z.enum(["allow", "deny"]),
      remember: z.boolean(),
      rememberDirectRun: z.literal(true).optional(),
      rememberSecrets: z
        .array(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/))
        .max(200)
        .refine((names) => new Set(names).size === names.length)
        .optional(),
      preauthorize: z.boolean().optional(),
      allowConversation: z.boolean().optional(),
      allowTaskWeb: z.boolean().optional(),
      /** ACP "allow for this session": this command shape, in this ACP session only. */
      allowSession: z.boolean().optional(),
      /** "Allow this kind for the rest of this round": the card's category, this run only. */
      allowRun: z.literal(true).optional(),
      /** With `allowRun` on a `windowsConsentOffer` card: also record this computer's consent. */
      grantWindowsConsent: z.literal(true).optional(),
      /** Dispatch card: turn YOLO on in the topic the dispatched task opens. */
      autoApproveTask: z.literal(true).optional(),
      conversationId: IdSchema.optional(),
      connectorConsent: z.enum(["once", "bot", "all"]).optional(),
      modelOptionId: ApprovalModelOptionSchema.shape.id.optional(),
      /** Record a revocable project-folder trust grant for this Bot and exact folder. */
      trustProjectFolder: z.literal(true).optional(),
      /** Selected zero-based item indexes approved on a preflight needs card (omitted means all). */
      preflightApproved: z.array(z.number().int().nonnegative()).max(32).optional(),
      /** Desktop-main caller surface (`island` vs OS `notification`); ignored/rejected elsewhere. */
      surface: z.enum(["island", "notification"]).optional(),
      /** Refused by voice in conversation mode. Never with "allow". */
      spoken: SpokenNoSchema.optional(),
    }),
    /** `superseded`: the paused card was out of date and is now closed; nothing was run. */
    result: ok.extend({ superseded: z.literal(true).optional() }),
  },
  "approvals.pending": { params: ApprovalPageSchema, result: z.array(ApprovalSchema).max(200) },
  "approvals.groupTimeline": {
    params: PageSchema.extend({ groupId: IdSchema, topicId: IdSchema, since: time.optional() }),
    result: z.array(ApprovalSchema).max(200),
  },
  "approvals.groupFocus": {
    params: z.strictObject({ groupId: IdSchema }),
    result: z.strictObject({ topicId: IdSchema, approvalId: IdSchema }).nullable(),
  },
} as const;
export type Approval = z.infer<typeof ApprovalSchema>;
export type ApprovalFact = z.infer<typeof ApprovalFactSchema>;
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;
export type ApprovalFinalStatus = z.infer<typeof ApprovalFinalStatusSchema>;

/**
 * Whether a pending approval is a simple confirmation that may be answered directly on the
 * Live Island (calendar, send draft, or normal-risk one-time allow). Dangerous, outside-sandbox,
 * persistent/multi-choice, login, secret or security-settings cards always open in the main
 * window, and so do computer cards whose meaning the island cannot show in full.
 */
export function isSimpleIslandApproval(
  approval: Pick<
    Approval,
    | "status"
    | "risk"
    | "category"
    | "isolation"
    | "computer"
    | "login"
    | "connectorConsent"
    | "connectorNetworkSite"
    | "modelOptions"
    | "secretUses"
    | "canAddWritableFolder"
    | "taskAutoApprove"
    | "windowsConsentOffer"
    | "directRunRemember"
    | "pibotConfirmation"
    | "draft"
    | "id"
    | "afterUntrustedSource"
    | "outward"
    | "localized"
  >,
): boolean {
  if (approval.status !== "pending" || approval.risk !== "normal") return false;
  if (
    approval.isolation.reason === "outside_sandbox" ||
    approval.isolation.windowsYoloConsent === true
  )
    return false;
  if (
    approval.login ||
    approval.connectorConsent ||
    approval.connectorNetworkSite ||
    approval.modelOptions?.length ||
    approval.secretUses?.length ||
    approval.windowsConsentOffer ||
    approval.pibotConfirmation ||
    approval.category === "settings_change"
  )
    return false;
  if (approval.computer || approval.outward) return computerCardText(approval) !== undefined;
  if (approval.draft) return true;
  if (approval.category === "run_command" && !approval.isolation.available) return false;
  return (
    approval.category === "read_file" ||
    approval.category === "write_file" ||
    approval.category === "web" ||
    approval.category === "connector" ||
    approval.category === "send_out" ||
    approval.category === "memory" ||
    approval.category === "run_command"
  );
}
