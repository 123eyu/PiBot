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

// A role is not a recipient ID. Leave selection to Pi with the live directory and
// the usual approval gates. Never turn a quoted or conditional example into a send.
export function roleHandoff(text: string) {
  const body = text.replace(/\s+/gu, "");
  if (
    /[?？“”"‘’「」]|复述|引用|翻译|举例|转述|示范|如果|假如|假设|能否|是否|可以吗|进度|怎么样|做到哪|不要派|不派发|先不|不要执行|不执行|不用派|不是让|没说|等我|确认后|之后再|暂缓|只讨论|模拟派发|先别|发消息|发送消息/u.test(
      body,
    )
  )
    return;
  const slots = [...body.matchAll(/(?:交给|派给|分给|委托给?|安排给)/gu)];
  const slot = slots[0];
  if (
    slots.length !== 1 ||
    !slot ||
    /(?:不|(?<!分)别|勿|不要|不用|禁止|不许|不要再|不必|暂不|不能|没有|没)(?:请|再|分别|都|各自|直接)*$/u.test(
      body.slice(0, slot.index),
    )
  )
    return;
  const role =
    /^(?:最|比较|更)?(?:合适|适合|匹配|擅长这类工作)的(?:助手|助理|同事|成员|智能体|bots?|agents?)(?:去做|来做|处理|完成)?(?=$|[，,。.!！；;、])/iu.exec(
      body.slice(slot.index + slot[0].length),
    );
  if (!role) return;
  // Keep spaces in delivery constraints, including file names and English phrases.
  const offset = Array.from(body.slice(0, slot.index + slot[0].length + role[0].length)).length;
  const tail = text
    .slice([...text.matchAll(/\S/gu)][offset]?.index ?? text.length)
    .replace(/^[，,。.!！；;、\s]+/u, "")
    .trim();
  const shared =
    /^(?:全部|都|均|两件事|两项|三项)?(?:仅|只|不要|不许|禁止|不得|不发布|不外发|别)/u.test(tail)
      ? tail
      : "";
  const ordinals = [...body.matchAll(/第([一二三四五六七八九十0-9]+)(?:件事?|项|个任务)/gu)];
  const last = ordinals.at(-1)?.[1];
  const count =
    last ??
    body.match(
      /([两二三23])(?:件事|项任务|个任务)(?:请|都|分别|各自)*(?:交给|派给|分给|委托|安排给)/u,
    )?.[1];
  const limit =
    count && /^[三3]$/u.test(count) ? 3 : count && /^[两二2]$/u.test(count) ? 2 : undefined;
  return { limit, shared };
}
