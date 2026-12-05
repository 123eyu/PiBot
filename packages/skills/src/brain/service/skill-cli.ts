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
    "error success name description title example setup status version help"
  ).split(" "),
);
const SHELL = /^(?:|sh|shell|bash|zsh|fish|console|terminal|powershell|pwsh|cmd|bat|dos)$/i;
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
function* commandLines(text: string): Generator<string> {
  let fence: { marker: string; shell: boolean } | undefined;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})([^\s`~]*)\s*$/.exec(line);
    if (marker) {
      if (fence && marker[1]?.startsWith(fence.marker)) fence = undefined;
      else if (!fence && marker[1])
        fence = { marker: marker[1], shell: SHELL.test(marker[2] ?? "") };
      continue;
    }
    if (fence) {
      if (fence.shell) yield line;
    } else {
      for (const span of line.matchAll(/(?<!`)`([^`]+)`(?!`)/g)) if (span[1]) yield span[1];
    }
  }
}

function commandText(line: string) {
  return line.trim().replace(/^\$[ \t]+/, "");
}

/** A bare hyphenated executable or a command with arguments is stronger evidence than an English
 * word in backticks. All results are advisory and never used as an execution plan. */
export function skillProgramNames(body: string): string[] {
  const names = new Set<string>();
  for (const line of commandLines(body)) {
    const command = commandText(line);
    const match = /^([A-Za-z][A-Za-z0-9_-]{0,63})(?:[ \t]+(\S.*))?$/.exec(command);
    if (!match?.[1] || NON_DEPENDENCIES.has(match[1].toLowerCase())) continue;
    // Bare identifiers like `items`, `author` or `raw` are usually data fields.
    if (!match[2] && !match[1].includes("-")) continue;
    if (match[2] && !/^(?:--?[A-Za-z0-9]|[A-Za-z0-9_][\w-]*(?:[ \t]|$)|<[^>]+>)/.test(match[2]))
      continue;
    names.add(match[1]);
    if (names.size >= MAX_PROGRAMS) break;
  }
  return [...names];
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
          commandText(line),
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
): Promise<SkillImportDetails["cliPrograms"]> {
  const names = skillProgramNames(body);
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
