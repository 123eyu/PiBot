import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import { ComputerError, defaultDisposition, keyNeverSent, notDelivered } from "../core/errors.ts";
import type { Point, RawElement, WindowInfo } from "../core/types.ts";
import { CONVERSATIONS, ownerOf } from "./field-guard.ts";
import { saltedHash } from "./field-ledger.ts";
import { near, TEXT_ROLE } from "./secure-input.ts";
import { type ElementFacts, identityKey, ownLabel } from "./tree.ts";

/**
 * A press that buys, sends or submits goes out once. A page can accept it and show
 * nothing, and the model then tried again by every other route: a second press, a click at the
 * same place, the space key, the same page opened again. So what counts is the button on its page,
 * never the route or the element id. It may go out again when the page says the first one did not
 * count (a new error), when it is another page or item, or when the page took the first one and
 * started afresh (a chat box is empty again) and something new was entered. Changing a form that
 * still holds what was submitted is no reason: the same form went out twice that way, the second
 * time with one field corrected.
 *
 * The person's next message changes none of that: "go on and submit" after a form had gone out sent
 * it a second time. It only makes the second press theirs to allow, on a card for that one press.
 */

type Kind = "once" | "queue";

/** What a page showed when the button was pressed. */
export interface PageState {
  url?: string;
  title: string;
  headings: string[];
  texts: Set<string>;
  /** Fields holding something, by role and label. */
  filled: Set<string>;
}
/** That, and for a button by token: how many carry its name, and what its row is about. */
export interface PageRead extends PageState {
  item: (token: string) => { count: number; row?: string };
  /** Tokens of the buttons that return in this field may press. */
  submits: (app: string, token: string) => string[];
}
interface Sent {
  /** Names this press in the person's answer to the card; one press may stand for two buttons. */
  id?: string;
  runId?: string;
  app: string;
  role: string;
  label: string;
  key?: string;
  item: { count: number; row?: string };
  page?: PageState;
  kind: Kind;
  /** Return in a field may have sent it; nobody saw the button itself being pressed. */
  byReturn?: boolean;
  /** A click that was only to give it the keyboard may have pressed it; no key went out. */
  byClick?: boolean;
  /** The press failed without word whether it reached the app. */
  unsure?: boolean;
  /** Entries noted before it; anything new after them is new input. */
  writes: number;
}
/** One input of the bot's: what it was, where it went, and what was there before. Hashes only. */
export interface Entry {
  app: string;
  what: string;
  field?: string;
  /** Absent when it could not be read; that is not an empty field. */
  was?: string;
  /** It only took text away. */
  cleared?: boolean;
}
export interface OnceLog {
  presses: number;
  sent: Sent[];
  writes: Entry[];
}

const KEPT = 64;
/** Entries kept of a long conversation; the oldest go first. */
const ENTRIES = 4000;
/** The tallest a box for one line of text gets, in points. */
const ONE_LINE = 48;

// The whole command, not a word somewhere in the name: "Order history" and "Posts" only go places.
// Buttons that lead to a form or a page (check out, reply, sign up) are left out: coming back and
// pressing them again is ordinary use.
const ONCE_EN =
  /^(?:buy|purchase|pay|place (?:your |the )?order|confirm (?:order|purchase|payment|and pay)|order now|submit|send|post|publish|transfer|donate|book|reserve)(?: (?:now|it|this|all|order|payment|form|message|reply|email|comment|review|money|request|application|answers?|\S*\d\S*))*$/i;
const ONCE_ZH =
  /^(?:立即|马上|立刻|确认|確認|确定|直接)?(?:购买|購買|下单|下單|付款|支付|提交|遞交|发送|傳送|发布|發佈|發布|发表|發表|转账|轉帳|捐款|预订|預訂)(?:订单|訂單|表单|表單|留言|评论|評論|消息|訊息|申请|申請|答案)?$/;
const QUEUE_EN = /^(?:delete|remove|approve|reject|decline|archive|merge|move to (?:trash|bin))\b/i;
const QUEUE_ZH = /^(?:删除|刪除|移除|批准|核准|同意|拒绝|拒絕|归档|封存|合并|合併)/;

