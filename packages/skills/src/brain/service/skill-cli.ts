import { hasCommandOnPath } from "@pibot/execution";
import type { SkillImportDetails } from "@pibot/skills-contract/full";

const NON_DEPENDENCIES = new Set(
  (
    "alias awk bash cat cd chmod chown clear cmd command cp curl cut date df diff dirname echo " +
    "env false find git grep head kill less ln ls man mkdir more mv node npm npx open paste path " +
    "pip pip3 pipx pnpm powershell pwsh printf pwd python python3 read realpath rm rmdir sed set " +
    "sh sort source sudo tail tar tee test timeout touch tr true type uname uniq unzip uv uvx " +
    "wc wget where which whoami xargs yarn zip zsh export exit function ok true false null " +
    "if else then fi for while done return const let var import select print input run usage " +
    "error success name description title example setup status version help " +
    // Output, prose and placeholders that show up in examples, never a program to install.
    "not no yes missing invalid permission denied rate from await async my the and or to of " +
    "in on at by with is are be this that it check warning note see use origin upstream"
  ).split(" "),
);
const SHELL = /^(?:sh|shell|bash|zsh|fish|console|terminal|powershell|pwsh|cmd|bat|dos)$/i;
const MAX_PROGRAMS = 20;

/**
 * An installer's unrendered copy uses constant-style placeholders in the prose or front matter
 * (`{{VERSION}}`, `{{CHANNEL_TABLE}}`). Skills about Jinja, Vue or Handlebars show `{{ name }}` in
 * their examples, so code blocks, inline code and lowercase expressions never count.
 */
