// Words of a command as far as their value is known here, to find the folders it would list or
// read. Only for the question about home (core/shown-folders.ts): the verdict on a command keeps
// treating every expansion as unknown.
import type { Node } from "web-tree-sitter";
import { powershellSegments } from "./powershell-segments.ts";

/** `glob`: the shell lists `value`, a folder, to fill in the word. */
export type ShownWord = { value: string; glob: boolean };
/** A name with two values, or one that could not be worked out, is present without a value. */
export type KnownNames = Map<string, string | undefined>;

export function shownWord(text: string, known: KnownNames): ShownWord | undefined {
  let quote = "";
  let value = "";
  let glob = -1;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] ?? "";
    if (char === "'" && quote !== '"') quote = quote ? "" : "'";
    else if (quote === "'") value += char;
    else if (char === '"') quote = quote ? "" : '"';
    else if (char === "`") return undefined;
    else if (char === "\\") value += text[++i] ?? "";
    else if (char === "$") {
      const name = /^\$(?:\{(\w+)\}|(\w+))/.exec(text.slice(i));
      const found = name && known.get(name[1] ?? name[2] ?? "");
      if (!name || found === undefined) return undefined;
      value += found;
      i += name[0].length - 1;
    } else if (char === "~" && i === 0 && /^~(?:\/|$)/.test(text)) {
      const home = known.get("HOME");
      if (home === undefined) return undefined;
      value += home;
    } else {
      if (!quote && glob < 0 && /[*?[{]/.test(char)) glob = value.length;
      value += char;
    }
  }
  if (quote) return undefined;
  // `--include=*.ts` and `{}` are for the program, not names the shell looks up.
  if (glob < 0 || value.startsWith("-") || value === "{}") return { value, glob: false };
  const folder = value.slice(0, glob).replace(/[^/]*$/, "");
  return { value: folder.replace(/(?<=.)\/$/, "") || ".", glob: true };
}

/** Adds the plain assignments and loop variables of a parsed command to `known`. */
export function noteNames(root: Node, known: KnownNames) {
  const assigned = new Set<string>();
  const nodes: Node[] = [root];
  while (nodes.length) {
    const node = nodes.pop() as Node;
    if (node.type === "variable_assignment" || node.type === "for_statement") {
      const loop = node.type === "for_statement";
      const name = node.childForFieldName(loop ? "variable" : "name")?.text;
      const values = loop
        ? node.childrenForFieldName("value").filter((child) => !!child)
        : [node.childForFieldName("value")];
      const words = values.map((child) => (child ? shownWord(child.text, known)?.value : ""));
      // A loop over several places keeps the first one that is known; the rest stay unknown.
      const value = loop ? words.find((word) => word !== undefined) : words[0];
      if (name) {
        known.set(name, assigned.has(name) && known.get(name) !== value ? undefined : value);
        assigned.add(name);
      }
    }
    nodes.push(...node.namedChildren.toReversed());
  }
}