/** A message that the action did not go through. A time-out proves nothing: it may have. */
const REJECTED =
  /失败|失敗|错误|錯誤|无效|無效|不正确|不正確|未通过|请填写|請填寫|请输入|請輸入|请选择|請選擇|请勾选|必填|不能为空|不能為空|格式|\b(?:fail(?:ed|ure)?|errors?|invalid|incorrect|required|declined|not (?:sent|submitted|placed)|please (?:enter|select|choose|fill|check|correct)|must (?:be|agree|accept))\b/i;

/** A message that it went through. */
const ACCEPTED =
  /成功|已(?:提交|发送|發送|收到|发布|發佈|完成)|感谢|感謝|谢谢|謝謝|\b(?:success(?:ful(?:ly)?)?|submitted|sent|received|thank(?:s| you)|confirmed|posted|published)\b/i;

// Their buttons only change the app's own document ("Delete" and "Sign" on a calculator).
const LOCAL_APPS = new Set([
  "com.apple.finder",
  "com.apple.textedit",
  "com.apple.calculator",
  "com.apple.preview",
  "notepad.exe",
  "explorer.exe",
  "org.gnome.texteditor",
  "org.gnome.nautilus",
  "org.gnome.calculator",
]);

const PRESSABLE = /button|link|menuitem/i;
const HEADING = /heading/i;
const STATIC = /^(?:AXStaticText|Text|static|label|static text)$/i;
const TOOLBAR = /^(?:AXToolbar|ToolBar|tool bar)$/i;
const MOVES = /scroll ?bar|value ?indicator|progress/i;
const INPUT = (role: string) => TEXT_ROLE.test(role) && !STATIC.test(role);

/** Each language of a bilingual label ("购买 Buy") is a command of its own. */
function commands(label: string | undefined) {
  const name = label?.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!name) return [];
  return [
    name,
    name.match(/[A-Za-z][^\p{Script=Han}]*/u)?.[0].trim() ?? "",
    name.match(/\p{Script=Han}+/u)?.[0] ?? "",
  ];
}

function kindOf(app: string, role: string, label: string | undefined): Kind | undefined {
  if (!PRESSABLE.test(role) || LOCAL_APPS.has(app.toLowerCase())) return undefined;
  const parts = commands(label);
  if (parts.some((part) => ONCE_EN.test(part) || ONCE_ZH.test(part))) return "once";
  if (parts.some((part) => QUEUE_EN.test(part) || QUEUE_ZH.test(part))) return "queue";
  return undefined;
}

function logOf(ctx: ServiceContext, call: Call): OnceLog {
  ctx.once ??= new Map();
  const owner = ownerOf(call);
  const log = ctx.once.get(owner) ?? { presses: 0, sent: [], writes: [] };
  // Last in the map again: the conversation in use is never the one dropped.
  ctx.once.delete(owner);
  ctx.once.set(owner, log);
  while (ctx.once.size > CONVERSATIONS) ctx.once.delete(ctx.once.keys().next().value as string);
  return log;
}

