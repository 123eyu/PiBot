import { createHash } from "node:crypto";
import type { LocalToolCall } from "@pibot/agent";
import { explainPolicyResult, mustAskNow } from "@pibot/policy";
import type { ApprovalFact } from "@pibot/protocol-base";
import type { PreparedTool, ToolRunContext } from "../../../core/local-types.ts";
import { startedByOthers } from "../../../core/person-words.ts";
import type { LocalService } from "../../../local-service.ts";
import { type BrowserInput, blockedReason } from "../tools.ts";
import {
  type ComposerEntry,
  composerEntry,
  composerKey,
  publishSite,
  withEntry,
} from "./browser-publish.ts";
import { BROWSER_RUN_STEPS, type BrowserRunStepName } from "./browser-run-tools.ts";
import { uploadLabel } from "./upload-attachments.ts";

export interface BrowserRunStep {
  /** 0-based; people and the model read it 1-based. */
  index: number;
  name: BrowserRunStepName;
  /** The single tool call this step is, under the script's own call id (card and audit). */
  call: LocalToolCall;
}

/**
 * The script's steps as single tool calls, built from the model's raw input (already validated
 * by the script schema) so each is parsed and judged by exactly its own tool's path. The script's
 * `tab` fills steps without one and `userBrowser` fills `open` steps without one.
 */
export function browserRunSteps(call: LocalToolCall): BrowserRunStep[] {
  const input = call.input as { steps?: unknown[]; tab?: string; userBrowser?: boolean };
  return (input.steps ?? []).map((raw, index) => {
    const [name, args] = Object.entries(raw as Record<string, Record<string, unknown>>)[0] as [
      BrowserRunStepName,
      Record<string, unknown>,
    ];
    const defaults =
      name === "open"
        ? input.userBrowser !== undefined && args.userBrowser === undefined
          ? { userBrowser: input.userBrowser }
          : {}
        : input.tab !== undefined && args.tab === undefined
          ? { tab: input.tab }
          : {};
    return {
      index,
      name,
      call: { id: call.id, tool: BROWSER_RUN_STEPS[name], input: { ...args, ...defaults } },
    };
  });
}

/**
 * What a person approved for one step on the script's card. A step that asks again while the
 * script runs is covered only when this is unchanged: same step, same site, same files.
 */
export function browserRunApprovalKey(prepared: PreparedTool): string {
  const { result } = prepared;
  return createHash("sha256")
    .update(
      JSON.stringify([
        prepared.call.tool,
        prepared.call.input,
        result.decision,
        result.reason,
        result.category,
        result.domain ?? null,
        result.privateTargets ?? null,
        prepared.sendPaths ?? null,
        // A publishing step is covered only for the very text the card showed.
        prepared.browserPublish ?? null,
        // The very tab it showed. A step on a page the script had yet to open has none.
        prepared.browserPublish || prepared.call.tool === "browser_upload"
          ? (prepared.browserPage?.tab ?? null)
          : null,
        prepared.authorization,
      ]),
    )
    .digest("hex");
}

/** A short, page-free label for a step: the site, the element the model named, the file names. */
export function browserRunStepLabel(
  step: BrowserRunStep,
  language: "zh" | "en",
  uploadNames?: readonly (string | null)[],
  /**
   * For a person's card: the page's name for a ref from the Bot's latest snapshot. A bare ref
   * ("e2") means nothing to a person, so without a name the card says what kind of step it is.
   */
  named?: (ref: string) => { role: string; name: string } | undefined,
): string {
  const zh = language === "zh";
  const input = step.call.input as {
    url?: string;
    ref?: string;
    target?: { role?: string; name?: string; text?: string };
    text?: string;
    paths?: string[];
    keys?: string[];
    direction?: string;
    for?: string;
  };
  const element = (
    input.ref ??
    [input.target?.role, input.target?.name ?? input.target?.text].filter(Boolean).join(" ")
  )
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .slice(0, 60);
  if (named) {
    const known = input.ref
      ? named(input.ref)
          ?.name.replace(/[\p{Cc}\p{Cf}]+/gu, " ")
          .trim()
          .slice(0, 60)
      : (input.target?.name ?? input.target?.text ?? "")
          .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
          .trim()
          .slice(0, 60);
    const quoted = known ? (zh ? `「${known}」` : `"${known}"`) : "";
    const count = input.text?.length ?? 0;
    switch (step.name) {
      case "click":
        return zh
          ? quoted
            ? `点击${quoted}`
            : "点击页面上的一个按钮或链接"
          : quoted
            ? `click ${quoted}`
            : "click a button or link on the page";
      case "type":
        return zh
          ? `在${quoted || "输入框"}里输入 ${count} 个字`
          : `type ${count} characters into ${quoted || "a text box"}`;
      case "select":
        return zh
          ? `在${quoted || "下拉框"}里选择一项`
          : `choose an option in ${quoted || "a list"}`;
      default:
        break;
    }
  }
  switch (step.name) {
    case "open":
      return zh ? `打开 ${siteOf(input.url)}` : `open ${siteOf(input.url)}`;
    case "click":
      return zh ? `点击 ${element}` : `click ${element}`;
    case "type":
      return zh
        ? `在 ${element} 输入 ${input.text?.length ?? 0} 个字`
        : `type ${input.text?.length ?? 0} characters into ${element}`;
    case "select":
      return zh ? `选择 ${element}` : `choose in ${element}`;
    case "keys":
      return zh ? `按键 ${(input.keys ?? []).join("+")}` : `press ${(input.keys ?? []).join("+")}`;
    case "upload": {
      // A chat attachment is named as the person's file, as the page receives it.
      const files = uploadLabel(input.paths ?? [], uploadNames).slice(0, 120);
      return zh ? `上传 ${files}` : `upload ${files}`;
    }
    case "scroll":
      return zh ? `滚动 ${input.direction ?? ""}` : `scroll ${input.direction ?? ""}`;
    case "back":
      return zh ? "后退" : "go back";
    case "wait":
      return zh ? `等待 ${input.for ?? ""}` : `wait for ${input.for ?? ""}`;
  }
}

