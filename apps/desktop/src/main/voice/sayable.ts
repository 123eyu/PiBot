/*
 * Whether the voice says all of a text. It leaves out what its word list does not have, without
 * a word about it: another script, a sign, a slash. What a card would do is only
 * read out when nothing goes missing, so its text is held against that very list.
 */
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

let known: { file: string; at: number; characters: Set<string> } | undefined;

async function charactersOf(modelDir: string) {
  const file = join(modelDir, "lexicon.txt");
  const at = (await stat(file)).mtimeMs;
  if (known?.file !== file || known.at !== at) {
    const characters = new Set<string>();
    for (const line of (await readFile(file, "utf8")).split("\n")) {
      const word = line.slice(0, line.search(/\s/));
      if ([...word].length === 1) characters.add(word.toLowerCase());
    }
    known = { file, at, characters };
  }
  return known.characters;
}

/** Marks that are a pause and nothing else, as long as no letters or digits stand around them. */
const PAUSE = /[\s，,、。.！!？?；;：:「」『』“”"《》]/u;

export function saysAll(text: string, characters: ReadonlySet<string>) {
  // "a.b", "3:00", "5,000", "1.5": the mark is part of the word and would be lost.
  if (/[A-Za-z0-9][^\sA-Za-z0-9\p{Script=Han}，、。！？；：「」『』《》]+[A-Za-z0-9]/u.test(text))
    return false;
  // A mark in front of a word or a number, as in ".env".
  if (/(?:^|\s)[.,:;]+[A-Za-z0-9]/.test(text)) return false;
  // A hyphen between two words is a pause; before a number it is a minus.
  const plain = text.replace(/(?<=\p{L}\s)-(?=\s\p{L})/gu, " ");
  for (const character of plain) {
    if (PAUSE.test(character)) continue;
    // The voice turns digits into words itself.
    if (/^[0-9]$/.test(character)) continue;
    if (!characters.has(character.toLowerCase())) return false;
  }
  return true;
}

export async function voiceSaysAll(modelDir: string, text: string) {
  try {
    return saysAll(text, await charactersOf(modelDir));
  } catch {
    return false;
  }
}
