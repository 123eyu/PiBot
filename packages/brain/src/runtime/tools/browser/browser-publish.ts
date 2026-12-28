import { accountFieldName, browserPublishTarget, composerFieldName } from "@pibot/policy";
import { type ApprovalFact, buttonAction } from "@pibot/protocol-base";
import type { ToolRunContext } from "../../../core/local-types.ts";
import { runPermissionScope } from "../../../core/run-permissions.ts";
import type { LocalService } from "../../../local-service.ts";
import type { BrowserInput } from "../tools.ts";
import { uploadFileNames } from "./upload-attachments.ts";

/** Something the Bot put on a site that has not gone out yet: a field's text or chosen files. */
export interface ComposerEntry {
  site: string;
  /** Which field, so typing into it again replaces its text (browser_type replaces). */
  field: string;
  /** The field's name as the page shows it ("" when unknown). */
  label: string;
  text: string;
  upload?: true;
  /** Login / account identifier typed on this site; shown separately from publish content. */
  account?: true;
  /** The person already allowed it to go out with this unnamed button, which may have sent it. */
  offered?: string;
}

const pressedBy = (args: Args, element: Element | undefined) =>
  JSON.stringify([args.ref ?? args.target ?? "", element?.role ?? ""]);

/** What a publishing step sends, judged before it runs and bound into its approval. */
export interface BrowserPublish {
  site: string;
  /** The publish button or composer field ("" when Pi Bot cannot name it). */
  label: string;
  entries: ComposerEntry[];
  /** Somebody else's task: what a yes let out through an unnamed control is still kept in mind. */
  others?: true;
}

type Element = { role: string; name: string };
interface ComposerState {
  entries: ComposerEntry[];
  /** Ref → element from the Bot's latest snapshot, to name a ref the model clicks. */
  elements: Map<string, Element>;
  at: number;
}

// Typed text left alone this long is not judged as waiting to go out any more.
const COMPOSER_TTL_MS = 30 * 60_000;
const MAX_ENTRIES = 20;
const MAX_ELEMENTS = 5000;
// Both snapshot formats: the Bot browser's `- button "Save" [ref=e5]` and the extension's.
const LINE = /^\s*(?:-\s+)?(\S+)(?:\s+"((?:[^"\\]|\\.)*)")?.*?\[ref=(e[1-9][0-9]{0,6})\]/;

/**
 * Per Bot browser: what the Bot typed or chose on each site and has not sent yet, and the names
 * behind the refs of its latest snapshot. Kept across runs, because a Bot often types in one turn
 * and presses Post after the person answered in the next.
 */
export class BrowserComposer {
  private readonly states = new Map<string, ComposerState>();

  private state(key: string): ComposerState {
    const now = Date.now();
    for (const [other, state] of this.states)
      if (now - state.at > COMPOSER_TTL_MS) this.states.delete(other);
    let state = this.states.get(key);
    if (!state) {
      state = { entries: [], elements: new Map(), at: now };
      this.states.set(key, state);
    }
    return state;
  }

  entries(key: string): ComposerEntry[] {
    return [...this.state(key).entries];
  }

  /** What waits in any tab of this browser, for a step whose tab could not be found out. */
  anywhere(browser: string): ComposerEntry[] {
    return [...this.states].flatMap(([key, state]) =>
      key.startsWith(browser) && Date.now() - state.at <= COMPOSER_TTL_MS ? state.entries : [],
    );
  }

  /** Every tab of this browser is gone. */
  forget(browser: string) {
    for (const key of this.states.keys()) if (key.startsWith(browser)) this.states.delete(key);
  }

  offered(key: string, site: string, by: string) {
    const state = this.states.get(key);
    if (state)
      state.entries = state.entries.map((entry) =>
        entry.site === site ? { ...entry, offered: by } : entry,
      );
  }

  element(key: string, ref: string): Element | undefined {
    return this.states.get(key)?.elements.get(ref);
  }

  /** For a step whose tab was not looked up: the name comes from the browser's latest snapshot. */
  named(browser: string, tab: string | undefined, ref: string): Element | undefined {
    if (tab) return this.element(`${browser}${tab}`, ref);
    let latest: ComposerState | undefined;
    for (const [key, state] of this.states)
      if (key.startsWith(browser) && state.elements.size && state.at >= (latest?.at ?? 0))
        latest = state;
    return latest?.elements.get(ref);
  }

  /** A snapshot renews the refs: the latest one names them. */
  snapshot(key: string, tree: string) {
    const elements = new Map<string, Element>();
    for (const line of tree.split("\n")) {
      const match = LINE.exec(line);
      if (!match) continue;
      elements.set(match[3] as string, {
        role: (match[1] ?? "").toLowerCase(),
        name: unquote(match[2]),
      });
      if (elements.size >= MAX_ELEMENTS) break;
    }
    const state = this.state(key);
    state.elements = elements;
    state.at = Date.now();
  }

