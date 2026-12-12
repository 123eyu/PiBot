import { accountFieldName, browserPublishTarget } from "@pibot/policy";
import type { ApprovalFact } from "@pibot/protocol-base";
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
}

/** What a publishing step sends, judged before it runs and bound into its approval. */
export interface BrowserPublish {
  site: string;
  /** The publish button or composer field ("" when Pi Bot cannot name it). */
  label: string;
  entries: ComposerEntry[];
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

  element(key: string, ref: string): Element | undefined {
    return this.states.get(key)?.elements.get(ref);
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

/** One composer per Bot browser (a group's browser is its own). */
export function composerKey(local: LocalService, context: ToolRunContext) {
  return `${runPermissionScope(local, context) ?? ""}:${context.botId}`;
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

/** The element a step names, as far as Pi Bot knows it; undefined when it cannot tell. */
function elementOf(local: LocalService, key: string, args: Args): Element | undefined {
  if (args.target)
    return { role: args.target.role ?? "", name: args.target.name ?? args.target.text ?? "" };
  if (args.ref) return local.browserComposer.element(key, args.ref);
  return undefined;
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
  context: ToolRunContext,
  input: BrowserInput,
  pageUrl: string | undefined,
  pending?: readonly ComposerEntry[],
): BrowserPublish | undefined {
  if (!["browser_click", "browser_type", "browser_keys"].includes(input.tool)) return undefined;
  if (input.tool === "browser_type" && !(input.args as Args).submit) return undefined;
  const site = publishSite(pageUrl);
  if (!site) return undefined;
  const key = composerKey(local, context);
  let entries = (pending ?? local.browserComposer.entries(key)).filter(
    (entry) => entry.site === site && (entry.upload || entry.text.trim()),
  );
  const own = composerEntry(local, key, input, site);
  if (own?.text.trim()) entries = withEntry(entries, own);
  const args = input.args as Args;
  const element = elementOf(local, key, args);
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
    content: entries.some((entry) => !entry.account),
    lastField: entries.filter((entry) => !entry.upload && !entry.account).at(-1)?.label,
  });
  return label === undefined ? undefined : { site, label, entries };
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
  published: BrowserPublish | undefined,
  uploadNames?: readonly (string | null)[],
) {
  const key = composerKey(local, context);
  const composer = local.browserComposer;
  if (input.tool === "browser_snapshot") composer.snapshot(key, resultText);
  // A new page load in the same tab discards whatever was typed; a new tab keeps the old one.
  else if (
    (input.tool === "browser_open" && !(input.args as { newTab?: boolean }).newTab) ||
    input.tool === "browser_back"
  )
    composer.clear(key);
  else if (published) composer.clear(key, published.site);
  else {
    const entry = composerEntry(local, key, input, site, uploadNames);
    if (entry) composer.add(key, entry);
  }
}