export function pageOf(window: WindowInfo, raw: RawElement[]): PageRead {
  const byIndex = new Map(raw.map((e) => [e.index, e]));
  const inside = (e: RawElement, test: (at: RawElement) => boolean) => {
    let at = e.parentIndex === undefined ? undefined : byIndex.get(e.parentIndex);
    for (let i = 0; at && i < 64; i++) {
      if (test(at)) return true;
      at = at.parentIndex === undefined ? undefined : byIndex.get(at.parentIndex);
    }
    return false;
  };
  const textOf = (e: RawElement) => (STATIC.test(e.role) ? (e.value ?? e.label) : e.label)?.trim();
  let url: string | undefined;
  const headings: string[] = [];
  const texts = new Set<string>();
  const filled = new Set<string>();
  for (const e of raw) {
    if (e.secure || MOVES.test(e.role) || e.parentIndex === undefined) continue;
    if (inside(e, (at) => TOOLBAR.test(at.role))) {
      if (INPUT(e.role)) url ??= e.value?.trim() || undefined;
      continue;
    }
    if (INPUT(e.role) && e.value?.trim()) filled.add(nameOf({ ...e, label: ownLabel(e) }));
    // Typed text is input, not something the page says.
    if (INPUT(e.role) || inside(e, (at) => INPUT(at.role))) continue;
    const text = textOf(e);
    if (!text) continue;
    if (HEADING.test(e.role)) headings.push(text);
    texts.add(text);
  }
  const item = (token: string) => {
    const e = raw.find((other) => other.token === token);
    const label = e && ownLabel(e);
    const alike = raw.filter((other) => e && other.role === e.role && ownLabel(other) === label);
    let row: string | undefined;
    let at = e?.parentIndex === undefined ? undefined : byIndex.get(e.parentIndex);
    // The nearest container that says something and holds no other button of this name.
    while (alike.length > 1 && at) {
      const box = at;
      const holds = (other: RawElement) => inside(other, (up) => up === box);
      if (alike.filter(holds).length > 1) break;
      row = raw
        .filter((other) => STATIC.test(other.role) && holds(other))
        .map(textOf)
        .find(Boolean);
      if (row) break;
      at = at.parentIndex === undefined ? undefined : byIndex.get(at.parentIndex);
    }
    return { count: alike.length, ...(row ? { row } : {}) };
  };
  // Which button a form's return key presses is not in the tree, so each command button in the
  // nearest container around the field counts. One Buy per row of a list is no form's button.
  const submits = (app: string, token: string) => {
    const field = raw.find((e) => e.token === token);
    const commands = raw.flatMap((e) => {
      const { token: id } = e;
      return id && kindOf(app, e.role, ownLabel(e)) === "once" && item(id).count === 1
        ? [{ e, id }]
        : [];
    });
    let at = field?.parentIndex === undefined ? undefined : byIndex.get(field.parentIndex);
    for (let i = 0; at && i < 64; i++) {
      const box = at;
      const own = commands.filter(({ e }) => inside(e, (up) => up === box));
      if (own.length) return own.map(({ id }) => id);
      at = at.parentIndex === undefined ? undefined : byIndex.get(at.parentIndex);
    }
    return [];
  };
  return { ...(url ? { url } : {}), title: window.title, headings, texts, filled, item, submits };
}

/** Another page, product or conversation: something that named the old one is gone. */
function movedOn(before: PageState, now: PageState) {
  if (before.url !== undefined && now.url !== undefined && before.url !== now.url) return true;
  if (before.headings.length) return before.headings.some((h) => !now.headings.includes(h));
  return before.url === undefined && before.title !== now.title;
}

const newTo = (before: Entry[], entry: Entry) =>
  !entry.cleared &&
  !before.some(
    (old) =>
      old.what === entry.what &&
      (old.field === undefined || entry.field === undefined || old.field === entry.field),
  );

/** Whether the page had put the field back to how it starts, by itself, when this went into it. */
function startedAfresh(before: Entry[], since: Entry[], entry: Entry, sent: Sent) {
  const here = (other: Entry) => other.field !== undefined && other.field === entry.field;
  if (entry.field === undefined || entry.was === undefined) return false;
  if (since.some((other) => other.cleared && here(other))) return false;
  const own = before.filter(here);
  const starts = [EMPTY, own[0]?.was];
  if (!starts.includes(entry.was)) return false;
  if (own.some((other) => !other.cleared) || sent.page?.filled.has(entry.field)) return true;
  // An empty field of a form that return may not have sent at all: it is still being filled in.
  return sent.byReturn === true;
}

/**
 * Whether pressing again is a new action, going by the page and what was entered since.
 * `entering` goes in with this very step. `first` is the earliest press of the same button.
 */