export function isInstallationTemplate(text: string): boolean {
  let fence: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence) continue;
    if (/\{\{\s*[A-Z][A-Z0-9_]{1,63}\s*\}\}/.test(line.replace(/`[^`]*`/g, ""))) return true;
  }
  return false;
}

/** Only code spans and lines in shell-like fenced blocks; ordinary prose/data is not a command. */
function* commandLines(text: string): Generator<{ text: string; inline: boolean }> {
  let fence: { marker: string; shell: boolean; plain: boolean } | undefined;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})([^\s`~]*)\s*$/.exec(line);
    if (marker) {
      if (fence && marker[1]?.startsWith(fence.marker)) fence = undefined;
      else if (!fence && marker[1])
        fence = {
          marker: marker[1],
          shell: SHELL.test(marker[2] ?? ""),
          plain: !marker[2],
        };
      continue;
    }
    if (fence) {
      // An unlabelled block is as often output, code or a file tree as a command; only a `$ `
      // prompt marks a command there.
      if (fence.shell || (fence.plain && /^\s*\$[ \t]/.test(line)))
        yield { text: line, inline: false };
    } else {
      for (const span of line.matchAll(/(?<!`)`([^`]+)`(?!`)/g))
        if (span[1]) yield { text: span[1], inline: true };
    }
  }
}

function commandText(line: string) {
  return line.trim().replace(/^\$[ \t]+/, "");
}

/** A bare hyphenated executable or a command with arguments is stronger evidence than an English
 * word in backticks. All results are advisory and never used as an execution plan. */
export function skillProgramNames(body: string): string[] {
  const found: string[] = [];
  const subcommands = new Set<string>();
  for (const line of commandLines(body)) {
    // Inline prose such as `page job → composition move` describes steps; it is not a command.
    if (line.inline && /[^\x20-\x7e]/.test(line.text)) continue;
    const command = commandText(line.text);
    // Programs are lowercase; `Save as PDF`, `Use …` or `Invalid value` are prose and output.
    const match = /^([a-z][A-Za-z0-9_-]{0,63})(?:[ \t]+(\S.*))?$/.exec(command);
    if (!match?.[1] || NON_DEPENDENCIES.has(match[1].toLowerCase())) continue;
    // A bare word in backticks (`lark-shared`, `cn-hangzhou`, `box-shadow`) is a skill, value or
    // field name far more often than a program; a program is shown being run.
    if (!match[2] && line.inline) continue;
    // Bare identifiers like `items`, `author` or `raw` are usually data fields.
    if (!match[2] && !match[1].includes("-")) continue;
    // Region names and resource ids (`us-east-1`, `i-0132ffcc…`) have a part starting with a digit.
    if (!match[2] && match[1].split("-").some((part) => /^\d/.test(part))) continue;
    if (match[2] && !/^(?:--?[A-Za-z0-9]|[a-z0-9_][\w-]*(?:[ \t]|$)|<[^>]+>)/.test(match[2]))
      continue;
    const args = (match[2] ?? "").split(/[ \t]+/).filter(Boolean);
    // Inline `customer value pilot` is prose; an inline command shows a flag, a placeholder or a
    // path-like argument (`jq .name`, `gh pr view <number>`).
    if (line.inline && !args.some((arg) => /^-|^<|[./=:@~]/.test(arg))) continue;
    // Words a program takes are its subcommands, except the package a manager installs.
    if (!/^(?:install|add|i)$/.test(args[0] ?? ""))
      for (const arg of args) if (/^[a-z][\w-]*$/.test(arg)) subcommands.add(arg);
    found.push(match[1]);
  }
  // `lark-cli auth status` quoted elsewhere as `auth login` is a subcommand, not a program.
  const names = new Set<string>();
  for (const name of found) {
    if (names.size >= MAX_PROGRAMS) break;
    if (!subcommands.has(name)) names.add(name);
  }
  return [...names];
}

const BIN = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const MAX_DECLARED = 10;

/**
 * Programs a SKILL.md declares in the common front-matter form `metadata: requires: bins: [...]`
 * (inline or `- item` list), or the JSON-valued `metadata: {"<tool>": {"requires": {"bins": [...]}}}`
 * some tools write. Only that one list is read; the shared front-matter parser ignores lists on
 * purpose, and a declared name is still only an advisory check, never permission.
 */
export function declaredSkillBins(skillText: string): string[] {
  const normalized = skillText.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) return [];
  const end = normalized.indexOf("\n---", 3);
  if (end < 0) return [];
  const lines = normalized.slice(4, end).split("\n");
  const found = new Set<string>();
  const add = (values: unknown) => {
    if (!Array.isArray(values)) return;
    for (const value of values)
      if (typeof value === "string" && BIN.test(value.trim()) && found.size < MAX_DECLARED)
        found.add(value.trim());
  };
  const unquote = (value: string) => value.trim().replace(/^["']|["']$/g, "");
  const indent = (line: string) => line.length - line.trimStart().length;
  for (let i = 0; i < lines.length; i++) {
    const top = /^metadata:\s*(.*)$/.exec(lines[i] as string);
    if (!top) continue;
    const value = (top[1] ?? "").trim();
    if (value.startsWith("{")) {
      add(jsonBins(value));
      continue;
    }
    let requiresIndent: number | undefined;
    for (let j = i + 1; j < lines.length; j++) {
      const child = lines[j] as string;
      if (!child.trim() || child.trimStart().startsWith("#")) continue;
      if (indent(child) === 0) break;
      const key = /^\s*([A-Za-z0-9_.-]+):\s*(.*)$/.exec(child);
      if (requiresIndent !== undefined && indent(child) <= requiresIndent)
        requiresIndent = undefined;
      if (key?.[1] === "requires") {
        requiresIndent = indent(child);
        continue;
      }
      if (requiresIndent === undefined || key?.[1] !== "bins") continue;
      const raw = (key[2] ?? "").trim();
      if (raw.startsWith("[") && raw.endsWith("]")) add(raw.slice(1, -1).split(",").map(unquote));
      else if (!raw) {
        const items: string[] = [];
        while (j + 1 < lines.length && /^\s*-\s+/.test(lines[j + 1] as string))
          items.push(unquote((lines[++j] as string).replace(/^\s*-\s+/, "")));
        add(items);
      }
    }
  }
  return [...found];
}

function jsonBins(text: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON: an ordinary scalar metadata value carries no program list.
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const bins: unknown[] = [];
  for (const item of [parsed, ...Object.values(parsed)]) {
    const requires =
      item && typeof item === "object" ? (item as { requires?: unknown }).requires : undefined;
    const list =
      requires && typeof requires === "object" ? (requires as { bins?: unknown }).bins : undefined;
    if (Array.isArray(list)) bins.push(...list);
  }
  return bins;
}

function packageIdentity(value: string) {
  return value.toLowerCase().replace(/_/g, "-");
}

function targetMatches(target: string, program: string): boolean {
  const identity = packageIdentity(program);
  if (target.startsWith("https://")) {
    // No credentials, query, fragment, shell metacharacters or arbitrary installer options.
    if (!/^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9_./~-]+$/.test(target)) return false;
    try {
      const url = new URL(target);
      return url.pathname
        .split("/")
        .some((part) => packageIdentity(part.replace(/\.zip$/, "")) === identity);
    } catch {
      return false;
    }
  }
  if (
    !/^(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9][A-Za-z0-9._-]*(?:(?:==|@)[A-Za-z0-9._-]+)?$/.test(target)
  )
    return false;
  return packageIdentity(target.replace(/^@[^/]+\//, "").split(/==|@/)[0] ?? "") === identity;
}

/** Display only a simple package-manager command from the source; no chaining, flags, expansion,
 * local paths or opaque scripts. A person must assess the source before installing anything. */
export function installationCommands(texts: readonly string[], programs: readonly string[]) {
  const result: Record<string, string> = {};
  for (const text of texts) {
    for (const line of commandLines(text)) {
      const match =
        /^(uv\s+tool\s+install|pipx\s+install|pip\s+install|npm\s+(?:i|install)\s+-g)\s+(\S+)(?:\s+#.*)?$/.exec(
          commandText(line.text),
        );
      if (!match?.[1] || !match[2] || match[2].length > 400) continue;
      for (const program of programs)
        if (!Object.hasOwn(result, program) && targetMatches(match[2], program))
          result[program] = `${match[1].replace(/\s+/g, " ")} ${match[2]}`;
    }
  }
  return result;
}

/** A path is only reported when the skill names its own dot-folder explicitly. No path is granted
 * and conventional data folders are not guessed. */
function configFolder(text: string, program: string): string | undefined {
  const expected = `~/.${program}`;
  for (const match of text.matchAll(/~\/\.[A-Za-z0-9_-]+(?=[/\s`'".,;:)\]]|$)/g))
    if (match[0] === expected) return expected;
}

async function programStatus(
  program: string,
  environment: Partial<Parameters<typeof hasCommandOnPath>[1]> | undefined,
  signal: AbortSignal,
): Promise<"found" | "missing" | "unknown"> {
  if (!environment?.platform || !environment.env || !environment.userHome || !environment.tempDir)
    return "unknown";
  try {
    return (await hasCommandOnPath(
      program,
      {
        platform: environment.platform,
        env: environment.env,
        userHome: environment.userHome,
        tempDir: environment.tempDir,
        resourcesDir: environment.resourcesDir,
      },
      signal,
    ))
      ? "found"
      : "missing";
  } catch {
    // An incomplete host command environment must not block an otherwise valid skill preview.
    signal.throwIfAborted();
    return "unknown";
  }
}

export async function previewCliPrograms(
  body: string,
  documents: readonly string[],
  extraCommands: Readonly<Record<string, string>> | undefined,
  environment: Partial<Parameters<typeof hasCommandOnPath>[1]> | undefined,
  signal: AbortSignal,
  /** Programs the front matter declares (`declaredSkillBins`); when present they are the list. */
  declared: readonly string[] = [],
): Promise<SkillImportDetails["cliPrograms"]> {
  // A skill that declares its programs knows them better than a guess from its examples, which
  // also quote subcommands on their own (`auth status --verify`).
  const names = (declared.length ? [...new Set(declared)] : skillProgramNames(body)).slice(
    0,
    MAX_PROGRAMS,
  );
  const text = [body, ...documents];
  const commands = installationCommands(text, names);
  return Promise.all(
    names.map(async (name) => {
      const install = Object.hasOwn(commands, name)
        ? commands[name]
        : extraCommands && Object.hasOwn(extraCommands, name)
          ? extraCommands[name]
          : undefined;
      const folder = text.map((source) => configFolder(source, name)).find(Boolean);
      return {
        name,
        status: await programStatus(name, environment, signal),
        ...(install ? { install } : {}),
        ...(folder ? { configFolder: folder } : {}),
      };
    }),
  );
}
