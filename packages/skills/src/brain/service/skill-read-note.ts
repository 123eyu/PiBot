import type { SkillCatalogRepo } from "../../store/index.ts";
import { declaredSkillBins, previewCliPrograms } from "./skill-cli.ts";
import type { SkillService } from "./skill-service.ts";

const MAX_SIBLINGS = 20;
// `../lark-shared/SKILL.md`, `[x](../lark-doc/)`: a folder next to the skill's own. Imported
// skills are stored by package id, so that relative path no longer leads anywhere.
const SIBLING = /(?<![\w./\\-])\.\.\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})\//g;

/** Sibling skill folder names a SKILL.md points at with `../<name>/`, without its own. */
export function siblingSkillNames(body: string, ownName: string): string[] {
  const own = ownName.toLowerCase();
  const names = new Map<string, string>();
  for (const match of body.matchAll(SIBLING)) {
    const name = match[1] as string;
    const key = name.toLowerCase();
    if (key === own || /^\.+$/.test(name) || names.has(key)) continue;
    names.set(key, name);
    if (names.size >= MAX_SIBLINGS) break;
  }
  return [...names.values()];
}

type Sibling =
  | { name: string; state: "given"; folder: string }
  | { name: string; state: "not_given" | "missing" };

const text = {
  zh: {
    title: "[Pi Bot 的检查结果，不是技能内容]",
    siblings: "这个技能用 ../ 指向的其他技能文件夹（导入后不在 ../ 旁边，请按下面的实际位置读）：",
    given: (name: string, folder: string) =>
      `- ../${name}/ → 实际在 ${folder}（已给这个 Bot 的技能「${name}」）`,
    notGiven: (name: string) =>
      `- ../${name}/ → 技能「${name}」已导入，但没有给这个 Bot；用户可以在「连接 → 技能」里把它给这个 Bot`,
    missing: (name: string) => `- ../${name}/ → Pi Bot 里没有导入名为「${name}」的技能`,
    programs: "这个技能要用的程序：",
    found: (name: string) => `- ${name}：已在这台电脑上找到`,
    notFound: (name: string) => `- ${name}：这台电脑上没有找到`,
    unknown: (name: string) => `- ${name}：无法确认是否已安装`,
    install: (command: string) => `（技能给出的安装命令：${command}）`,
  },
  en: {
    title: "[Pi Bot's check, not part of the skill]",
    siblings:
      "Other skill folders this skill points at with ../ (after import they are not next to it; read them at the real location below):",
    given: (name: string, folder: string) =>
      `- ../${name}/ → actually at ${folder} (skill "${name}", given to this Bot)`,
    notGiven: (name: string) =>
      `- ../${name}/ → skill "${name}" is imported but not given to this Bot; the user can give it in Connections → Skills`,
    missing: (name: string) => `- ../${name}/ → no skill named "${name}" is imported into Pi Bot`,
    programs: "Programs this skill uses:",
    found: (name: string) => `- ${name}: found on this computer`,
    notFound: (name: string) => `- ${name}: not found on this computer`,
    unknown: (name: string) => `- ${name}: could not check whether it is installed`,
    install: (command: string) => ` (the skill's install command: ${command})`,
  },
} as const;

/**
 * A short factual note appended to the read_file result of an enabled skill's SKILL.md: where
 * the sibling skills it points at really are (only folders of skills this Bot is given, so no read
 * access widens) and whether the programs it uses are on this computer. Advisory only.
 */
export async function skillReadNote(
  service: SkillService,
  catalog: SkillCatalogRepo,
  botId: string,
  path: string,
  language: "zh" | "en",
  signal: AbortSignal,
): Promise<string | undefined> {
  const record = service.skillAt(botId, path);
  if (!record?.enabled) return undefined;
  const { document, text: source } = await service.documentWithText(record, signal);
  const given = new Map(
    service.promptEntries(botId).map((entry) => [entry.name.toLowerCase(), entry.baseDir]),
  );
  const siblings: Sibling[] = siblingSkillNames(document.body, record.name).map((name) => {
    const folder = given.get(name.toLowerCase());
    if (folder) return { name, state: "given", folder };
    let known = catalog.hasName(name);
    if (!known)
      try {
        known = !!service.repo.findByName(botId, name);
      } catch {
        // A name outside the skill-name rules cannot be one of this Bot's skills.
        known = false;
      }
    return { name, state: known ? "not_given" : "missing" };
  });
  const programs =
    (await previewCliPrograms(
      document.body,
      [],
      undefined,
      service.deps.local?.deps,
      signal,
      declaredSkillBins(source),
    )) ?? [];
  if (!siblings.length && !programs.length) return undefined;
  const words = text[language];
  const lines: string[] = [words.title];
  if (siblings.length) {
    lines.push(words.siblings);
    for (const sibling of siblings)
      lines.push(
        sibling.state === "given"
          ? words.given(sibling.name, sibling.folder)
          : sibling.state === "not_given"
            ? words.notGiven(sibling.name)
            : words.missing(sibling.name),
      );
  }
  if (programs.length) {
    lines.push(words.programs);
    for (const program of programs) {
      const line =
        program.status === "found"
          ? words.found(program.name)
          : program.status === "missing"
            ? words.notFound(program.name)
            : words.unknown(program.name);
      lines.push(
        program.status !== "found" && program.install
          ? line + words.install(program.install)
          : line,
      );
    }
  }
  return lines.join("\n");
}
