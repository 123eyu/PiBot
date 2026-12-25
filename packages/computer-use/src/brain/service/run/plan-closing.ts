/**
 * Whether the sentence a model wrote for the end of its plan may be shown to the person without
 * another model call. The model wrote it before anything happened, so it is worth nothing by
 * itself: every condition is about what the window showed after the last step was delivered.
 */
export interface ClosingEvidence {
  /** The person's own message. */
  request: string;
  /** Values the plan wrote and that were read back afterwards. */
  written: readonly string[];
  /** Old names of items that carry a checked new name now: gone from a window that was read whole. */
  replaced: readonly string[];
  /** Names and values of checks that passed after the last acting step. */
  checked: readonly string[];
  /** Exact names (and rows) of the elements the plan acted on. */
  acted: readonly string[];
  /** Window titles, pages and apps the plan worked in. */
  places: readonly string[];
  /** Typed or pasted somewhere it could not be read back. */
  unproven: readonly string[];
  /** Boxes whose state could not be read when the form went out. */
  boxesUnread?: readonly string[];
  /** The last acting step changed the window, or a check after it passed. */
  lastSeen: boolean;
  /** What checks after the last acting step showed; a window or page that is open is none. */
  results: readonly string[];
  /** Everything the run wrote, in this plan and before it. */
  wrote: readonly string[];
  /** Something this run copied or cut and has not pasted. */
  copied: boolean;
  /** Panels and dialogs open in the last look, whoever opened them. */
  panels: readonly string[];
  /** Documents this run wrote into and has not saved. */
  unsavedFiles: readonly string[];
  /** Something was pasted, dragged or clicked at a place, and no check showed what came of it. */
  movedUnchecked: boolean;
  /** A key was pressed whose effect nobody saw, and no check after it passed. */
  keyUnseen: boolean;
  /** What came up in the app since the plan began, unplanned, and is still open. */
  dialogs: readonly string[];
  /** Text was read for the model: it has not seen it yet, so it cannot have said anything about it. */
  readForModel: boolean;
  /** A passed check counted elements. */
  counted: boolean;
  /** The plan sent, bought, submitted or deleted. */
  outward: boolean;
  /** Text that is in the window now and was not before the last step. */
  appeared: readonly string[];
  /** Filled fields the plan neither wrote nor the person mentioned (left from before). */
  leftover: readonly string[];
}

type Verdict =
  | { ok: true; confirmed?: string }
  /** `unproven`: nothing speaks against it, but nothing shows the result either. */
  | { ok: false; zh: string; en: string; unproven?: true };

const plain = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

const SUCCESS =
  /成功|已(?:经)?(?:提交|发送|傳送|送出|发布|發佈|购买|購買|下单|付款|支付|批准|核准|删除|刪除|保存|完成|收到|预订|預訂|报名|報名|注册|註冊)|感谢|謝謝|谢谢|\b(?:submitted|sent|posted|published|purchased|ordered|paid|approved|deleted|saved|received|booked|registered|confirmed|completed?|success(?:ful(?:ly)?)?|thank(?:s| you))\b/i;
