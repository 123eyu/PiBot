// Copy-quality lint: checks English i18n pluralization across desktop, capability contracts, and
// mobile, and enforces the 300-character and schema/parity contract on desktop release notes.
//
// Usage:
//   node tools/dev/check-copy-quality.ts [--strict] [--update-baseline] [--only plurals|release-notes]
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { en as mobileEn, zh as mobileZh } from "../../apps/mobile/src/i18n/messages.ts";
import { androidEn, androidZh } from "../../apps/mobile/src/i18n/sections/android.ts";
import { en as desktopEn } from "../../packages/i18n/src/en.ts";
import { zh as desktopZh } from "../../packages/i18n/src/zh.ts";
import { projectRoot } from "./process.ts";

const RELEASE_NOTES_DIR = join(projectRoot, "apps/desktop/release-notes");
const BASELINE_PATH = join(projectRoot, "tools/dev/copy-quality-baseline.json");
const MAX_RELEASE_NOTE_CHARS = 300;
const MAX_RELEASE_NOTE_LINES = 20;

const COUNT_PLACEHOLDERS = new Set([
  "count",
  "n",
  "num",
  "number",
  "days",
  "hours",
  "minutes",
  "seconds",
  "weeks",
  "months",
  "years",
  "files",
  "items",
  "steps",
  "bots",
  "runs",
  "events",
  "executions",
  "tasks",
  "messages",
  "models",
  "lines",
  "skills",
  "plugins",
  "folders",
  "notes",
  "groups",
  "memories",
  "requests",
  "calls",
  "errors",
  "warnings",
  "results",
  "entries",
  "changes",
  "topics",
  "threads",
  "records",
  "attempts",
  "rounds",
  "images",
  "videos",
  "photos",
]);

// Singular countable nouns that should never appear bare after a numeric count without a plural
// form (e.g., "{count} image" -> "2 image"). Checked only when followed by end-of-phrase punctuation
// so compound nouns like "{count} tool steps" or "{count} message attachments" are not flagged.
const BARE_SINGULAR_NOUNS = new Set([
  "image",
  "video",
  "file",
  "item",
  "step",
  "bot",
  "day",
  "hour",
  "minute",
  "second",
  "week",
  "month",
  "year",
  "time",
  "line",
  "message",
  "model",
  "run",
  "event",
  "record",
  "tool",
  "task",
  "skill",
  "plugin",
  "folder",
  "note",
  "page",
  "tab",
  "error",
  "warning",
  "round",
  "attempt",
  "member",
  "agent",
  "provider",
  "proposal",
  "change",
  "entry",
  "memory",
  "topic",
  "thread",
  "request",
  "result",
  "option",
  "photo",
  "notification",
  "to-do",
  "todo",
  "domain",
  "calendar",
  "routine",
  "operation",
  "approval",
  "command",
]);

// Adjectives / qualifiers that commonly sit between `{count}` and a plural noun.
const MODIFIERS = new Set([
  "more",
  "new",
  "other",
  "old",
  "recent",
  "active",
  "pending",
  "failed",
  "completed",
  "unread",
  "unchanged",
  "temporary",
  "built-in",
  "open",
  "extra",
  "additional",
  "remaining",
  "matching",
  "offline",
  "identical",
  "local",
  "external",
  "connected",
  "running",
  "waiting",
  "skipped",
  "eligible",
  "duplicate",
  "merged",
  "saved",
  "imported",
  "exported",
  "installed",
  "enabled",
  "disabled",
  "available",
  "selected",
  "unfinished",
  "expired",
  "scattered",
  "reference",
  "non-rememberable",
  "oversized",
  "unreadable",
  "image-only",
  "authorized",
  "authorised",
  "paired",
  "scheduled",
  "missed",
  "blocked",
  "queued",
  "paused",
  "stored",
  "cached",
  "archived",
  "deleted",
  "removed",
  "added",
  "updated",
  "created",
  "changed",
  "modified",
  "earlier",
  "later",
  "previous",
  "next",
  "last",
  "past",
  "first",
  "similar",
  "related",
  "separate",
  "different",
  "specific",
  "custom",
  "default",
  "manual",
  "automatic",
  "optional",
  "required",
  "main",
  "primary",
  "secondary",
  "raw",
  "plain",
  "rich",
  "full",
  "partial",
  "empty",
  "large",
  "small",
  "long",
  "short",
  "high",
  "low",
  "total",
  "unknown",
  "unverified",
  "unresolved",
  "unanswered",
  "unsupported",
  "invalid",
  "missing",
  "hidden",
  "visible",
  "public",
  "private",
  "personal",
  "shared",
  "group",
  "team",
  "project",
  "topic",
  "bot",
  "user",
  "system",
  "host",
  "device",
  "phone",
  "computer",
  "desktop",
  "mobile",
  "browser",
  "web",
  "page",
  "tab",
  "file",
  "folder",
  "path",
  "command",
  "tool",
  "skill",
  "plugin",
  "connector",
  "provider",
  "model",
  "memory",
  "routine",
  "task",
  "plan",
  "step",
  "run",
  "event",
  "message",
  "chat",
  "thread",
  "conversation",
  "calendar",
  "github",
  "email",
  "sms",
  "call",
  "photo",
  "video",
  "image",
  "document",
  "note",
  "record",
  "entry",
  "item",
  "line",
  "usage",
  "move",
  "test",
  "magpie",
  "openrouter",
]);