function mayRepeat(
  log: OnceLog,
  sent: Sent,
  now: PageState | undefined,
  first: Sent = sent,
  entering?: Entry,
) {
  const inApp = (entry: Entry) => entry.app === sent.app;
  const earlier = log.writes.slice(0, sent.writes).filter(inApp);
  const since = [...log.writes.slice(sent.writes), ...(entering ? [entering] : [])].filter(inApp);
  const entered = since.filter((entry) => newTo(earlier, entry));
  const before = sent.page;
  const added = before && now ? [...now.texts].filter((text) => !before.texts.has(text)) : [];
  if (sent.kind === "queue" && entered.length) return true;
  if (!(sent.byReturn && added.some((text) => ACCEPTED.test(text)))) {
    if (entered.some((entry) => startedAfresh(earlier, since, entry, sent))) return true;
    // A choice made after a return that nothing on the page answered: still filling it in.
    if (sent.byReturn && entered.some((entry) => entry.field === undefined)) return true;
  } else if (
    entered.some(
      (entry) =>
        earlier.length && startedAfresh(earlier, since, entry, { ...sent, byReturn: false }),
    )
  )
    return true;
  // Nothing to compare: no evidence that it did not go through.
  if (!before || !now) return false;
  if (movedOn(before, now)) return true;
  if (sent.kind === "queue")
    return added.length > 0 || [...before.texts].some((text) => !now.texts.has(text));
  if (added.some((text) => REJECTED.test(text))) return true;
  // The error an earlier press got still stands, and something was changed because of it.
  return (
    entered.length > 0 &&
    !!first.page &&
    [...now.texts].some((text) => REJECTED.test(text) && !first.page?.texts.has(text))
  );
}

const deliveredOnce = (sent: Sent, before = false) =>
  new ComputerError(
    "unsupported",
    before
      ? "already_delivered_again"
      : sent.byClick
        ? "maybe_pressed_by_click"
        : sent.byReturn
          ? "maybe_sent_by_return"
          : "already_delivered_once",
    undefined,
    undefined,
    undefined,
    { delivered: "no", retry: "unsafe" },
  );

/** It went out for an earlier message: the person can have it sent once more. */
const sentEarlier = (sent: Sent, blocking: Sent[], now: PageState | undefined) => {
  const same = blocking.filter((other) => other.role === sent.role && other.label === sent.label);
  const before = same[0]?.page;
  const shown =
    before &&
    [...(now?.texts ?? [])].find(
      (text) => !before.texts.has(text) && ACCEPTED.test(text) && !REJECTED.test(text),
    );
  const times = new Set(same.map((other) => other.id)).size;
  const unsure = same.some((other) => other.unsure || other.byReturn || other.byClick);
  return new ComputerError(
    "unsupported",
    sent.byClick
      ? "maybe_pressed_earlier_by_click"
      : sent.byReturn
        ? "maybe_sent_earlier_by_return"
        : "sent_earlier",
    undefined,
    undefined,
    {
      sentBefore: {
        id: sent.id ?? "",
        name: sent.label.slice(0, 100),
        times,
        ...(unsure ? { unsure } : {}),
        ...(shown ? { shown: shown.slice(0, 100) } : {}),
      },
    },
    { delivered: "no", retry: "unsafe" },
  );
};
/** Refuses unless the newest of these earlier presses is the one the person allowed again. */
function assertAllowed(
  call: Call,
  blocking: Sent[],
  again: string | undefined,
  page: PageState | undefined,
) {
  const now = blocking.find((sent) => sent.runId === call.scope.runId);
  if (now)
    throw deliveredOnce(
      now,
      blocking.some(
        (sent) =>
          sent.runId !== now.runId &&
          sent.role === now.role &&
          sent.label === now.label &&
          !now.byClick,
      ),
    );
  const newest = blocking.at(-1);
  if (newest && (again === undefined || newest.id !== again))
    throw sentEarlier(newest, blocking, page);
}

export interface Button {
  token: string;
  facts: ElementFacts;
}
/** What the press is noted as, if it goes out; undefined for a button that is not guarded. */
type Pending = Sent | undefined;

/** Without the read behind it, which would otherwise be kept as long as the run. */
const stateOf = ({ item: _item, submits: _submits, ...state }: PageRead): PageState => state;

