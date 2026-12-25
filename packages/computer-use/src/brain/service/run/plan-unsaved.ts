import type { ComputerElement } from "@pibot/computer-use-contract/full";
import { webElements } from "./computer-observe.ts";
import { openDialogs } from "./plan-target.ts";

/**
 * Whether a setting the plan changed still waits for a save of its own. "The switch is on" says
 * what the page shows, not that it was kept: many pages only take changes with a second button,
 * which often appears or wakes up because of them, sometimes at the bottom of the page. The
 * sentence for the end of the plan was written before anyone could see that button.
 */

/** What holds a setting (AX, UIA and AT-SPI role names). Tabs and disclosures only show things. */
export const SETTING =
  /check ?box|radio ?button|switch|toggle|slider|incrementor|spinner|spin ?button|pop ?up ?button|menu ?item|^(?:AX)?combo ?box$/i;
const FIELD = /text ?(?:field|area|box)|date ?time ?area|combo ?box|^(?:edit|entry)$/i;
const BUTTON = /^(?:AX)?(?:push ?)?button$|^split ?button$/i;
const LINK = /^(?:AX|hyper)?link$/i;
const LOOKS_UP =
  /search|\bfind\b|\bfilter\b|搜索|搜尋|查找|查询|查詢|筛选|篩選|検索|검색|such|recherch|buscar|cerca|поиск/i;

/** A search or a filter changes what is shown, nothing that is kept. */
export const looksUp = (role: string, name: string | undefined) =>
  /search/i.test(role) || LOOKS_UP.test(name ?? "");

/**
 * Buttons that keep what was changed, as the first word of a short label. The languages are those
 * whose menus the engine already reads.
 */
const COMMITS_LATIN =
  /^(?:save|apply|confirm|submit|update|(?:änderungen )?(?:speichern|sichern|übernehmen)|anwenden|bestätigen|absenden|aktualisieren|enregistrer|sauvegarder|appliquer|confirmer|valider|soumettre|mettre à jour|guardar|aplicar|confirmar|enviar|actualizar|salva|applica|conferma|invia|aggiorna|сохранить|применить|подтвердить|отправить|обновить)(?=$|\s)/i;
const COMMITS_CJK =
  /^(?:立即|全部|変更を)?(?:保存|储存|儲存|存储|存儲|套用|確認|确认|提交|送出|更新|適用|送信|変更を保存)(?:所有|全部|本页|本頁)?(?:更改|变更|變更|修改|设置|設置|设定|設定|する)?$|^(?:변경 ?사항 ?)?(?:저장|적용|확인|제출|업데이트)(?:하기)?$/;
/** Agreement in a dialog; elsewhere these words name many other things. */
const AGREES =
  /^(?:ok(?:ay)?|done|finish|完成|好|确定|確定|应用|應用|完了|완료|fertig|terminé|terminer|listo|hecho|fine|fatto|готово)$/i;
/** Saves something else, or starts something new. */
const OTHER =
  /^save (?:as|to|for|image|link|page|video|search|a copy|copy|draft)\b|\b(?:another|new|again|check)\b|另存|另一|再次|草稿/i;