const NON_PLURAL_WORDS = new Set([
  "s",
  "ms",
  "min",
  "mins",
  "hr",
  "hrs",
  "h",
  "d",
  "sec",
  "secs",
  "px",
  "kb",
  "mb",
  "gb",
  "tb",
  "is",
  "was",
  "has",
  "does",
  "goes",
  "as",
  "us",
  "this",
  "less",
  "plus",
  "minus",
  "vs",
  "yes",
  "its",
  "his",
  "hers",
  "ours",
  "theirs",
  "yours",
  "always",
  "perhaps",
  "sometimes",
  "towards",
  "besides",
  "across",
  "status",
  "focus",
  "access",
  "address",
  "process",
  "progress",
  "success",
  "class",
  "pass",
  "bus",
  "alias",
  "basis",
  "analysis",
  "series",
  "species",
  "news",
  "means",
  "needs",
  "keeps",
  "stays",
  "starts",
  "stops",
  "runs",
  "shows",
  "takes",
  "makes",
  "gives",
  "uses",
  "gets",
  "sets",
  "waits",
  "works",
  "counts",
  "holds",
  "looks",
  "seems",
  "feels",
  "comes",
  "remains",
]);

// Irregular English plurals that don't end in "s".
const IRREGULAR_PLURALS = new Set(["people", "children", "entries", "memories", "queries"]);

const PAREN_PLURAL = /\b([A-Za-z][A-Za-z-]*)\((?:e?s|ies)\)/g;
const PAREN_ACRONYM_ALLOW = new Set(["HTTP"]);

interface Issue {
  readonly scope: string;
  readonly key: string;
  readonly kind: string;
  readonly detail: string;
}

interface BaselineFile {
  readonly description: string;
  readonly countPluralKeys: string[];
}

function isPluralNoun(word: string): boolean {
  const lower = word.toLowerCase();
  if (IRREGULAR_PLURALS.has(lower)) return true;
  if (!lower.endsWith("s") || lower.length < 3) return false;
  if (NON_PLURAL_WORDS.has(lower)) return false;
  if (/(?:ss|us|is|as|ous|ics)$/.test(lower)) {
    return /^(?:processes|addresses|passes|classes|buses|statuses|aliases|analyses|bases|gases)$/.test(
      lower,
    );
  }
  return true;
}

function findCountFollowedPlural(text: string): { placeholder: string; noun: string } | undefined {
  const tokenPattern = /\{(\w+)\}\s+([A-Za-z][A-Za-z-]*(?:\s+[A-Za-z][A-Za-z-]*){0,3})/g;
  for (const match of text.matchAll(tokenPattern)) {
    const placeholder = match[1] ?? "";
    if (!COUNT_PLACEHOLDERS.has(placeholder.toLowerCase())) continue;
    const words = (match[2] ?? "").split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      const word = words[i] ?? "";
      if (isPluralNoun(word)) return { placeholder, noun: word };
      if (!MODIFIERS.has(word.toLowerCase())) break;
    }
  }
  return undefined;
}