  add(key: string, entry: ComposerEntry) {
    const state = this.state(key);
    state.entries = withEntry(state.entries, entry);
    state.at = Date.now();
  }

  /** What was sent (a publish step ran), or a page load discarded it. */
  clear(key: string, site?: string) {
    const state = this.states.get(key);
    if (!state) return;
    state.entries = site ? state.entries.filter((entry) => entry.site !== site) : [];
    if (!site) state.elements.clear();
  }
}

function unquote(value: string | undefined) {
  if (value === undefined) return "";
  try {
    return JSON.parse(`"${value}"`) as string;
  } catch {
    // The extension does not escape names; the raw text is the name.
    return value;
  }
}

export function withEntry(entries: readonly ComposerEntry[], entry: ComposerEntry) {
  return [
    ...entries.filter((item) => item.site !== entry.site || item.field !== entry.field),
    entry,
  ].slice(-MAX_ENTRIES);
}

/** Refs and drafts belong to one tab. The empty tab is only for a projected script page. */
export function composerKey(local: LocalService, context: ToolRunContext, tab: string) {
  return `${runPermissionScope(local, context) ?? ""}:${context.botId}:${tab}`;
}

/** A third-party site the Bot browser is on; the Bot's own loopback server is not one. */
export function publishSite(url: string | undefined): string | undefined {
  try {
    const parsed = new URL(url ?? "");
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost") || host === "[::1]") return undefined;
    if (/^127\./.test(host)) return undefined;
    return host;
  } catch {
    return undefined;
  }
}

type Args = {
  ref?: string;
  target?: { role?: string; name?: string; text?: string };
  text?: string;
  paths?: string[];
  keys?: string[];
  submit?: boolean;
  screenshotId?: string;
};

const searchFieldName = (entry: ComposerEntry) =>
  !entry.upload &&
  (/^searchbox\|/i.test(entry.field) ||
    /search|find|filter|搜索|搜尋|查找|筛选|篩選/i.test(entry.label));

/** The element a step names, as far as Pi Bot knows it; undefined when it cannot tell. */
function elementOf(local: LocalService, key: string, args: Args): Element | undefined {
  if (args.ref)
    return key.endsWith(":")
      ? local.browserComposer.named(key, undefined, args.ref)
      : local.browserComposer.element(key, args.ref);
  if (args.target)
    return { role: args.target.role ?? "", name: args.target.name ?? args.target.text ?? "" };
  return undefined;
}

/** A click on a link or a download button, with nothing of the Bot's waiting on that page. */
export function onlyFetches(
  local: LocalService,
  context: ToolRunContext,
  input: BrowserInput,
  page: { tab: string; url: string } | undefined,
) {
  if (input.tool !== "browser_click") return false;
  const browser = composerKey(local, context, "");
  const site = publishSite(page?.url);
  const waiting = page
    ? local.browserComposer.entries(`${browser}${page.tab}`)
    : local.browserComposer.anywhere(browser);
  if (waiting.some((entry) => !site || entry.site === site)) return false;
  const { ref } = input.args as Args;
  const element = ref
    ? local.browserComposer.named(browser, page?.tab, ref)
    : elementOf(local, browser, input.args);
  // "Buy now" may be a link, and "Pay and download" pays.
  if (buttonAction(element?.name ?? "")) return false;
  return (
    element?.role === "link" ||
    /\b(?:download|export)\b|下载|下載|导出|匯出/i.test(element?.name ?? "")
  );
}

const MAIL_OR_CHAT =
  /(?:^|\.)(?:mail\.google\.com|outlook\.(?:live|office|office365|cloud\.microsoft)(?:\.com)?|web\.whatsapp\.com|web\.telegram\.org|slack\.com|discord\.com|teams\.(?:microsoft|live)\.com|messenger\.com|mail\.(?:qq|163|126|yahoo|proton)\.(?:com|me)|wx\.qq\.com|feishu\.cn|larksuite\.com|dingtalk\.com)$/i;
/** Whether a page belongs to a known mail or chat service. */
export function mailOrChat(pageUrl: string | undefined): boolean {
  const site = publishSite(pageUrl);
  return !!site && MAIL_OR_CHAT.test(site);
}

