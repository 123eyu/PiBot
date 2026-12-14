import { opendir } from "node:fs/promises";
import { basename, dirname, join, posix, sep } from "node:path";
import { isExcludedPluginEntry } from "@pibot/plugins-contract";
import { skillPackagePathSafe } from "@pibot/plugins-contract/full";
import { rejectSymlink } from "./import-error.ts";

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export function assetPackage(raw: unknown) {
  const pkg = record(raw);
  if (!pkg) return undefined;
  const kind = Object.hasOwn(pkg, "pi") ? "pi" : Object.hasOwn(pkg, "dsh") ? "dsh" : undefined;
  if (!kind) return undefined;
  const manifest = record(pkg[kind]) ?? {};
  return { kind, pkg, manifest };
}

type Selection = { include: string[]; exclude: string[] };

function selection(raw: unknown, fallback: string): Selection {
  const include: string[] = [];
  const exclude: string[] = [];
  for (const value of (Array.isArray(raw) ? raw : [raw ?? fallback]).slice(0, 100)) {
    if (typeof value !== "string") continue;
    const pattern = value
      .replace(/^[!+-]?\.?\//, "")
      .replace(/[\\]/g, "/")
      .replace(/\/$/, "");
    const clean = pattern.replace(/^[!+-]/, "");
    if (
      !clean ||
      clean === "." ||
      clean.length > 512 ||
      /[:\p{Cc}]/u.test(clean) ||
      clean.split("/").some((part) => part === ".." || !part)
    )
      continue;
    (value.startsWith("!") || value.startsWith("-") ? exclude : include).push(clean);
  }
  return { include, exclude };
}

function includes(selection: Selection, path: string) {
  const candidates = [path];
  for (let parent = posix.dirname(path); parent !== "."; parent = posix.dirname(parent))
    candidates.push(parent);
  const matches = (rule: string) =>
    candidates.some((candidate) => posix.matchesGlob(candidate, rule));
  return selection.include.some(matches) && !selection.exclude.some(matches);
}

function couldContain(patterns: readonly string[], path: string) {
  const root = (pattern: string) => pattern.split(/[?*[{]/, 1)[0]?.replace(/\/[^/]*$/, "") ?? "";
  return patterns.some((pattern) => {
    if (!/[?*[{]/.test(pattern))
      return pattern === path || pattern.startsWith(`${path}/`) || path.startsWith(`${pattern}/`);
    const prefix = root(pattern);
    return (
      !prefix || prefix === path || prefix.startsWith(`${path}/`) || path.startsWith(`${prefix}/`)
    );
  });
}

/** Enumerate only Markdown from declared asset roots. A declared script is never a resource. */
export async function packageDocuments(
  root: string,
  asset: NonNullable<ReturnType<typeof assetPackage>>,
  signal: AbortSignal,
  touch: () => void,
) {
  const skill = selection(asset.manifest.skills, "skills");
  const prompt = selection(asset.manifest.prompts, "prompts");
  const patterns = [...skill.include, ...prompt.include];
  const documents: { path: string; kind: "skill" | "flat" | "command" }[] = [];
  let entries = 0;
  async function visit(folder: string, prefix = "") {
    for await (const entry of await opendir(folder)) {
      signal.throwIfAborted();
      touch();
      if (++entries > 50_000) throw new RangeError("asset_package_limit");
      if (isExcludedPluginEntry(entry.name, !prefix)) continue;
      const relative = `${prefix}${entry.name}`;
      if (!skillPackagePathSafe(relative) || !couldContain(patterns, relative)) continue;
      const absolute = join(folder, entry.name);
      if (entry.isSymbolicLink()) {
        if (entry.name === "SKILL.md" || includes(prompt, relative)) rejectSymlink(relative);
        continue;
      }
      if (entry.isDirectory()) await visit(absolute, `${relative}/`);
      else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        if (entry.name === "SKILL.md" && includes(skill, relative))
          documents.push({ path: absolute, kind: "skill" });
        else if (includes(prompt, relative)) documents.push({ path: absolute, kind: "command" });
        else if (asset.kind === "dsh" && includes(skill, relative))
          documents.push({ path: absolute, kind: "flat" });
        if (documents.length > 100) throw new RangeError("asset_package_limit");
      }
    }
  }
  await visit(root);
  const packaged = documents
    .filter(({ kind }) => kind === "skill")
    .map(({ path }) => dirname(path));
  return documents
    .filter(
      ({ kind, path }) =>
        kind !== "flat" || !packaged.some((folder) => path.startsWith(`${folder}${sep}`)),
    )
    .sort((left, right) => left.path.localeCompare(right.path));
}

/** DSH patch paths are data references confined to the selected archive or package. */
export function dshPatchFile(root: string, manifest: Record<string, unknown>) {
  const configured = record(manifest.bundle)?.patch;
  const relative =
    typeof configured === "string" ? configured.replace(/^\.\//, "") : "cordis.patch.yml";
  if (!skillPackagePathSafe(relative) || !/\.ya?ml$/i.test(basename(relative))) return undefined;
  return join(root, ...relative.split("/"));
}