function findBareSingularAfterCount(
  text: string,
): { placeholder: string; noun: string } | undefined {
  const pattern = /\{(\w+)\}\s+([A-Za-z][A-Za-z-]*)(?=$|[\s.,;:!?()[\]·/—–-])/g;
  for (const match of text.matchAll(pattern)) {
    const placeholder = match[1] ?? "";
    if (!COUNT_PLACEHOLDERS.has(placeholder.toLowerCase())) continue;
    const noun = (match[2] ?? "").toLowerCase();
    if (!BARE_SINGULAR_NOUNS.has(noun)) continue;
    // Skip compound noun phrases where the singular word modifies a following plural head noun
    // (e.g. "{count} tool steps", "{count} message attachment references").
    const rest = text.slice((match.index ?? 0) + match[0].length);
    const trailing = [...rest.matchAll(/^\s+([A-Za-z][A-Za-z-]*)(?:\s+([A-Za-z][A-Za-z-]*))?/g)][0];
    const next1 = trailing?.[1]?.toLowerCase();
    const next2 = trailing?.[2]?.toLowerCase();
    if (
      (next1 && (isPluralNoun(next1) || MODIFIERS.has(next1))) ||
      (next2 && isPluralNoun(next2))
    ) {
      continue;
    }
    return { placeholder, noun };
  }
  return undefined;
}

function hasSingularOrPluralSibling(table: Record<string, string>, key: string): boolean {
  if (
    Object.hasOwn(table, `${key}.one`) ||
    Object.hasOwn(table, `${key}One`) ||
    Object.hasOwn(table, `${key}Single`) ||
    Object.hasOwn(table, `${key}Singular`)
  ) {
    return true;
  }
  // Paired keys like `receipt.chip.memory` / `receipt.chip.memories`.
  if (key.endsWith("y") && Object.hasOwn(table, `${key.slice(0, -1)}ies`)) return true;
  if (Object.hasOwn(table, `${key}s`) || Object.hasOwn(table, `${key}es`)) return true;
  if (key.endsWith("ies") && Object.hasOwn(table, `${key.slice(0, -3)}y`)) return true;
  if (key.endsWith("s") && Object.hasOwn(table, key.slice(0, -1))) return true;
  return false;
}

function checkPluralTable(
  scope: string,
  enTable: Record<string, string>,
  zhTable: Record<string, string>,
  baselineKeys: ReadonlySet<string>,
  strict: boolean,
  updatingBaseline: boolean,
): { hardIssues: Issue[]; baselineHits: string[] } {
  const hardIssues: Issue[] = [];
  const baselineHits: string[] = [];

  for (const [key, value] of Object.entries(enTable)) {
    // 1. Disallow parenthetical "(s)" / "(es)" / "(ies)" plural hacks (except acronyms like HTTP(S)).
    for (const match of value.matchAll(PAREN_PLURAL)) {
      const stem = match[1] ?? "";
      if (PAREN_ACRONYM_ALLOW.has(stem)) continue;
      hardIssues.push({
        scope,
        key,
        kind: "parenthetical-plural",
        detail: `avoid "${match[0]}" in ${JSON.stringify(value)}; add a "${key}.one" singular entry instead`,
      });
    }

    // 2. Validate existing `.one` plural pairs.
    if (key.endsWith(".one")) {
      const base = key.slice(0, -4);
      if (!Object.hasOwn(enTable, base)) {
        hardIssues.push({
          scope,
          key,
          kind: "orphan-one",
          detail: `".one" key has no base key "${base}"`,
        });
        continue;
      }
      if (!Object.hasOwn(zhTable, key)) {
        hardIssues.push({
          scope,
          key,
          kind: "missing-zh-one",
          detail: `".one" key is missing from Chinese translation table`,
        });
      }
      if (enTable[base] === value) {
        hardIssues.push({
          scope,
          key,
          kind: "identical-one",
          detail: `".one" value is identical to "${base}" (${JSON.stringify(value)})`,
        });
      }
      const pluralInOne = findCountFollowedPlural(value);
      if (pluralInOne) {
        hardIssues.push({
          scope,
          key,
          kind: "plural-inside-one",
          detail: `".one" string contains plural "${pluralInOne.noun}" after {${pluralInOne.placeholder}} in ${JSON.stringify(value)}`,
        });
      }
      continue;
    }

    // Skip explicit singular helper keys such as `tool.fold.summaryOne`.
    if (/(?:One|Single|Singular)$/.test(key)) continue;

    // 3. Flag singular-only count strings like "{count} image" with no plural form.
    if (!hasSingularOrPluralSibling(enTable, key)) {
      const singular = findBareSingularAfterCount(value);
      if (singular) {
        hardIssues.push({
          scope,
          key,
          kind: "singular-only-count",
          detail: `uses singular "${singular.noun}" after {${singular.placeholder}} with no plural form: ${JSON.stringify(value)}`,
        });
        continue;
      }
    }

    // 4. Flag `{count} <plural noun>` (and other numeric placeholders) without a `.one` sibling.
    if (hasSingularOrPluralSibling(enTable, key)) continue;
    const pluralHit = findCountFollowedPlural(value);
    if (!pluralHit) continue;
    const scopedKey = `${scope}:${key}`;
    baselineHits.push(scopedKey);
    if (!updatingBaseline && (strict || !baselineKeys.has(scopedKey))) {
      hardIssues.push({
        scope,
        key,
        kind: "missing-singular",
        detail: `"{${pluralHit.placeholder}} ... ${pluralHit.noun}" has no "${key}.one" singular pair (${JSON.stringify(value)})`,
      });
    }
  }

  return { hardIssues, baselineHits };
}