/** "Send" on a mail or chat page: a draft from before can go out with nothing filled in now. */
export function sendsWhatWaits(
  local: LocalService,
  key: string,
  input: BrowserInput,
  pageUrl: string | undefined,
): boolean {
  if (!mailOrChat(pageUrl)) return false;
  const keys = input.tool === "browser_keys" ? input.args.keys.map((k) => k.toLowerCase()) : [];
  const enter = keys.some((k) => k === "enter" || k === "return");
  if (enter && keys.some((k) => k === "cmd" || k === "ctrl" || k === "meta")) return true;
  if (input.tool !== "browser_click" && !enter && !keys.includes("space")) return false;
  return /^(?:send|发送|發送|傳送|寄出)(?!\s*(?:feedback|code))/i.test(
    elementOf(local, key, input.args as Args)?.name.trim() ?? "",
  );
}

/** A step that sends nothing, whatever page it lands on and whatever waits there. */
export function sendsNothing(input: BrowserInput) {
  const { target, submit, keys } = input.args as Args;
  if (input.tool === "browser_type") return !submit;
  if (input.tool === "browser_keys")
    // Space presses the button the keys are on. Whether that is one, the page has to tell.
    return !keys?.some((key) => /^(?:enter|return|space|spacebar| )$/i.test(key));
  if (input.tool === "browser_back") return true;
  if (input.tool !== "browser_click" || !target) return false;
  const element = { role: target.role ?? "", name: target.name ?? target.text ?? "" };
  return (
    browserPublishTarget({ action: "click", element, targeted: true, content: true }) === undefined
  );
}

/** A stored order or message can be acted on without the Bot ever filling a field. */
export function outwardControl(local: LocalService, key: string, input: BrowserInput) {
  if (input.tool === "browser_type") return input.args.submit ? "Enter" : undefined;
  if (input.tool === "browser_keys")
    return input.args.keys.some((key) => /^(enter|return|space|delete)$/i.test(key))
      ? input.args.keys.join("+")
      : undefined;
  if (input.tool !== "browser_click") return undefined;
  const element = elementOf(local, key, input.args);
  if (/^(textbox|searchbox|combobox|spinbutton|textarea)$/i.test(element?.role ?? ""))
    return undefined;
  const name = element?.name.trim() ?? "";
  if (!name || !/[\p{L}\p{N}]/u.test(name)) return "?";
  return buttonAction(name) || /^(ok|okay|next|确定|確定|下一步|submit|提交)$/i.test(name)
    ? name
    : undefined;
}

/**
 * The entry a type or upload step adds on `site`, or undefined for other steps. `uploadNames` are
 * the upload's prepared names (a chat attachment goes under the person's own file name).
 */
export function composerEntry(
  local: LocalService,
  key: string,
  input: BrowserInput,
  site: string | undefined,
  uploadNames?: readonly (string | null)[],
): ComposerEntry | undefined {
  if (!site) return undefined;
  const args = input.args as Args;
  if (input.tool === "browser_type") {
    const element = elementOf(local, key, args);
    const label = element?.name ?? "";
    return {
      site,
      field: element ? `${element.role}|${element.name}` : `ref|${args.ref ?? ""}`,
      label,
      text: args.text ?? "",
      ...(accountFieldName(label) ? { account: true as const } : {}),
    };
  }
  if (input.tool === "browser_upload")
    return {
      site,
      field: "upload",
      label: "",
      text: uploadFileNames(args.paths ?? [], uploadNames).join(", "),
      upload: true,
    };
  return undefined;
}

/**
 * Whether this click, type or key step publishes what is waiting on the page's site, and what
 * that is. `pending` replaces the stored entries when a browser script is judged before it runs
 * (the entries its earlier steps will have added).
 */