const GIVES_UP =
  /^(?:cancel|discard|reset|revert|undo|don['’]?t save|取消|放弃|放棄|捨棄|舍弃|丢弃|還原|还原|重置|重設|不保存|不儲存|キャンセル|破棄|취소|abbrechen|verwerfen|annuler|ignorer|cancelar|descartar|annulla|ignora|отмена|отменить)(?=$|\s)/i;
/** Only moves around or looks things up, however it came to be enabled. */
const HARMLESS =
  /^(?:back|close|next|previous|more|show|hide|expand|collapse|copy|help|refresh|reload|undo|redo|clear|返回|后退|关闭|關閉|下一|上一|更多|展开|收起|显示|隐藏|复制|帮助|刷新|重做|清除|清空)/i;
const UNSAVED =
  /\bunsaved\b|\bnot (?:yet )?(?:been )?saved\b|n['’]t (?:been )?saved\b|未保存|未儲存|未储存|尚未(?:保存|储存|儲存)|(?:没有|沒有|还没|還沒)(?:保存|储存|儲存)|保存されていま(?:せん)|저장(?:되지 않|하지 않|안 됨)|nicht gespeichert|ungespeichert|non enregistré|sin guardar|no (?:se han? )?guardad|non salvat|не ?сохран/i;

/** The whole label is the command that saves; "Save as" and "Save…" ask for more. */
const SAVES =
  /^(?:(?:上書き)?保存|存储|存儲|储存|儲存|저장)?\s*(?:save(?: file| document)?|speichern|sichern|enregistrer|sauvegarder|guardar|salva|сохранить)?$/i;
const COMMAND = /^(?:AX)?(?:menu ?item|(?:push ?)?button)$/i;
/** How a window title says it: a star or dot at the name, or a word after it. */
const TITLE_MARK = /^[*•●]|[*•●]\s*(?:$|[-–—(])|(?:[-–—]\s*|\()(?:edited|已编辑|已編輯)\)?\s*$/i;

/** Whether a button or menu item of an app saves its open document, and nothing else. */
export function savesDocument({ role, name }: { role: string; name?: string | undefined }) {
  const label = plain(name)
    .replace(/&(?=\S)/g, "")
    // "Save Ctrl+S", "保存(S)"
    .replace(/\s*(?:\([a-z]\)|(?:ctrl|cmd|⌘)\s*\+?\s*s)/gi, "")
    .trim();
  return !!label && COMMAND.test(role) && SAVES.test(label);
}

/** Whether the window itself says that its document is not saved. The document's text is no sign. */
const titleMarked = (title: string) => TITLE_MARK.test(title.trim()) || UNSAVED.test(title);
const marksUnsaved = (title: string, elements: readonly ComputerElement[]) =>
  titleMarked(title) ||
  elements.some(
    (e) =>
      !e.secure &&
      !FIELD.test(e.role) &&
      [plain(e.name), plain(e.value)].some((text) => text.length <= 200 && UNSAVED.test(text)),
  );

interface Look {
  window: { id: string; title: string };
  elements: readonly ComputerElement[];
}

/** The name of the window's own element; none where the read holds several windows. */
function ownTitle({ elements }: Look) {
  const tops = elements.filter((e) => e.depth === 0 && /^(?:AX)?(?:window|frame)$/i.test(e.role));
  return tops.length === 1 ? tops[0]?.name : undefined;
}

/**
 * What the window says after the app's own Save. Only a mark in the title that was there and is
 * gone proves that it was kept: many apps never mark anything, and a notice may go by itself.
 * `undefined` when another window or a new dialog answered: then what it shows is what counts.
 */
export function afterSave(
  before: Look,
  now: Look,
  /** The look after the press left nothing out. */
  complete: boolean,
): "saved" | "marked" | "unknown" | undefined {
  if (before.window.id !== now.window.id) return undefined;
  const open = new Set(openDialogs(before.elements).map((d) => d.id));
  if (openDialogs(now.elements).some((d) => !open.has(d.id))) return undefined;
  // The title comes from a list that can be older than the read: on Windows the mark was gone
  // and still in the title. The window's own element is as new as the read, where it bears marks.
  const [own, ownNow] = [ownTitle(before), ownTitle(now)];
  const [was, is] =
    own && ownNow && titleMarked(own) ? [own, ownNow] : [before.window.title, now.window.title];
  if (marksUnsaved(is, now.elements)) return "marked";
  // Another title without a mark is another document, or the same one under a new name.
  const cleared = titleMarked(was) && documentName(was) === documentName(is);
  return complete && cleared ? "saved" : "unknown";
}

/** The window asks nothing after a save by keys, and does not say itself that it is unsaved. */
export const quietAfterSave = (now: Look & { dialogs?: readonly unknown[] | undefined }): boolean =>
  !now.dialogs?.length &&
  !openDialogs(now.elements).length &&
  !marksUnsaved(now.window.title, now.elements);

/** What a save by keys leaves to say: it went out, and nobody can see more than that. */
const SAVE_SENT = {
  zh: "保存快捷键已经发出，没有弹出错误或提问；从窗口里没法确认已经保存，很多应用保存后什么都不显示。先看下面的界面：里面要是写着错误或保存提问，以它为准，先处理它。没有的话，不要再按，也不要只为了核对去打开菜单。窗口里的内容对的话，用一句话如实告诉用户：已经写好，保存快捷键已发出，没有弹出错误，但没能确认已经保存；不能说「已保存」。内容不对就先改正再保存",
  en: "The save shortcut was sent and no error or question popped up. This can't be confirmed from the window; many apps show nothing when they save. Look at the view first: if an error or a question about saving is written there, go by that and deal with it. If not, do not press it again, and do not open menus only to check. If the window holds what was to be saved, tell the person in one plain sentence that it is written, that the save shortcut was sent and no error popped up, and that you could not confirm the saving; do not say that it is saved. If the content is wrong, correct it first and save again",
} as const;

/** On Linux the save dialog mostly belongs to a program of the desktop, not to the app. */
const SAVE_SENT_LINUX = {
  zh: "保存快捷键已经发出。这个窗口里没有出现错误或提问，但在 Linux 上，保存窗口常常属于系统的另一个程序，这里看不到，它可能正开着等人填文件名。先看下面的界面：里面要是写着错误或保存提问，先处理它。没有的话，不要再按，也不要把文件名打进这个窗口，那会写进文档里。窗口里的内容对的话，如实告诉用户：已经写好，保存快捷键已发出，但没能确认已经保存；屏幕上要是开着保存窗口，请用户在那里填名字并保存。不能说「已保存」。内容不对就先改正再保存",
  en: "The save shortcut was sent. This window shows no error and no question, but on Linux the save dialog often belongs to another program of the system and can't be seen from here; it may be open now, waiting for a file name. Look at the view first: if an error or a question about saving is written there, deal with it. If not, do not press it again, and do not type a file name into this window: it would go into the document. If the window holds what was to be saved, tell the person that it is written and that the save shortcut was sent, but that you could not confirm the saving, and that if a save dialog is open on the screen, they should enter the name and save there; do not say that it is saved. If the content is wrong, correct it first and save again",
} as const;

export const saveSentText = (platform: string, language: "zh" | "en") =>
  (platform === "linux" ? SAVE_SENT_LINUX : SAVE_SENT)[language];

const documentName = (title: string) =>
  title
    .trim()
    .replace(TITLE_MARK, " ")
    .replace(UNSAVED, " ")
    .replace(/[^\p{L}\p{N}]+/gu, "");

const plain = (text: string | undefined) =>
  (text ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
/** A bilingual label ("保存 Save") says the same twice. */
const parts = (name: string) => [
  name,
  ...name.split(/\s+(?=[A-Za-z])|(?<=[A-Za-z])\s+(?=[^\x20-\x7e])/),
];
const says = (name: string, words: RegExp) => parts(name).some((part) => words.test(part));
const commits = (name: string) =>
  name.length <= 40 && !OTHER.test(name) && (says(name, COMMITS_LATIN) || says(name, COMMITS_CJK));

const kind = (e: { role: string; name?: string | undefined }) => `${e.role}\n${plain(e.name)}`;
const state = (e: ComputerElement) => `${plain(e.value)}\n${e.selected === true}`;

/** One control the plan changed or pressed, as it was found then. */
export interface Touched {
  id: string;
  role: string;
  name?: string | undefined;
}

/** Settings that read differently now, whatever changed them: a click at a place names none. */
export function changedSettings(
  before: readonly ComputerElement[],
  now: readonly ComputerElement[],
): Touched[] {
  const was = new Map(before.map((e) => [e.id, e]));
  return now.filter((e) => {
    const old = was.get(e.id);
    return (
      old?.role === e.role &&
      SETTING.test(e.role) &&
      !/item$/i.test(e.role) &&
      state(old) !== state(e)
    );
  });
}

const SENDS =
  /\b(?:submit(?:ted|ting)?|sen[dt](?:ing)?|post(?:ed|ing)?|publish(?:ed|ing)?|hand(?:ed)? in)\b|提交|遞交|发送|發送|传送|傳送|送出|发出|發出|寄出|发布|發佈|發布|发表|發表|送信|제출|전송/i;
const all = (words: RegExp) => new RegExp(words.source, "gi");
/** "Not submitted", "don't send it", "nothing was sent"; the words between stay within one clause. */
const NOT_SENT =
  /(?:\b(?:not(?! (?:only|just)\b)|never|without|nothing|no one)\b|n['’]t\b)[^.,;:!?\n]{0,30}?\b(?:submit(?:ted|ting)?|sen[dt](?:ing)?|post(?:ed|ing)?|publish(?:ed|ing)?|hand(?:ed)? in)\b|\bun(?:sent|submitted)\b|(?:不要|不用|不必|不需要|无需|無需|请勿|請勿|先不|暂不|暫不|(?<![分個个特区區级級类類])[别別](?![的人处處])|没有|沒有|没|沒|还没|還沒|未(?!来|來))[^，。,.;；:：!！?？\n]{0,6}?(?:提交|遞交|发送|發送|传送|傳送|送出|发出|發出|寄出|发布|發佈|發布|发表|發表)/i;
const ONLY_FILLS =
  /\b(?:only|just)\b[^.,;!?\n]{0,12}\bfill\b|\bfill(?:ing)? (?:it |them |this |the form )?(?:in|out) only\b|(?:只|仅|僅)(?:需要?|要|是|用|管|负责|負責)?(?:帮我|幫我)?(?:填|填写|填寫|填好)/i;
/** The person puts a condition on it or means the opposite; then nobody can tell from words. */
const DEPENDS =
  /\b(?:forget|until|unless|before|if|once|when)\b|忘|直到|除非|之前|以前|如果|要是|等.{0,12}再/i;
const quoted = /「[^」]*」|『[^』]*』|“[^”]*”|"[^"\n]*"|《[^》]*》/g;

/** The person's own words: fill it in, and do not send it. Anything unclear is no such order. */
export function keepsBack(request: string): boolean {
  const text = request.normalize("NFKC").replace(quoted, " ");
  if (DEPENDS.test(text)) return false;
  const rest = text.replace(all(NOT_SENT), " ");
  return !SENDS.test(rest) && (rest !== text || ONLY_FILLS.test(text));
}

/** The same for all they said, oldest first: the last words about sending are the ones that count. */
export function keepsBackNow(said: readonly string[]): boolean {
  for (const words of said.toReversed()) {
    if (keepsBack(words)) return true;
    if (SENDS.test(words.normalize("NFKC").replace(quoted, " "))) return false;
  }
  return false;
}

/** The sentence says that nothing went out, and nowhere that something did. */
export function saysNothingSent(sentence: string): boolean {
  const text = sentence.normalize("NFKC");
  const rest = text.replace(all(NOT_SENT), " ");
  return rest !== text && !SENDS.test(rest);
}

export type Unsaved = { control: ComputerElement } | { notice: string };

/**
 * What in the window says that the change is not kept yet. `before` is the window before the first
 * change; without it only words can tell, since nobody knows what is new.
 */
export function unsavedChange(
  now: readonly ComputerElement[],
  before: readonly ComputerElement[] | undefined,
  changed: readonly Touched[],
  pressed: readonly Touched[],
  /** The person asked for the form not to be sent: its send button is meant to stay unpressed. */
  heldBack = false,
): Unsaved | undefined {
  const byId = new Map(now.map((e) => [e.id, e]));
  const same = (e: ComputerElement, t: Touched) => e.id === t.id || kind(e) === kind(t);
  const settings = now.filter((e) => changed.some((t) => same(e, t)));
  // The browser's own buttons save nothing of the page, and the page nothing of the browser.
  const web = webElements(now);
  const onPage = settings.length > 0 && settings.every((e) => web.has(e.id));
  const places = now.filter((e) => web.has(e.id) === onPage || !settings.length);

  const buttons = places.filter(
    (e) =>
      (BUTTON.test(e.role) || (LINK.test(e.role) && commits(plain(e.name)))) &&
      e.enabled !== false &&
      !(heldBack && SENDS.test(plain(e.name))) &&
      !(e.bounds && (e.bounds.width < 2 || e.bounds.height < 2)),
  );
  const alike = (e: ComputerElement) => buttons.filter((b) => kind(b) === kind(e)).length;
  const done = (e: ComputerElement) =>
    pressed.some((t) => t.id === e.id || (kind(t) === kind(e) && alike(e) === 1));

  const wasById = new Map(before?.map((e) => [e.id, e]));
  const wasByKind = new Map<string, ComputerElement[]>();
  for (const e of before ?? []) wasByKind.set(kind(e), [...(wasByKind.get(kind(e)) ?? []), e]);
  const freshness = (e: ComputerElement): "new" | "woken" | "old" | "unknown" => {
    if (!before) return "unknown";
    const known = wasByKind.get(kind(e)) ?? [];
    const old = wasById.get(e.id) ?? (known.length === 1 ? known[0] : undefined);
    if (old) return old.enabled === false ? "woken" : "old";
    return known.length >= alike(e) ? "old" : "new";
  };

  const above = (e: ComputerElement) => {
    const chain: string[] = [];
    for (let at = e.parent; at && chain.length < 64; at = byId.get(at)?.parent) chain.push(at);
    return chain;
  };
  /** The control belongs to the smallest part of the window around it that holds any setting. */
  const inputs = now.filter((e) => SETTING.test(e.role) || FIELD.test(e.role));
  const chains = new Map(inputs.map((e) => [e.id, new Set(above(e))]));
  const ownForm = (e: ComputerElement) => {
    // Gone from the window or under another name now: nothing says it is another form.
    if (!settings.length) return true;
    const form = above(e).find((id) => inputs.some((input) => chains.get(input.id)?.has(id)));
    return !form || settings.some((s) => above(s).includes(form));
  };
  const dialogs = new Set(openDialogs(now).map((d) => d.id));
  const inDialog = (e: ComputerElement) => above(e).some((id) => dialogs.has(id));

  const open = buttons
    .filter((e) => !done(e) && !settings.includes(e))
    .map((e) => ({ e, name: plain(e.name), fresh: freshness(e) }));
  const appeared = open.filter(({ fresh }) => fresh === "new" || fresh === "woken");
  const beside = (a: ComputerElement, b: ComputerElement) => {
    const [mine, theirs] = [above(a).slice(0, 2), above(b).slice(0, 2)];
    return mine.some((id) => theirs.includes(id));
  };
  const structural = appeared.find(({ e, name, fresh }) => {
    if (GIVES_UP.test(name) || HARMLESS.test(name) || !ownForm(e)) return false;
    // Came up together with a way to give the change up.
    if (appeared.some((o) => o.e !== e && GIVES_UP.test(o.name) && beside(o.e, e))) return true;
    // The one button the change woke up.
    return fresh === "woken" && appeared.filter((o) => o.fresh === "woken").length === 1;
  });
  if (structural) return { control: structural.e };
  const worded = open.find(
    ({ e, name, fresh }) =>
      (commits(name) && (fresh === "new" || fresh === "woken" || ownForm(e))) ||
      (says(name, AGREES) && (inDialog(e) || fresh === "woken")),
  );
  if (worded) return { control: worded.e };

  const notices = (elements: readonly ComputerElement[]) =>
    elements
      .filter((e) => !e.secure && !FIELD.test(e.role) && !BUTTON.test(e.role))
      .flatMap((e) => [plain(e.name), plain(e.value)])
      // A notice is a short sentence; a page about saving is not one.
      .filter((text) => text.length <= 200 && UNSAVED.test(text));
  const old = new Set(notices(before ?? []));
  const notice = notices(places).find((text) => !old.has(text));
  return notice ? { notice } : undefined;
}