/** What a press of this button is noted as, and the earlier presses that hold it back. */
function judge(
  ctx: ServiceContext,
  call: Call,
  app: string,
  button: Button,
  page: PageRead | undefined,
  entering: Entry | undefined,
): { pending: Sent; blocking: Sent[] } | undefined {
  const { facts, token } = button;
  const label = facts.label?.trim() ?? "";
  const kind = kindOf(app, facts.role, label);
  if (!kind) return undefined;
  const log = logOf(ctx, call);
  const key = identityKey(facts);
  const item = page?.item(token) ?? { count: 0 };
  let first: Sent | undefined;
  const blocking: Sent[] = [];
  for (const sent of log.sent) {
    if (sent.app !== app || sent.role !== facts.role || sent.label !== label) continue;
    // The only button of its name is that button, wherever a banner pushed it. Of several, the row
    // says which one it is: a list closes up when a row goes, and the place then lies.
    const same =
      (sent.item.count === 1 && item.count === 1) ||
      (sent.item.row !== undefined && item.row !== undefined
        ? sent.item.row === item.row
        : sent.key === key);
    if (!same) continue;
    first ??= sent;
    if (!mayRepeat(log, sent, page, first, entering)) blocking.push(sent);
  }
  const pending = {
    app,
    role: facts.role,
    label,
    ...(key ? { key } : {}),
    item,
    ...(page ? { page: stateOf(page) } : {}),
    kind,
    writes: log.writes.length,
  };
  return { pending, blocking };
}

/** Refuses a second press of a guarded button; otherwise says what to note once it went out. */
export function assertOnce(
  ctx: ServiceContext,
  call: Call,
  app: string,
  button: Button,
  page: PageRead | undefined,
  entering?: Entry,
  again?: string,
): Pending {
  const judged = judge(ctx, call, app, button, page, entering);
  if (!judged) return undefined;
  assertAllowed(call, judged.blocking, again, page);
  return judged.pending;
}

/** The driver sent no key: the element never took the keyboard, and it may have clicked it. */
const KEYS_HELD = "keys_held_element_maybe_clicked";

/**
 * For a key that presses nothing itself (tab, ctrl+end, ctrl+s) but names a guarded button. On
 * Windows the driver may click it to give it the keyboard, so what to note is kept ready for that
 * case. Once that has happened, another such key could click it again and is held back as well;
 * in front, where the driver clicks, so is one for a button that was really pressed. No card asks
 * about it: it is no press the person could want again.
 */
export function assertClickOnce(
  ctx: ServiceContext,
  call: Call,
  app: string,
  button: Button,
  page: PageRead | undefined,
  inFront: boolean,
): Pending {
  const judged = judge(ctx, call, app, button, page, undefined);
  if (!judged) return undefined;
  const pressed = judged.blocking.filter((sent) => sent.byClick || inFront).at(-1);
  if (pressed) throw deliveredOnce(pressed);
  return { ...judged.pending, byClick: true };
}

/** The press went out, or may have. */
function noteOnce(ctx: ServiceContext, call: Call, pending: Sent, id: string) {
  const log = logOf(ctx, call);
  // What was typed in the same step went out with it, so it is no reason to send again.
  log.sent.push({ ...pending, id, runId: call.scope.runId, writes: log.writes.length });
  if (log.sent.length > KEPT) log.sent.shift();
}

/** Space five times on "Send" is five messages. */
export function assertSinglePress(pending: Pending | Sent[], repeat: number | undefined) {
  if ((Array.isArray(pending) ? pending.length : pending) && (repeat ?? 1) > 1)
    throw notDelivered("unsupported", "press_only_once");
}