function siteOf(url: string | undefined) {
  try {
    const parsed = new URL(url ?? "");
    return parsed.protocol === "file:" ? "file" : parsed.host;
  } catch {
    return "page";
  }
}

/**
 * Every step is prepared as its single tool before anything runs, page actions on the page an
 * earlier `open` of the script loads. One refusal refuses the script (nothing runs); the steps
 * that ask share one card listing them, which is never remembered. While the script runs each
 * step is judged again on the real page (browser-run.ts); this card covers a step only when its
 * judgement is unchanged.
 */
export async function prepareBrowserRun(
  local: LocalService,
  context: ToolRunContext,
  call: LocalToolCall,
  prepare: (
    step: LocalToolCall,
    pageUrl: string | undefined,
    composer: Map<string, ComposerEntry[]>,
  ) => Promise<PreparedTool>,
): Promise<PreparedTool> {
  const steps = browserRunSteps(call);
  const checks: PreparedTool[] = [];
  let pageUrl: string | undefined;
  // What the page will hold when each step runs: a publishing step is judged with the text the
  // script's own earlier steps type, exactly as when it runs (browser-run.ts judges it again).
  const drafts = new Map<string, ComposerEntry[]>();
  for (const step of steps) {
    const prepared = await prepare(step.call, step.name === "open" ? undefined : pageUrl, drafts);
    const key = composerKey(local, context, prepared.browserPage?.tab ?? "");
    let pending = drafts.get(key) ?? local.browserComposer.entries(key);
    checks.push(prepared);
    if (prepared.result.decision === "deny") break;
    if (step.name === "open") {
      pageUrl = String(step.call.input.url);
      pending = [];
    } else if (step.name === "back") pending = [];
    else if (prepared.browserPublish?.label) {
      const site = prepared.browserPublish.site;
      pending = pending.filter((entry) => entry.site !== site);
    } else {
      const site = publishSite(prepared.browserPage?.url ?? pageUrl);
      const entry = composerEntry(
        local,
        key,
        { tool: step.call.tool, args: step.call.input } as BrowserInput,
        site,
        prepared.uploadNames,
      );
      if (entry) pending = withEntry(pending, entry);
    }
    drafts.set(key, pending);
  }
  const base = checks[0] as PreparedTool;
  const shared = {
    settings: base.settings,
    roots: base.roots,
    cwd: base.cwd,
    home: base.home,
    authorization: base.authorization,
    ...(base.boundary ? { boundary: base.boundary } : {}),
    ...(base.displayFolders ? { displayFolders: base.displayFolders } : {}),
  };
  const language = context.language;
  const deniedAt = checks.findIndex((prepared) => prepared.result.decision === "deny");
  if (deniedAt >= 0) {
    const denied = checks[deniedAt] as PreparedTool;
    const step = steps[deniedAt] as BrowserRunStep;
    return {
      ...shared,
      call,
      result: denied.result,
      // The model reads which step stopped the script; nothing ran.
      refusalText: `browser_run did not start: step ${deniedAt + 1} (${browserRunStepLabel(step, "en")}) is not allowed, so no step ran. ${
        denied.refusalText ?? blockedReason(denied.result.reason, denied.result.category)
      }`,
      browserRunApprovals: [],
    };
  }
  // A routine's pre-authorization answers a step the same way it answers the single tool (when
  // the step runs, through approveDerived), so such a step is not put on a card nobody would see.
  // No batch answer for someone else's outward step.
  // A null key routes it through approveDerived on the live page.
  const others = context.externalRequest || startedByOthers(local.deps.db, context.runId);
  // One yes is for one message: several in a script are asked one by one, on the live page.
  const several = checks.filter((prepared) => prepared.browserPublish).length > 1;
  const asks = (prepared: PreparedTool) =>
    prepared.result.decision === "ask" &&
    !(prepared.browserPublish && (others || several)) &&
    !(others && prepared.result.reason === "browser_sensitive_confirmation") &&
    !local.unattendedAuthorization.match(context, prepared, true);
  const asked = checks.flatMap((prepared, index) => (asks(prepared) ? [index] : []));
  const approvals = checks.map((prepared) =>
    asks(prepared) ? browserRunApprovalKey(prepared) : null,
  );
  if (!asked.length) {
    // Nothing for a person to answer now; a pre-authorized step is matched again when it runs.
    const allowed =
      checks.find((prepared) => prepared.result.decision === "ask") ??
      checks.find((prepared) => prepared.result.reason === "yolo") ??
      base;
    return {
      ...shared,
      call,
      result:
        allowed.result.decision === "ask"
          ? explainPolicyResult(
              { ...allowed.result, decision: "allow", canRemember: false },
              "boundary",
              "browser_run_batch_consent",
              "narrow",
            )
          : allowed.result,
      browserRunApprovals: approvals,
    };
  }
  // A step that must be answered now (publish, upload, private address) decides how the card is
  // treated, so neither YOLO nor "allow this round" can answer the card it is on.
  const selected = checks[
    asked.find((index) => mustAskNow(checks[index]?.result)) ?? (asked[0] as number)
  ] as PreparedTool;
  const seen = new Set<string>();
  const facts: ApprovalFact[] = [];
  const add = (fact: ApprovalFact) => {
    const key = `${fact.kind}:${fact.labelKey ?? ""}:${fact.value}`;
    if (seen.has(key)) return;
    seen.add(key);
    facts.push(fact);
  };
  // A page action on a site an earlier open of the script asks to visit is that same question.
  const visits = new Set<string>();
  for (const index of asked) {
    const step = steps[index] as BrowserRunStep;
    const domain = (checks[index] as PreparedTool).result.domain;
    if (step.name === "open" && domain) visits.add(domain);
    else if (!mustAskNow((checks[index] as PreparedTool).result) && domain && visits.has(domain))
      continue;
    for (const fact of (checks[index] as PreparedTool).result.facts) add(fact);
    // The latest snapshot names refs only until the script loads another page.
    const reloaded = steps
      .slice(0, index)
      .some((earlier) => earlier.name === "open" || earlier.name === "back");
    const label = browserRunStepLabel(
      step,
      language,
      (checks[index] as PreparedTool).uploadNames,
      (ref) =>
        reloaded
          ? undefined
          : local.browserComposer.named(
              composerKey(local, context, ""),
              checks[index]?.browserPage?.tab,
              ref,
            ),
    );
    add({
      kind: "warning",
      value:
        language === "zh"
          ? `第 ${index + 1} 步：${local.deps.redactor.redact(label)}`
          : `Step ${index + 1}: ${local.deps.redactor.redact(label)}`,
    });
  }
  add({
    kind: "warning",
    value:
      language === "zh"
        ? `共 ${steps.length} 步，批准后一次做完；中途要去新网站或提交表单时会再问你`
        : `${steps.length} steps in one go once approved; a new site or a form submission during the run is asked separately`,
  });
  const result = explainPolicyResult(
    {
      ...selected.result,
      facts,
      risk: checks.some((prepared) => prepared.result.risk === "danger") ? "danger" : "normal",
      canRemember: false,
      // Every local-network address the card lists is opened for this run once it is approved.
      ...(asked.some((index) => checks[index]?.result.privateTargets?.length)
        ? {
            privateTargets: [
              ...new Set(asked.flatMap((index) => checks[index]?.result.privateTargets ?? [])),
            ],
          }
        : {}),
    },
    "boundary",
    "browser_run_batch_consent",
    "narrow",
  );
  delete result.grantScope;
  return { ...shared, call, result, browserRunApprovals: approvals };
}