export function browserPublishFor(
  local: LocalService,
  input: BrowserInput,
  pageUrl: string | undefined,
  key: string,
  pending?: readonly ComposerEntry[],
  others = false,
  ownTask = false,
): BrowserPublish | undefined {
  // A drop can publish pending content. Give it the same scrutiny as a coordinate click.
  if (input.tool === "browser_drag") {
    const { tab, screenshotId, to } = input.args;
    return browserPublishFor(
      local,
      { tool: "browser_click", args: { tab, screenshotId, ...to } },
      pageUrl,
      key,
      pending,
      others,
      ownTask,
    );
  }
  if (!["browser_click", "browser_type", "browser_keys"].includes(input.tool)) return undefined;
  if (input.tool === "browser_type" && !(input.args as Args).submit) return undefined;
  const site = publishSite(pageUrl);
  if (!site) return undefined;
  let entries = (pending ?? local.browserComposer.entries(key)).filter(
    (entry) => entry.site === site && (entry.upload || entry.text.trim()),
  );
  const own = composerEntry(local, key, input, site);
  if (own?.text.trim()) entries = withEntry(entries, own);
  const args = input.args as Args;
  const element = elementOf(local, key, args);
  // A nameless icon may send, or only open a picker. In the person's own task that alone is no
  // reason to ask. In somebody else's it is, but what was let go out with another such icon is not
  // asked about again until it changes.
  const keys = (args.keys ?? []).map((each) => each.toLowerCase());
  const presses = keys.some((each) => /^(?:enter|return|space|spacebar| )$/.test(each));
  // In the person's own task keys go to the button they are on: a nameless one is judged like a
  // click on it, and with no target it may be the Send button beside a message that waits.
  const byKeys = ownTask && !others && input.tool === "browser_keys" && presses;
  if (byKeys && !args.ref && !args.target && !keys.some((each) => /^(?:enter|return)$/.test(each)))
    return entries.some((entry) => composerFieldName(entry.label))
      ? { site, label: "Space", entries }
      : undefined;
  if (
    (input.tool === "browser_click" || (byKeys && element?.role.toLowerCase() === "button")) &&
    !/[\p{L}\p{N}]/u.test(element?.name ?? "")
  ) {
    // The person's own message too, once something other than a search is filled in.
    // A date picker or a list in a form is no message box, whatever was filled in before it.
    const message = entries.some(
      (entry) =>
        !entry.account &&
        !searchFieldName(entry) &&
        (MAIL_OR_CHAT.test(site) || !entry.label.trim() || composerFieldName(entry.label)),
    );
    if (!others && element && !(ownTask && message)) return undefined;
    if (byKeys) return { site, label: "", entries };
    const by = pressedBy(args, element);
    if (others)
      entries = entries.filter((entry) => entry.offered === undefined || entry.offered === by);
  }
  const label = browserPublishTarget({
    action:
      input.tool === "browser_click"
        ? "click"
        : input.tool === "browser_type"
          ? "type_submit"
          : "keys",
    ...(element ? { element } : {}),
    targeted: !!(args.ref || args.target || args.screenshotId),
    ...(args.keys ? { keys: args.keys } : {}),
    // Typing into an account/login box alone is not publish content waiting to go out.
    content:
      entries.some((entry) => !entry.account) ||
      (ownTask && sendsWhatWaits(local, key, input, pageUrl)),
    lastField: entries.filter((entry) => !entry.upload && !entry.account).at(-1)?.label,
  });
  return label === undefined
    ? undefined
    : { site, label, entries, ...(others ? { others: true as const } : {}) };
}

/**
 * The card rows: each field's final text in full (redacted) and the chosen files. The card
 * adds a translation note per language (approval-display).
 */
export function publishFacts(local: LocalService, publish: BrowserPublish): ApprovalFact[] {
  const accounts = publish.entries.filter((entry) => entry.account);
  const content = publish.entries.filter((entry) => !entry.account);
  const accountRows: ApprovalFact[] = accounts.map((entry) => ({
    kind: "read" as const,
    labelKey: "publishAccount" as const,
    value: local.deps.redactor.redact(entry.text).trim().slice(0, 200) || "-",
  }));
  // A field's page name is often only its placeholder ("Write something"), which read on the card
  // as if it were the text going out. It only helps to tell several fields apart.
  const named = content.filter((entry) => !entry.upload).length > 1;
  const contentRows: ApprovalFact[] = content.map((entry) => {
    const text = local.deps.redactor.redact(entry.text).slice(0, 10_000) || "-";
    return entry.upload
      ? { kind: "write" as const, labelKey: "publishFiles" as const, value: text }
      : {
          kind: "write" as const,
          labelKey: "publishText" as const,
          value: named && entry.label ? `${entry.label.slice(0, 80)}\n${text}` : text,
        };
  });
  return [...accountRows, ...contentRows];
}

/** Called once a browser step ran: keeps the composer in step with the page. */
export function recordComposerStep(
  local: LocalService,
  context: ToolRunContext,
  input: BrowserInput,
  site: string | undefined,
  resultText: string,
  tab: string,
  published: BrowserPublish | undefined,
  uploadNames?: readonly (string | null)[],
) {
  const key = composerKey(local, context, tab);
  const composer = local.browserComposer;
  if (input.tool === "browser_snapshot") composer.snapshot(key, resultText);
  else if (
    input.tool === "browser_open" ||
    input.tool === "browser_back" ||
    input.tool === "browser_close"
  )
    composer.clear(key);
  // An unnamed control might only have opened a picker. The next Send still needs the draft.
  else if (published && (published.label || !published.others)) {
    composer.clear(key, published.site);
    composer.clear(composerKey(local, context, ""), published.site);
  } else if (published)
    composer.offered(
      key,
      published.site,
      pressedBy(input.args as Args, elementOf(local, key, input.args as Args)),
    );
  else {
    const entry = composerEntry(local, key, input, site, uploadNames);
    if (entry) composer.add(key, entry);
  }
}
