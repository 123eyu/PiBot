/** Narrow only explicit, named assignments in Pi's own spoken turn. The
 * ordering is part of what the user confirmed, not a model inference. */
export function spokenHandoffs(text: string, roster: readonly { id: string; name: string }[]) {
  if (
    /(?:复述|转述|引用|翻译|举例|假如|如果|不要(?:交给|派发)|别派|发消息|发送消息|问一下|怎么样了|进度|["“”「」])/u.test(
      text,
    )
  )
    return;
  const verbs = [...text.matchAll(/(?:交给|派给|分给|委托给?|安排给|让)\s*/gu)];
  if (verbs.length < 2 || verbs.length > 20) return;
  const ids: string[] = [];
  for (const part of verbs) {
    const tail = text.slice(part.index + part[0].length);
    const matched = roster.filter((bot) => bot.name && tail.startsWith(bot.name));
    if (matched.length !== 1 || !matched[0]) return;
    ids.push(matched[0].id);
  }
  return ids;
}
export const handoffTools = new Set(["team_list", "team_directory", "send_to_bot", "ask_user"]);

// Only split standalone, consecutively numbered instructions. The recipient
// cannot see Pi's chat. Repeat shared constraints, never another Bot's brief.
export function numberedHandoffs(text: string, roster: readonly { id: string; name: string }[]) {
  const ids = spokenHandoffs(text, roster);
  if (
    !ids ||
    ids.length > 3 ||
    new Set(ids).size !== ids.length ||
    /[?？]|是否|能否|可不可以|可以吗|假设|不要派|先别|暂不|先不|别让|不要让|等到|完成后|之后再|再决定|等我|依次|顺序|确认后|仅供|只需复|示范|暂缓|不用派|不派发|不执行|不要执行|先等等|等一下|先不要|只讨论|仅讨论|模拟派发|文件夹|模型|目录/u.test(
      text,
    )
  )
    return;
  const marks = [
    ...text.matchAll(
      /第([一二三123])(?:件事?|项(?:任务)?|个任务)(?:是)?[，、,:：\s]*(?:请)?(?:交给|派给|分给|委托给?|安排给|让)\s*/gu,
    ),
  ];
  if (marks.length !== ids.length || !/^(?:请)?\s*$/u.test(text.slice(0, marks[0]?.index))) return;
  const parts = [];
  let shared = "";
  for (const [i, mark] of marks.entries()) {
    const id = ids[i];
    const bot = roster.find((b) => b.id === id);
    if (!bot || !id || (mark[1] !== String(i + 1) && mark[1] !== "一二三"[i])) return;
    const clause = text.slice(mark.index + mark[0].length, marks[i + 1]?.index);
    if (!clause.startsWith(bot.name)) return;
    let task = clause.slice(bot.name.length).replace(/^[，、,:：\s]+|[，、,;；\s]+$/gu, "");
    const separator = task.search(
      /[，,。；;]\s*(?:都|均|两(?:件事?|项|个任务)|三(?:件事?|项|个任务)|所有任务|全部|共同要求|分别|不要发布|不要发送|不要执行|不要操作)/u,
    );
    if (separator >= 0) {
      if (i !== ids.length - 1) return;
      shared = task.slice(separator + 1).trim();
      task = task.slice(0, separator);
    }
    if (
      !task ||
      !/[\p{L}\p{N}]/u.test(task) ||
      task.length > 2000 ||
      /第[一二三四五六七八九十\d]+(?:件|项|个任务)/u.test(task)
    )
      return;
    parts.push({ bot: id, name: bot.name, title: Array.from(task).slice(0, 36).join(""), task });
  }
  return parts.map((part) => ({ ...part, task: shared ? `${part.task}\n${shared}` : part.task }));
}