/** Runs the press and notes it unless it is certain that nothing reached the app. */
export async function pressOnce<T>(
  ctx: ServiceContext,
  call: Call,
  pending: Pending | Sent[],
  press: () => Promise<T>,
  /** All that can go out before the last key is text without a line break. */
  textFirst = false,
): Promise<T> {
  // `held`: the last key was, and its element may have been clicked. `none`: so was every key.
  const note = (held = false, none = false, unsure = false) => {
    const id = saltedHash(`${call.scope.runId}\0${++logOf(ctx, call).presses}`);
    for (const each of Array.isArray(pending) ? pending : [pending]) {
      if (!each) continue;
      // Return that never went out submitted nothing; only the element named can have been hit.
      if (each.byClick ? !held : each.byReturn && none) continue;
      const as = unsure ? { ...each, unsure } : each;
      noteOnce(ctx, call, none ? { ...as, byClick: true } : as, id);
    }
  };
  call.signal.throwIfAborted();
  try {
    const done = await press();
    note();
    return done;
  } catch (error) {
    const known = error instanceof ComputerError ? error : undefined;
    const delivered = known && (known.disposition ?? defaultDisposition(known.code)).delivered;
    // After text the detail has a prefix, see `keyAfterText`.
    const held = !!known?.detail?.endsWith(KEYS_HELD);
    // One step can be several calls: Return may be out, and the field gone, before the next key.
    const unsent = held
      ? delivered !== "yes" || textFirst
      : textFirst && keyNeverSent(known?.detail);
    if (delivered !== "no") note(held, unsent, delivered !== "yes");
    throw error;
  }
}

const nameOf = ({ role, label }: { role: string; label?: string }) =>
  saltedHash(`${role}\0${label?.trim() ?? ""}`);
const EMPTY = saltedHash("");

/**
 * One input as the log keeps it. `was` is what the field held before; undefined when unknown.
 * Without text it is a paste, a drop or a changed choice, which equals no earlier one.
 */
export function entryOf(
  ctx: ServiceContext,
  call: Call,
  app: string,
  window: WindowInfo,
  input: { facts?: ElementFacts; text?: string; was?: string; cleared?: boolean },
): Entry {
  const { facts, text, was } = input;
  const cleared = input.cleared || text === "";
  let field: string | undefined;
  if (facts && INPUT(facts.role)) {
    // The label names it while messages above a chat box come and go. Of several alike, the place.
    const name = nameOf(facts);
    const alike = [...(ctx.elements.get(windowKey(window))?.facts.values() ?? [])].filter(
      (other) => INPUT(other.role) && nameOf(other) === name && !inToolbar(other),
    );
    const key = alike.length > 1 ? identityKey(facts) : undefined;
    field = key ? saltedHash(key) : name;
  }
  return {
    app,
    what: text === undefined ? `#${logOf(ctx, call).writes.length}` : saltedHash(text),
    ...(field ? { field } : {}),
    ...(was !== undefined ? { was: saltedHash(was.trim()) } : {}),
    ...(cleared ? { cleared } : {}),
  };
}

export function noteEntered(ctx: ServiceContext, call: Call, entry: Entry) {
  const log = logOf(ctx, call);
  log.writes.push(entry);
  if (log.writes.length <= ENTRIES) return;
  const dropped = log.writes.splice(0, ENTRIES / 4).length;
  for (const sent of log.sent) sent.writes = Math.max(0, sent.writes - dropped);
}

export const hasSent = (ctx: ServiceContext, call: Call, app: string) =>
  !!ctx.once?.get(ownerOf(call))?.sent.some((sent) => sent.app === app);

const SEARCH = /search|\bfind\b|\bfilter\b|搜索|搜尋|查找|查询|查詢|筛选|篩選/i;
const inToolbar = (facts: ElementFacts) =>
  !!facts.chain?.some((up) => TOOLBAR.test(up.split("\0", 1)[0] ?? ""));

/** A search field or the address bar: return there looks something up, it sends nothing. */
export const looksUp = (facts: ElementFacts) =>
  SEARCH.test(facts.role) || SEARCH.test(facts.label ?? "") || inToolbar(facts);

/**
 * Whether return in this field may submit its form. In a box of several lines it is a line break
 * unless a command key is held; in a combo box it takes the suggestion.
 */