/** Programs whose words name a place without showing what is in it. */
const NAMES_ONLY =
  /^(?:test|\[|stat|realpath|readlink|basename|dirname|mkdir|touch|rmdir|chmod|chown|tr|printf|expr|seq|test-path|resolve-path|split-path|join-path|new-item|ni|md|remove-item|ri|rm|rd|del|erase|write-output|write-host|echo)$/i;
export const namesOnly = (program: string | undefined) => NAMES_ONLY.test(programName(program));
const programName = (program: string | undefined) =>
  (program ?? "").replace(/^.*[\\/]/, "").replace(/\.exe$/i, "");

/** Programs that show the folder they run in when no other place is given. */
const LISTS = /^(?:ls|ll|dir|vdir|eza|exa|lsd|tree|find|fd|fdfind|du|rg|ag|ack|grep|egrep|fgrep)$/;
export function listsHere(program: string | undefined, args: readonly string[]) {
  const name = programName(program);
  return (
    LISTS.test(name) &&
    (!name.endsWith("grep") ||
      args.some((arg) => /^(?:-[a-zA-Z]*[rR]|--(?:dereference-)?recursive$)/.test(arg)))
  );
}
/** They work in a folder above on purpose: `git -C .. status`. Not a look around there. */
const WORKS_IN = /^(?:git|make|gmake|just|npm|npx|pnpm|yarn|bun|cargo|go|docker)$/;
export const worksIn = (program: string | undefined) => WORKS_IN.test(programName(program));

const INTERPRETER = /^(?:python[\d.]*|py|node|nodejs|bun|deno|ruby|perl|php|osascript)$/i;
const LISTING_CALL =
  /(?:listdir|chdir|scandir|walk|readdir(?:Sync)?|opendir(?:Sync)?|glob|globSync|iglob|Dir\.(?:children|entries)|contentsOfDirectory)\s*\(?\s*(?:\w+\s*[=,:]\s*)?$/;
/** `Path("/").iterdir()`: the call that lists comes after the place. */
const LISTED_AFTER = /^\)\s*\.\s*(?:iterdir|r?glob|walk)\b/;
/** `node build.js /`: a lone separator given to a script is a word for it, not the disk. */
export const rootIsText = (program: string | undefined) => INTERPRETER.test(programName(program));
/** Full paths written as text in code on the command line: `python3 -c "os.listdir('/Users/me')"`. */
export function codePaths(program: string | undefined, texts: readonly (string | undefined)[]) {
  if (!INTERPRETER.test(programName(program))) return [];
  return texts.flatMap((text = "") =>
    [...text.matchAll(/(["'`])((?:\/|\.\.?(?=[\\/"'`])|[a-z]:[\\/])[^"'`\n]*)\1/gi)]
      // "/", "/users" and "../x" are mostly plain text or web routes in code (`split("/")`,
      // `app.get("/users")`): a place only where it lists.
      .filter((match) => {
        if (!/^(?:\/+[^/]*\/*$|\.)/.test(match[2] ?? "")) return true;
        const before = text.slice(0, match.index);
        return (
          LISTING_CALL.test(before.replace(/\bPath\s*\(\s*$/, "")) ||
          (/\bPath\s*\(\s*$/.test(before) &&
            LISTED_AFTER.test(text.slice(match.index + match[0].length)))
        );
      })
      .map((match) => (match[2] ?? "").replaceAll("\\\\", "\\")),
  );
}

const WINDOWS_CD = /^(?:cd|chdir|sl|set-location|pushd|push-location)$/i;
const WINDOWS_LISTS = /^(?:get-childitem|gci|ls|dir|tree|tree\.com)$/i;
const WINDOWS_HOME =
  /^~(?=[\\/]|$)|\$home\b|\$\{home\}|\$env:userprofile\b|\$\{env:userprofile\}|%userprofile%/gi;
const WINDOWS_PATH = /^(?:[a-z]:)?[\\/]|^\.\.?(?:[\\/]|$)/i;

/**
 * The same for a PowerShell or cmd line, whose words the analyser does not read: `shown` holds
 * every full path in it and the folders it lists, `startedIn` those it runs something else in.
 */
export function windowsShownPaths(
  command: string,
  known: { home: string; username?: string },
  depth = 0,
): { shown: string[]; startedIn: string[] } {
  const shown: string[] = [];
  const startedIn: string[] = [];
  const { pieces, unclosed, tooLong } = powershellSegments(command);
  if (unclosed || tooLong || depth > 3) return { shown, startedIn };
  const names = new Map<string, string>();
  let directory = "";
  const at = (path: string) =>
    /^(?:[a-z]:)?[\\/]/i.test(path) || !directory ? path : `${directory}\\${path}`;
  const word = (token: string) => {
    let missing = false;
    const raw = /^'[^']*'$/.test(token)
      ? token.slice(1, -1)
      : token
          .replace(/^"([^"]*)"$/, "$1")
          .replace(WINDOWS_HOME, () => known.home)
          .replace(/\$env:username\b|%username%/gi, () => known.username ?? "%username%")
          .replace(/\$(\w+)/g, (_match, name: string) => {
            const value = names.get(name.toLowerCase());
            if (value === undefined) missing = true;
            return value ?? "";
          });
    if (missing || /[$%`(]/.test(raw)) return undefined;
    const path = raw.replace(/^\\\\\?\\(?=[a-z]:)/i, "");
    // `Projects\*.md`: the shell or the program lists the folder.
    return /[*?]/.test(path) ? path.replace(/[*?].*$/, "").replace(/[^\\/]*$/, "") || "." : path;
  };
  for (const piece of pieces) {
    // `(gci C:\Users\me).Name`, `{ gci C:\Users\me }`: the brackets are not part of the words.
    let tokens = piece.tokens
      .map((token) => {
        if (/^["']/.test(token)) return token.replace(/^((["'])[^"']*\2)\).*$/, "$1");
        const open = token.replace(/^[({]+(?=.)/, "");
        const end = open.search(/["']?\)/);
        const inside = open.slice(0, Math.max(end, 0));
        return end >= 0 && !inside.includes("(")
          ? inside + (/["']/.test(open[end] ?? "") ? open[end] : "")
          : open;
      })
      .filter((token) => token !== "" && token !== "{" && token !== "}");
    // `gci (Join-Path $HOME 'x')`: the joined path is the word.
    const join = tokens.findIndex((token) => /^join-path$/i.test(token));
    if (join > 0) {
      const [parent, child] = tokens
        .slice(join + 1)
        .filter((token) => !/^-\w+$/.test(token))
        .map(word);
      tokens = [...tokens.slice(0, join), ...(parent && child ? [`"${parent}\\${child}"`] : [])];
      if (!parent || !child) continue;
    }
    const target = /^\$(\w+)$/.exec(tokens[0] ?? "")?.[1];
    if (target && tokens[1] === "=") {
      const value = tokens.length === 3 ? word(tokens[2] ?? "") : undefined;
      if (value === undefined) names.delete(target.toLowerCase());
      else names.set(target.toLowerCase(), value);
      if (tokens.length === 3) continue;
      tokens = tokens.slice(2);
    }
    // `cmd /c dir C:\Users\me`, `powershell -Command "gci C:\Users\me"`, `iex '…'`.
    const shell = /^(?:(cmd)|(powershell|pwsh)|(iex|invoke-expression))(?:\.exe)?$/i.exec(
      tokens[0] ?? "",
    );
    if (shell) {
      const start = shell[3]
        ? 0
        : tokens.findIndex((token) =>
            shell[1]
              ? /^\/[ck]$/i.test(token)
              : /^-c(?:o(?:m(?:m(?:a(?:nd?)?)?)?)?)?$/i.test(token),
          );
      if (start < 0) continue;
      const rest = tokens.slice(start + 1).join(" ");
      const inner = windowsShownPaths(
        /^(["'])[^"']*\1$/.test(rest) ? rest.slice(1, -1) : rest,
        known,
        depth + 1,
      );
      shown.push(...inner.shown.map(at));
      startedIn.push(...inner.startedIn.map(at));
      continue;
    }
    const [first = "", ...args] = tokens;
    // A switch (`-Recurse`, `/s`) is no path; what follows `-Path` is one of the words anyway.
    const words = args
      .map((arg) => arg.replace(/^-[a-z]+:(?=.)/i, ""))
      .filter((arg) => !/^-/.test(arg) && !/^\/[a-z?]{1,3}(?::|$)/i.test(arg))
      .flatMap((arg) => (/^["']/.test(arg) ? [arg] : arg.split(",")))
      .map(word)
      .filter((value) => value !== undefined && value !== "") as string[];
    if (WINDOWS_CD.test(first)) {
      if (words[0]) directory = at(words[0]);
      continue;
    }
    if (namesOnly(first)) continue;
    // `'C:\Users\me' | gci`: the place comes through the pipe.
    if (/^["']/.test(first) && !args.length) {
      const place = word(first);
      if (place && WINDOWS_PATH.test(place)) shown.push(at(place));
      continue;
    }
    const lists = tokens.some((token) => WINDOWS_LISTS.test(token));
    shown.push(...codePaths(first, args).map(at));
    // A lone separator is text for the program (`-split '/'`), unless this lists something.
    const places = words.filter((value) =>
      WINDOWS_LISTS.test(first)
        ? true
        : WINDOWS_PATH.test(value) && (lists || !/^[\\/]$/.test(value)),
    );
    (worksIn(first) ? startedIn : shown).push(...places.map(at));
    if (lists && !places.length) shown.push(directory || ".");
    if (directory) startedIn.push(directory);
  }
  return { shown, startedIn };
}
