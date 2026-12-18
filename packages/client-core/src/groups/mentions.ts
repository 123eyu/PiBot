import type { Bot } from "@pibot/protocol";

// Chinese, Japanese and Korean go on without a space ("帮我问@小研"); a Latin letter or digit before
// the sign means an e-mail address.
const BEFORE_CARET =
  /(?:^|[\s([{,;:，。；：、！？（【「『“‘\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])@([^@\n]*)$/u;

/** The `@query` being typed right before the caret, or undefined when the caret is not in one. */
export function mentionQuery(text: string, caret: number): string | undefined {
  return BEFORE_CARET.exec(text.slice(0, caret))?.[1];
}
/** Current members whose name (or ID prefix) matches the typed `@query`. */
export function mentionOptions<T extends Pick<Bot, "id" | "name" | "archivedAt">>(
  query: string,
  members: readonly T[],
): T[] {
  const needle = query.toLocaleLowerCase();
  return members.filter(
    (b) => !b.archivedAt && (b.name.toLocaleLowerCase().includes(needle) || b.id.startsWith(query)),
  );
}
/**
 * IDs of picked Bots whose `@name` is still in the text (as many picks per name as the text has
 * tokens), current members only, at most six like the message's own mention list.
 */
export function pickedMentions(
  text: string,
  picks: readonly { id: string; name: string }[],
  members: readonly Bot[],
): string[] {
  const memberIds = new Set(members.filter((b) => !b.archivedAt).map((b) => b.id));
  const left = new Map<string, number>();
  const ids: string[] = [];
  for (const { id, name } of picks) {
    if (!memberIds.has(id) || ids.includes(id)) continue;
    const count = left.get(name) ?? text.split(`@${name}`).length - 1;
    if (count <= 0) continue;
    left.set(name, count - 1);
    ids.push(id);
  }
  return ids.slice(0, 6);
}