export function returnSubmits(app: string, facts: ElementFacts, chord: boolean) {
  if (LOCAL_APPS.has(app.toLowerCase()) || !INPUT(facts.role) || looksUp(facts)) return false;
  if (/combo/i.test(facts.role)) return false;
  if (chord) return true;
  // Windows and Linux name both kinds of box alike, so there the height has to tell.
  const lines = /area|multi|document/i.test(facts.role);
  return !lines && (facts.role === "AXTextField" || (facts.frame?.height ?? 0) <= ONE_LINE);
}

/**
 * Return in a field of a form presses the form's button without anyone seeing it. What to note for
 * the buttons it may have pressed; refuses when one of them already went out.
 */
export function assertReturnOnce(
  ctx: ServiceContext,
  call: Call,
  app: string,
  window: WindowInfo,
  field: Button,
  page: PageRead | undefined,
  entering?: Entry,
  again?: string,
): Sent[] {
  const shown = ctx.elements.get(windowKey(window))?.facts;
  return (page?.submits(app, field.token) ?? []).flatMap((token) => {
    const facts = shown?.get(token);
    const sent = facts && assertOnce(ctx, call, app, { token, facts }, page, entering, again);
    return sent ? [{ ...sent, byReturn: true }] : [];
  });
}

/** The smallest pressable element at a point of the window's newest read. */
export function buttonAt(ctx: ServiceContext, window: WindowInfo, at: Point): Button | undefined {
  let best: (Button & { area: number }) | undefined;
  for (const [token, facts] of ctx.elements.get(windowKey(window))?.facts ?? []) {
    const f = facts.frame;
    if (!f || !PRESSABLE.test(facts.role)) continue;
    if (at.x < f.x || at.y < f.y || at.x >= f.x + f.width || at.y >= f.y + f.height) continue;
    const area = f.width * f.height;
    if (!best || area < best.area) best = { token, facts, area };
  }
  return best;
}

/** Whether a button of this name is one that goes out once. */
export const guarded = (app: string, button: Button | undefined) =>
  !!button && kindOf(app, button.facts.role, button.facts.label) !== undefined;

const FORM_EN =
  /^(?:sign up|register|apply|save(?: (?:changes|and continue))?|log ?in|sign in|next|continue|create account)$/i;
const FORM_ZH =
  /^(?:立即|确认|確認)?(?:注册|註冊|报名|報名|保存|儲存|登录|登入|下一步|继续|繼續|创建账号|建立帳號)$/;

/** Whether the button hands a form over, also one that may be pressed any number of times. */
export function sendsForm(app: string, { facts }: Button) {
  if (kindOf(app, facts.role, facts.label) === "once") return true;
  return (
    PRESSABLE.test(facts.role) &&
    !LOCAL_APPS.has(app.toLowerCase()) &&
    commands(facts.label).some((part) => FORM_EN.test(part) || FORM_ZH.test(part))
  );
}

/** The element holding the keyboard, by its place in the window's newest read. */
export async function focusedElement(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const focus = await (ctx.driver.focusedValue
    ? ctx.driver.focusedValue(window, call.signal)
    : (ctx.driver.focusedInput?.(window.pid, call.signal) ?? Promise.resolve(null))
  ).catch(() => null);
  call.signal.throwIfAborted();
  const facts = ctx.elements.get(windowKey(window))?.facts ?? new Map<string, ElementFacts>();
  const found = focus && [...facts].find(([, f]) => f.frame && near(f.frame, focus.frame));
  return {
    role: focus?.role,
    value: (focus as { value?: string } | null)?.value,
    ...(found ? { element: { token: found[0], facts: found[1] } satisfies Button } : {}),
  };
}

/** Return in a field of a page whose guarded button already went out submits it again. */
export function assertPageOnce(
  ctx: ServiceContext,
  call: Call,
  app: string,
  page: PageState | undefined,
  entering?: Entry,
  again?: string,
) {
  const log = logOf(ctx, call);
  const blocking = log.sent.filter(
    (sent) =>
      sent.app === app && sent.kind === "once" && !mayRepeat(log, sent, page, sent, entering),
  );
  assertAllowed(call, blocking, again, page);
}