const FAILURE =
  /失败|失敗|错误|錯誤|无效|無效|不正确|不正確|未通过|请填写|請填寫|必填|不能为空|重试|重試|超时|\b(?:fail(?:ed|ure)?|errors?|invalid|incorrect|required|try again|unable|cannot|could(?: not|n['’]t)|declined|denied|timed? ?out)\b/i;
/** "Not submitted", "未发送": the word of success with a no to it. */
const DENIED =
  /\b(?:not|never|no|nothing|without)\b|n['’]t\b|未(?![来來])|没有?|沒有?|尚无|尚無|不成功|不(?:能|可)|无法|無法/i;
const EVERY = /所有|全部|每(?:个|一|份|张|條|条)|\b(?:all|every|each)\b/i;

/** What the person named exactly: quoted text, file names, addresses, codes and numbers. */
export function namedInRequest(request: string): string[] {
  const text = request.normalize("NFKC");
  const found = new Set<string>();
  for (const m of text.matchAll(/「([^」]+)」|『([^』]+)』|“([^”]+)”|"([^"\n]+)"|《([^》]+)》/g))
    found.add((m.slice(1).find(Boolean) ?? "").trim());
  // A path is a place; its last part is what shows in a window.
  for (const m of text.matchAll(/[^\s"'“”「」，。；、：()]+/g)) {
    const token = m[0].replace(/[.,;:!?]+$/, "");
    const last = token.split(/[\\/]/).at(-1) ?? "";
    if (/^[^.]{1,80}\.[a-z0-9]{2,5}$/i.test(last)) found.add(last);
    for (const code of token.matchAll(/[a-z0-9@._%+-]*\d[a-z0-9@._%+-]*/gi))
      if (code[0].replace(/\D/g, "").length >= 2) found.add(code[0].replace(/[._%+-]+$/, ""));
    if (/^[^@\s]+@[^@\s]+$/.test(token)) found.add(token);
  }
  return [...found].filter((name) => name.length > 0 && name.length <= 300);
}

const ITEM =
  /^\s*- ((?:AX)?(?:Cell|Row|OutlineRow|ListItem|DataItem)|list item|table cell) ("(?:[^"\\]|\\.)*")/i;
const ROOT = /^- \S+ ("(?:[^"\\]|\\.)*")/;
/** The rows and cells of a window that have a name, as role and name. */
const items = (lines: readonly string[]) =>
  lines.flatMap((line) => {
    const [, role, name] = ITEM.exec(line) ?? [];
    return role && name ? [`${role} ${name}`] : [];
  });

/**
 * The names that went from those rows and cells, those that came, and all there are now; undefined
 * when the window has another title, as with another folder.
 */
export function itemsChanged(before: readonly string[], after: readonly string[]) {
  if (ROOT.exec(before[0] ?? "")?.[1] !== ROOT.exec(after[0] ?? "")?.[1]) return undefined;
  const names = (lines: readonly string[]) =>
    new Set(items(lines).map((item): string => JSON.parse(item.slice(item.indexOf('"')))));
  const count = (lines: readonly string[], name: string) =>
    items(lines).filter((item) => item.endsWith(` ${JSON.stringify(name)}`)).length;
  const [had, still] = [names(before), names(after)];
  return {
    went: [...had].filter((name) => count(before, name) > count(after, name)),
    came: [...still].filter((name) => !had.has(name)),
    still,
  };
}

/**
 * The item that has another name than before, from two whole views of one window: of all rows and
 * cells exactly one name went and exactly one of the same kind came. A list that was opened,
 * scrolled or filtered shows more than that and gives nothing.
 */
export function renamedItem(before: readonly string[], after: readonly string[]) {
  if (ROOT.exec(before[0] ?? "")?.[1] !== ROOT.exec(after[0] ?? "")?.[1]) return undefined;
  const left = items(after);
  const present = new Set(left);
  const went: string[] = [];
  for (const item of items(before)) {
    const at = left.indexOf(item);
    if (at < 0) went.push(item);
    else left.splice(at, 1);
  }
  const [was, now] = [went[0], left[0]];
  if (went.length !== 1 || left.length !== 1 || !was || !now) return undefined;
  // Another item of the old name is still there: nobody can tell which one was meant.
  if (present.has(was)) return undefined;
  const role = (item: string) => item.slice(0, item.indexOf('"'));
  const name = (item: string): string => JSON.parse(item.slice(item.indexOf('"')));
  return role(was) === role(now) ? { was: name(was), now: name(now) } : undefined;
}

/**
 * Whether what a check showed is what the person asked for: they named it, or the run wrote it.
 * That a folder or a page is open says only where the work is, never that it is done.
 */
export function showsResult(
  request: string,
  results: readonly string[],
  wrote: readonly string[],
): boolean {
  const asked = plain(request);
  const named = namedInRequest(request).map(plain);
  const written = new Set(wrote.map(plain));
  const tells = (word: string) =>
    /\p{Script=Han}/u.test(word) ? word.length >= 2 : /\d/.test(word) || word.length >= 3;
  return results.map(plain).some((text) => {
    if (written.has(text) || named.some((name) => text.includes(name))) return true;
    if (tells(text) && asked.includes(text)) return true;
    // A label often stands in two languages, or with a number before it.
    return text
      .split(/[\s,，:：()（）]+/)
      .some((word) => tells(word) && !/^\d{1,2}$/.test(word) && asked.includes(word));
  });
}

export function closingVerdict(e: ClosingEvidence): Verdict {
  const no = (zh: string, en: string): Verdict => ({ ok: false, zh, en });
  if (e.readForModel)
    return no(
      "计划里读了内容，要你看过再回答",
      "the plan read text you have to look at before answering",
    );
  if (e.dialogs.length)
    return no(
      `应用里开着一个之前没有的提示或对话框：${e.dialogs.join("、")}`,
      `a message or dialog that was not there before is open in the app: ${e.dialogs.join(", ")}`,
    );
  if (e.panels.length)
    return no(
      `还开着一个面板或对话框：${e.panels.join("、")}`,
      `a panel or dialog is still open: ${e.panels.join(", ")}`,
    );
  if (e.copied)
    return no(
      "这次任务里复制或剪切的内容还没有粘贴",
      "what this task copied or cut has not been pasted yet",
    );
  if (e.unsavedFiles.length)
    return no(
      `写进文件的内容还没有保存：${e.unsavedFiles.join("、")}`,
      `what was written into a file has not been saved: ${e.unsavedFiles.join(", ")}`,
    );
  if (e.boxesUnread?.length)
    return no(
      `提交时读不到这些选项有没有勾选，或日期栏填了什么：${e.boxesUnread.join("、")}`,
      `whether these boxes were ticked when the form went out could not be read: ${e.boxesUnread.join(", ")} (for a date: what it held)`,
    );
  if (e.unproven.length)
    return no("有输入的内容没能读回核对", "some of what was typed could not be read back");
  if (e.movedUnchecked)
    return no(
      "粘贴、拖动或按坐标点击之后，没有核对到之前没有的结果",
      "no check after the paste, drag or click at a place showed something that was not so before",
    );
  if (e.keyUnseen)
    return no(
      "有一次按键没有看到效果，之后也没有核对",
      "a key was pressed whose effect was not seen, and nothing after it checked that",
    );
  if (!e.lastSeen)
    return no(
      "最后一步之后没有看到窗口变化，也没有核对",
      "the last step changed nothing visible and was not checked",
    );
  if (EVERY.test(e.request) && !e.counted)
    return no(
      "用户说的是全部，需要一个带 count 的 check",
      "the person asked for all of them, which needs a check with count",
    );
  const seen = [...e.written, ...e.checked, ...e.acted, ...e.places].map(plain);
  const replaced = e.replaced.map(plain);
  const missing = namedInRequest(e.request).filter((name) => {
    const wanted = plain(name);
    if (replaced.includes(wanted)) return false;
    return !seen.some((text) => text.includes(wanted));
  });
  if (missing.length)
    return no(
      `用户点名的这些没有核对：${missing.slice(0, 5).join("、")}`,
      `not checked although the person named them: ${missing.slice(0, 5).join(", ")}`,
    );
  // What went out is proved below, by the window saying so.
  const counted = e.counted && EVERY.test(e.request);
  if (!e.outward && !counted && !showsResult(e.request, e.results, e.wrote))
    return {
      ok: false,
      unproven: true,
      zh: "最后一步之后没有核对到用户要的结果（只看到窗口或文件夹打开了不算）",
      en: "no check after the last step showed the result the person asked for (that a window or folder is open is not one)",
    };
  if (!e.outward) return { ok: true };
  if (e.leftover.length)
    return no(
      `这些栏里有之前留下的内容：${e.leftover.slice(0, 5).join("、")}`,
      `these fields still held earlier content: ${e.leftover.slice(0, 5).join(", ")}`,
    );
  if (e.appeared.some((text) => FAILURE.test(text)))
    return no("提交后窗口里出现了报错或提示", "an error or notice appeared after it");
  const said = e.appeared.filter((text) => SUCCESS.test(text));
  const confirmed = said.some((text) => DENIED.test(text)) ? undefined : said[0];
  if (!confirmed)
    return no("窗口里没有出现明确的成功提示", "nothing in the window says it went through");
  return { ok: true, confirmed: confirmed.slice(0, 120) };
}