function checkReleaseNotes(): Issue[] {
  const issues: Issue[] = [];
  if (!existsSync(RELEASE_NOTES_DIR)) {
    issues.push({
      scope: "release-notes",
      key: RELEASE_NOTES_DIR,
      kind: "missing-dir",
      detail: "apps/desktop/release-notes directory does not exist",
    });
    return issues;
  }

  const files = readdirSync(RELEASE_NOTES_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();
  if (!files.length) {
    issues.push({
      scope: "release-notes",
      key: RELEASE_NOTES_DIR,
      kind: "empty-dir",
      detail: "no release-notes JSON files found",
    });
    return issues;
  }

  for (const file of files) {
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.json$/.test(file)) {
      issues.push({
        scope: "release-notes",
        key: file,
        kind: "filename",
        detail: "filename must be <semver>.json",
      });
    }
    const fullPath = join(RELEASE_NOTES_DIR, file);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(fullPath, "utf8"));
    } catch (error) {
      issues.push({
        scope: "release-notes",
        key: file,
        kind: "invalid-json",
        detail: `failed to parse JSON: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      issues.push({
        scope: "release-notes",
        key: file,
        kind: "schema",
        detail: "root value must be a JSON object with zh and en arrays",
      });
      continue;
    }

    const record = parsed as Record<string, unknown>;
    const extraKeys = Object.keys(record).filter((k) => k !== "zh" && k !== "en");
    if (extraKeys.length) {
      issues.push({
        scope: "release-notes",
        key: file,
        kind: "extra-keys",
        detail: `unexpected keys: ${extraKeys.join(", ")} (only zh and en are allowed)`,
      });
    }

    const lengths: Partial<Record<"zh" | "en", number>> = {};
    for (const lang of ["zh", "en"] as const) {
      const entries = record[lang];
      if (!Array.isArray(entries)) {
        issues.push({
          scope: "release-notes",
          key: `${file}:${lang}`,
          kind: "schema",
          detail: `"${lang}" must be an array of strings`,
        });
        continue;
      }
      lengths[lang] = entries.length;
      if (entries.length < 1 || entries.length > MAX_RELEASE_NOTE_LINES) {
        issues.push({
          scope: "release-notes",
          key: `${file}:${lang}`,
          kind: "line-count",
          detail: `expected 1–${MAX_RELEASE_NOTE_LINES} entries, got ${entries.length}`,
        });
      }
      for (let i = 0; i < entries.length; i++) {
        const line = entries[i];
        if (typeof line !== "string") {
          issues.push({
            scope: "release-notes",
            key: `${file}:${lang}[${i}]`,
            kind: "type",
            detail: "entry must be a string",
          });
          continue;
        }
        if (!line.trim()) {
          issues.push({
            scope: "release-notes",
            key: `${file}:${lang}[${i}]`,
            kind: "empty-line",
            detail: "entry must not be empty",
          });
        }
        if (line !== line.trim()) {
          issues.push({
            scope: "release-notes",
            key: `${file}:${lang}[${i}]`,
            kind: "whitespace",
            detail: "entry has leading or trailing whitespace",
          });
        }
        if (line.length > MAX_RELEASE_NOTE_CHARS) {
          issues.push({
            scope: "release-notes",
            key: `${file}:${lang}[${i}]`,
            kind: "max-length",
            detail: `length ${line.length} exceeds ${MAX_RELEASE_NOTE_CHARS}-character limit`,
          });
        }
      }
    }

    if (lengths.zh !== undefined && lengths.en !== undefined && lengths.zh !== lengths.en) {
      issues.push({
        scope: "release-notes",
        key: file,
        kind: "parity",
        detail: `zh has ${lengths.zh} entries while en has ${lengths.en}`,
      });
    }
  }

  return issues;
}

function loadBaseline(): Set<string> {
  if (!existsSync(BASELINE_PATH)) return new Set();
  const raw = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as BaselineFile;
  return new Set(raw.countPluralKeys ?? []);
}

function printHelp() {
  console.log(
    [
      "Usage: node tools/dev/check-copy-quality.ts [options]",
      "",
      "Options:",
      "  --only <plurals|release-notes>  Run only one check",
      "  --strict                        Fail on all count-plural keys (ignore legacy baseline)",
      "  --update-baseline               Rewrite tools/dev/copy-quality-baseline.json",
      "  -h, --help                      Show this help",
    ].join("\n"),
  );
}

const { values } = parseArgs({
  options: {
    help: { type: "boolean", short: "h", default: false },
    strict: { type: "boolean", default: false },
    "update-baseline": { type: "boolean", default: false },
    only: { type: "string" },
  },
});

if (values.help) {
  printHelp();
  process.exit(0);
}

const only = values.only;
if (only && only !== "plurals" && only !== "release-notes") {
  console.error(`Unknown --only value "${only}" (expected "plurals" or "release-notes").`);
  process.exit(2);
}

const issues: Issue[] = [];
let checkedPlurals = 0;
let legacyBaselineCount = 0;

if (!only || only === "plurals") {
  const baseline = loadBaseline();
  const tables: { scope: string; en: Record<string, string>; zh: Record<string, string> }[] = [
    { scope: "desktop", en: desktopEn, zh: desktopZh },
    { scope: "mobile", en: mobileEn, zh: mobileZh },
    {
      scope: "mobile-android",
      en: androidEn as Record<string, string>,
      zh: androidZh as Record<string, string>,
    },
  ];
  const currentHits: string[] = [];
  for (const table of tables) {
    checkedPlurals += Object.keys(table.en).length;
    const result = checkPluralTable(
      table.scope,
      table.en,
      table.zh,
      baseline,
      values.strict,
      values["update-baseline"],
    );
    issues.push(...result.hardIssues);
    currentHits.push(...result.baselineHits);
  }
  const sortedHits = [...new Set(currentHits)].sort();
  legacyBaselineCount = sortedHits.length;

  if (values["update-baseline"]) {
    const payload: BaselineFile = {
      description:
        "Legacy English count-plural i18n keys lacking a `.one` singular pair. New keys must add `.one` instead of growing this list; remove entries as legacy keys are migrated.",
      countPluralKeys: sortedHits,
    };
    writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`);
    console.log(
      `Updated ${BASELINE_PATH} with ${sortedHits.length} legacy count-plural baseline entries.`,
    );
  } else if (!values.strict) {
    const currentSet = new Set(sortedHits);
    for (const entry of baseline) {
      if (!currentSet.has(entry)) {
        issues.push({
          scope: "baseline",
          key: entry,
          kind: "stale-baseline",
          detail:
            "entry no longer needs a baseline exemption; run `node tools/dev/check-copy-quality.ts --update-baseline`",
        });
      }
    }
  }
}

let releaseNotesCount = 0;
if (!only || only === "release-notes") {
  if (existsSync(RELEASE_NOTES_DIR)) {
    releaseNotesCount = readdirSync(RELEASE_NOTES_DIR).filter((name) =>
      name.endsWith(".json"),
    ).length;
  }
  issues.push(...checkReleaseNotes());
}

if (issues.length > 0) {
  for (const issue of issues) {
    console.error(`[copy-quality/${issue.scope}] ${issue.key} (${issue.kind}): ${issue.detail}`);
  }
  console.error(`copy-quality: ${issues.length} issue(s) found.`);
  process.exit(1);
}

console.log(
  `copy-quality: ok (${checkedPlurals} English keys scanned, ${legacyBaselineCount} legacy plural baseline, ${releaseNotesCount} release-notes files <= ${MAX_RELEASE_NOTE_CHARS} chars)`,
);
