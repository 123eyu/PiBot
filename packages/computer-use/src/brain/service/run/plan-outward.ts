import type { ComputerInput } from "@pibot/brain/kit";
import { buttonAction } from "@pibot/computer-use-contract/full";
import { BROWSERS } from "./instant-step.ts";
import { looksUp } from "./plan-unsaved.ts";

// The names models use for the keys judged here; the host normalises the full set on its own.
const KEYS: Readonly<Record<string, string>> = {
  command: "cmd",
  meta: "cmd",
  "⌘": "cmd",
  control: "ctrl",
  "⌃": "ctrl",
  return: "enter",
  "↩": "enter",
  delete: "del",
  "⌫": "backspace",
  " ": "space",
};
export const normalizedKeys = (combo: readonly string[]) =>
  combo.map((key) => KEYS[key.toLowerCase()] ?? key.toLowerCase());

const MENU_KEYS = new Set(["s", "n", "o", "f", "p"]);
/**
 * Save, new, open, find or print with Command: the app's menu takes it, whatever field has the
 * keyboard. Only macOS: elsewhere the field is what shows that no password box gets the keys.
 */
export function isMenuShortcut(
  platform: string,
  step: { combo?: readonly string[]; text?: string },
): boolean {
  const keys = normalizedKeys(step.combo ?? []);
  const plain = keys.filter((key) => key !== "cmd" && key !== "shift");
  return (
    platform === "darwin" &&
    step.text === undefined &&
    keys.includes("cmd") &&
    plain.length === 1 &&
    MENU_KEYS.has(plain[0] as string)
  );
}

/** Save or Save as: Ctrl+S, on macOS Cmd+S, with or without Shift. */
export function isSaveShortcut(platform: string, input: ComputerInput): boolean {
  if (input.tool !== "keys" || input.args.text !== undefined) return false;
  const keys = normalizedKeys(input.args.combo ?? []).filter((key) => key !== "shift");
  return (
    keys.length === 2 && keys[0] === (platform === "darwin" ? "cmd" : "ctrl") && keys[1] === "s"
  );
}

/** Exactly the shortcut that saves the open document. In a browser it would save the page. */
export const savesByKeys = (platform: string, appId: string, input: ComputerInput) =>
  isSaveShortcut(platform, input) &&
  input.tool === "keys" &&
  !input.args.combo?.some((key) => /^(?:shift|⇧)$/i.test(key)) &&
  !BROWSERS.test(appId);

/** What a plan step is about to do, as known when it runs. */
export interface OutwardFacts {
  /** Stable app id (bundle id, executable name, desktop entry). */
  appId: string;
  /** The target sits in a web page, whatever the app. */
  web: boolean;
  /** An earlier step of this plan typed, set, selected or dropped something. */
  wrote: boolean;
  /** A field for a message, not a search, was filled in before. */
  composed?: boolean;
  /** Another Bot or somebody outside started the run: throwing unsaved work away counts too. */
  others?: boolean;
  step:
    | { kind: "press"; role: string; name?: string }
    | {
        kind: "keys";
        combo?: readonly string[];
        repeat?: number;
        text?: string;
        role?: string;
        name?: string;
      }
    | { kind: "menu"; path: readonly string[] }
    | { kind: "drag"; toName?: string };
}

// Apps where Enter and plain buttons only change the app's own document or view. Every other app
// is treated like a chat: Enter may send and a button nobody recognises may act.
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

export const isLocalApp = (appId: string) => LOCAL_APPS.has(appId.toLowerCase());

/** After one of the words below: a page about it, not the deed ("Upgrade notes", "充值记录"). */
const ABOUT_EN = "(?! +(?:notes?|guides?|history|details?|records?|logs?|rules|faqs?)\\b)";
const ABOUT_ZH =
  "(?!记录|紀錄|記錄|明细|明細|历史|歷史|详情|詳情|说明|說明|规则|規則|协议|協議|日志|日誌|指南|教程|提醒)";
// Paying by another name. In Chinese some of these also turn up across two other words: 手续费,
// 后续费用, 后续订单, 补充值班, 填充值, 存储值, 列出价格, 导出价目表.
const PAYS_EN = `(?:bid|renew|top[ -]?up|recharge)${ABOUT_EN}`;
const PAYS_ZH = `(?:抢购|搶購|秒杀|秒殺|(?<![补補填扩擴])充值|(?<!存)[储儲]值|(?<![手后後连連])(?:续费|續費)(?!用)|(?<![后後连連])(?:续订|續訂)|缴费|繳費|出[价價](?![格值位目])|竞拍|競拍|打赏|打賞)${ABOUT_ZH}`;
// An upgrade may cost money or be a free update, and the button says the same for both.
const UPGRADE_EN = `upgrade${ABOUT_EN}`;
const UPGRADE_ZH = `(?:升级|升級)(?!包(?![月年季周週]))${ABOUT_ZH}`;
// Command words. The Chinese ones include what macOS itself shows, read from the localized names
// of Finder, Mail, Notes, Calendar, Photos, Disk Utility and Messages: Mail says 轉寄 and 傳送 in
// Traditional Chinese, and "Erase" is 抹掉, 清除 or 擦除 depending on the app.
const WORDS_EN = `${PAYS_EN}|${UPGRADE_EN}|send|submit|post|publish|share|unshare|reply|forward|redirect|buy|purchase|order|pay|check ?out|subscribe|donate|transfer|confirm|approve|reject|decline|accept|agree|sign|book|reserve|apply|register|sign ?up|invite|join|call|delete|remove|trash|bin|erase|empty|clear|discard|don['’]?t save|replace|overwrite|merge|archive|junk|spam|restore|revert|reset|revoke|partition|burn|cancel (?:order|subscription|plan)|stop sharing|log ?out|sign ?out|unsubscribe|install|uninstall|save and|done|ok|yes|continue|proceed|next|finish`;
const OUTWARD_EN = new RegExp(`\\b(?:${WORDS_EN})\\b`, "i");
const OUTWARD_ZH = new RegExp(
  `${PAYS_ZH}|${UPGRADE_ZH}|发送|傳送|送出|寄出|发出|發送|发布|發佈|發布|发表|發表|提交|遞交|分享|共享|回复|回覆|回應|转发|轉發|转寄|轉寄|代转|代轉|购买|購買|买单|下单|下單|订购|訂購|付款|支付|结算|結帳|结账|訂閱|订阅|捐|转账|轉帳|确认|確認|确定|確定|批准|核准|同意|拒绝|拒絕|接受|签署|簽署|预订|預訂|预约|預約|申请|申請|注册|註冊|报名|報名|邀请|邀請|加入|呼叫|拨打|撥打|删除|刪除|移除|废纸篓|廢紙簍|垃圾桶|回收站|資源回收筒|垃圾邮件|垃圾郵件|抹掉|擦除|清除|清空|清倒|丢弃|丟棄|捨棄|放弃更改|不保存|不儲存|替换|取代|替換|覆盖|覆蓋|合并|合併|归档|封存|恢复|回復|还原|還原|复原|分区|分割|刻录|燒錄|重置|重設|撤销|撤銷|退订|取消订阅|取消訂閱|停止共享|注销|登出|退出登录|安装|安裝|卸载|解除安裝|完成|继续|繼續|下一步|是$`,
);
/** Something that is nothing but a command, for elements that usually show the person's own text. */
const COMMAND_ONLY = new RegExp(
  `^(?:${WORDS_EN})(?: (?:now|all|it|message|order|mail|email|event|note|item|items|file|files))?$`,
  "i",
);

// Buttons that only move around, known well enough to press after a write.
const HARMLESS =
  /^(?:back|go back|close|cancel|search|find|clear search|show (?:more|less)|more|expand|collapse|refresh|reload|zoom in|zoom out|返回|后退|关闭|取消|搜索|查找|展开|收起|更多|刷新|放大|缩小)$/i;

const BUTTON = /button|^split/i;
// Page text and list entries; a page can also make these act like buttons.
const CONTENT = /static ?text|^text$|label|cell|row|list ?item|data ?item|group|heading|image/i;
const FIELD = /text ?(?:field|area|box)|search ?field|^edit$|entry/i;
const CHOICE = /check ?box|radio|pop ?up|combo|tab|switch|toggle|disclosure|menubutton/i;

/** Every language part of a bilingual label is checked: "返回 Back" is harmless, "确定 Back" not. */
const spaced = (name: string) =>
  name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    // "Not shared" states, it does not act; neither does going to look at the Trash.
    .replace(/\bnot shared\b|未共享|^(?:go to|前往).*/gi, "");
const outwardName = (name: string) =>
  !!buttonAction(name) || OUTWARD_EN.test(spaced(name)) || OUTWARD_ZH.test(spaced(name));
/** Text the person or a page wrote ("buy milk") is no command unless it is nothing else. */
const commandOnly = (name: string) => {
  const text = spaced(name).trim();
  return COMMAND_ONLY.test(text) || (text.length <= 6 && OUTWARD_ZH.test(text));
};
/**
 * Words that throw away what was not saved. Only the clear ones: "Restore" brings something back,
 * and Cancel only leaves a question.
 */
const LOSES =
  /\b(?:don['’]?t|do not) save\b|\bdiscard\b|\brevert\b|\bwithout saving\b|\b(?:abandon|throw away|lose|drop) (?:\w+ ){0,3}(?:changes|edits|draft|work)\b|不(?:要)?(?:保存|儲存|储存|存储|存儲)|放弃|放棄|捨棄|舍弃|丢弃|丟棄|撤[销銷](?:所有|全部)?的?(?:更改|修改|变更|變更)/i;
/** The same word goes back to the saved version, gives a window its size back or undoes one step. */
const GOES_BACK = /还原|還原|复原|復原/;
/** A menu that undoes or sizes windows; File › 还原 goes back to the saved version. */
const OTHER_MENU = /^(?:edit|window|system|编辑|編輯|窗口|視窗|视窗|系统|系統)$/i;

/** Whether a step throws unsaved work away; "look" when only its place in the window tells. */
export function losesWork({ step }: OutwardFacts): "yes" | "look" | undefined {
  if (step.kind === "drag") return undefined;
  if (step.kind === "menu") {
    if (step.path.some((title) => LOSES.test(spaced(title)))) return "yes";
    return !OTHER_MENU.test(step.path[0]?.trim() ?? "") &&
      step.path.some((title) => GOES_BACK.test(title))
      ? "yes"
      : undefined;
  }
  const role = step.role ?? "";
  const name = spaced(step.name ?? "").trim();
  if (step.kind === "keys") {
    const keys = normalizedKeys(step.combo ?? []);
    if (!BUTTON.test(role) || !(keys.includes("enter") || keys.includes("space"))) return undefined;
  }
  // A box to tick only says what will happen, and a longer text in a page or list is no command.
  if (CHOICE.test(role) || FIELD.test(role) || (CONTENT.test(role) && name.length > 24))
    return undefined;
  return LOSES.test(name) ? "yes" : GOES_BACK.test(name) ? "look" : undefined;
}

/** The window's own button in English; anywhere else "Restore" brings something back. */
export const mayBeWindowButton = ({ step }: OutwardFacts) =>
  step.kind === "press" && /^restore(?: down)?$/i.test(step.name?.trim() ?? "");

const MINIMISE = /^(?:minimi[sz]e|最小化)/i;
const REDOES = /^(?:redo|重做|取消(?:还原|還原|复原|復原))/i;
const TRASH =
  /^(?:trash|recycle bin|bin|废纸篓|廢紙簍|回收站|资源回收筒|資源回收筒|垃圾桶)(?=$|\W)/i;
/**
 * What 还原 on this control does, from the window it is in: "window" beside the button that
 * minimises, "other" beside Redo and for a file in the Trash. Anything not clearly one of these
 * goes back to the saved version. A page can imitate the window's own buttons, so it never counts.
 */
export function goesBackTo(
  { appId, step }: OutwardFacts,
  view: {
    window: { title: string };
    elements: readonly { role: string; name?: string | undefined; depth: number }[];
  },
  web: (index: number) => boolean,
): "window" | "other" | "saved" {
  if (step.kind !== "press" && step.kind !== "keys") return "saved";
  const { elements } = view;
  const places = elements.flatMap((e, at) => {
    if (e.role !== step.role || (e.name ?? "").trim() !== (step.name ?? "").trim()) return [];
    if (web(at)) return ["saved" as const];
    const beside: string[] = [];
    for (const way of [-1, 1])
      for (let i = at + way; elements[i] && (elements[i]?.depth ?? 0) >= e.depth; i += way)
        if (elements[i]?.depth === e.depth) beside.push(elements[i]?.name?.trim() ?? "");
    if (beside.some((name) => MINIMISE.test(name))) return ["window" as const];
    if (beside.some((name) => REDOES.test(name))) return ["other" as const];
    return [
      FILES.test(appId) && TRASH.test(view.window.title.trim())
        ? ("other" as const)
        : ("saved" as const),
    ];
  });
  const [first = "saved"] = places;
  return places.every((place) => place === first) ? first : "saved";
}
const harmlessName = (name: string) =>
  HARMLESS.test(name) ||
  (/\s/.test(name) && name.split(/\s+(?=[A-Za-z])/, 2).every((part) => HARMLESS.test(part)));

/** An extra modifier can turn an edit into an app-specific send command. */
function unknownShortcut(keys: string[], platform?: string): boolean {
  if (!keys.length) return false;
  const move = /^(?:tab|esc|escape|(?:arrow)?(?:up|down|left|right)|pageup|pagedown|home|end)$/;
  // With any modifier these still only move the cursor, the selection or the page.
  if (keys.every((key) => move.test(key) || /^(?:cmd|ctrl|shift|alt|option|fn)$/.test(key)))
    return !keys.some((key) => move.test(key));
  if (keys.length === 1 && /^(?:enter|space|del|backspace)$/.test(keys[0] ?? "")) return false;
  if (keys.some((key) => /\+/.test(key))) return true;
  const primary = platform === "darwin" ? "cmd" : "ctrl";
  const at = keys.indexOf(primary);
  if (at < 0) return true;
  const rest = keys.toSpliced(at, 1).sort().join("+");
  if (platform === "darwin" && /^[[\]]\+shift$/.test(rest)) return false;
  return !/^(?:[acflnopstvxz]|shift\+[vz])$/.test(rest);
}

// The desktop entry suffix is optional. Some drivers return only the process name.
const MESSAGING = new Set([
  "com.tencent.xinwechat",
  "com.tencent.wechat",
  "wechat",
  "weixin",
  "微信",
  "com.tencent.wework",
  "com.tencent.weworkmac",
  "wxwork",
  "企业微信",
  "wecom",
  "com.tencent.qq",
  "com.qq.qq",
  "qq",
  "com.alibaba.dingtalkmac",
  "dingtalk",
  "钉钉",
  "com.electron.lark",
  "com.bytedance.lark",
  "com.bytedance.feishu",
  "飞书",
  "lark",
  "feishu",
  "com.apple.mobilesms",
  "messages",
  "信息",
  "ru.keepcoder.telegram",
  "org.telegram.desktop",
  "com.tdesktop.telegram",
  "telegram-desktop",
  "telegram desktop",
  "telegram",
  "org.whispersystems.signal-desktop",
  "signal-desktop",
  "signal",
  "net.whatsapp.whatsapp",
  "whatsapp",
  "com.tinyspeck.slackmacgap",
  "com.slack.slack",
  "slack",
  "com.microsoft.teams2",
  "com.microsoft.teams",
  "microsoft teams",
  "ms-teams",
  "msteams",
  "teams",
  "com.hnc.discord",
  "com.discordapp.discord",
  "discord",
  "com.apple.mail",
  "mail",
  "邮件",
  "com.microsoft.outlook",
  "microsoft outlook",
  "outlook",
  "olk",
  "org.mozilla.thunderbird",
  "net.thunderbird.thunderbird",
  "thunderbird",
]);
export function messagingApp(appId: string): boolean {
  const id = appId.toLowerCase();
  return MESSAGING.has(id) || MESSAGING.has(id.replace(/\.(?:desktop|exe)$/, ""));
}

const MAIL =
  /^(?:com\.apple\.mail|mail|邮件|com\.microsoft\.outlook|microsoft outlook|outlook|olk|(?:org\.mozilla\.|net\.thunderbird\.)?thunderbird)(?:\.(?:desktop|exe))?$/i;
const MAIL_TEXT = /text ?area|multi[ -]?line|web ?area|^document$|^text$/i;
/** Answering there opens a draft with a Send of its own; in a chat app the same word may send. */
export const mailApp = (appId: string) => MAIL.test(appId);
/** The whole name only: "Reply and archive" or "Send again" may send at once. */
const OPENS_DRAFT =
  /^(?:reply(?: (?:to )?all| to sender(?: only)?)?|forward(?: as attachment)?|new (?:message|mail|e-?mail)|(?:全部)?(?:回复|回覆)|(?:回复|回覆)(?:全部|所有人)|转发|轉發|轉寄|作为附件转发|(?:新建|新)(?:邮件|郵件)|写(?:新)?邮件)$/i;
/** Whether a step in a mail program only opens a draft, going by its name or its shortcut. */
export function opensDraft({ appId, step }: OutwardFacts, platform?: string): boolean {
  if (!mailApp(appId) || step.kind === "drag") return false;
  if (step.kind === "keys") {
    if (step.text !== undefined) return false;
    const keys = normalizedKeys(step.combo ?? []);
    const at = keys.indexOf(platform === "darwin" ? "cmd" : "ctrl");
    return at >= 0 && /^(?:r|r\+shift|f\+shift)$/.test(keys.toSpliced(at, 1).sort().join("+"));
  }
  const name = (step.kind === "menu" ? step.path.at(-1) : step.name) ?? "";
  return OPENS_DRAFT.test(
    name
      .replace(/\s*(?:…|\.{3}|[(（](?:\p{L}|(?:ctrl|cmd|command|⌘|⇧|⌃)[^)）]*)[)）])\s*$/iu, "")
      .trim(),
  );
}

/**
 * A line break in the text of a mail sends nothing; Enter with another key may. Thunderbird has
 * chats as well, where it does.
 */
export const breaksMailLine = (appId: string, step: OutwardFacts["step"], role = "") =>
  step.kind === "keys" &&
  mailApp(appId) &&
  !/thunderbird/i.test(appId) &&
  MAIL_TEXT.test(role) &&
  normalizedKeys(step.combo ?? []).every((key) => key === "enter");

/** The id to judge an app by: some platforms only tell a chat app by its name. */
export const outwardId = (app: { id: string; name: string }) =>
  !messagingApp(app.id) && messagingApp(app.name) ? app.name : app.id;

/** A place inside these may be a control of its own that has no name. */
const AREA = /group|web ?area|window|scroll|split|pane|toolbar|image|layout|^document$|custom/i;
export const addressField = (name = "") => ADDRESS_FIELD.test(name);
export const messageField = (role: string, name = "") =>
  !searchField(role, name) && (MULTILINE.test(role) || MESSAGE.test(spaced(name)));
const MESSAGE = /\b(?:message|reply|comment)\b|消息|回复|回覆|评论|評論/i;
const MULTILINE = /text ?area|multi[ -]?line|^document$|^text$/i;
const SEARCH = /\b(?:search|find)\b|搜索|搜尋|查找/i;
export const searchField = (role: string, name = "") =>
  /search ?(?:field|box|entry)|^search$/i.test(role) ||
  (!BUTTON.test(role) && SEARCH.test(spaced(name)));

const SCHEDULE = /^schedule\b(?!.*\b(?:meeting|event|call)\b)|^(?:定时|定時|排程|編排|排定)/i;
const LATER =
  /\d{1,2}[:.]\d{2}|\d\s?(?:am|pm|点|點|时|時)|\b(?:tonight|tomorrow|later)\b|今晚|明天|明早|明日|稍后|稍後/i;
const NO_MESSAGE = /remind|snooze|read later|提醒|稍[后後](?:阅读|閱讀)/i;
/** "Schedule", or a time picked from a menu: the message then goes out without the person. */
export const sendsLater = (role: string, name: string) =>
  /menu ?item/i.test(role)
    ? SCHEDULE.test(name) || (LATER.test(name) && !NO_MESSAGE.test(name))
    : BUTTON.test(role) && SCHEDULE.test(name);

/** Buttons that send what was written. Opening an editor or a share panel is not that. */
const SENDS_NOW =
  /\b(?:send|post|publish|tweet)\b(?! (?:to back|backwards?|to desktop|to pdf|feedback|code)\b)|发送(?!到(?:背|后|後|底|桌面)|反馈|验证码)|發送|傳送|送出|寄出|发布|發布|發佈|发表|發表|发帖|發帖/i;
const SENDS_WRITTEN = /\b(?:reply|comment)\b|回复|回覆|评论|評論/i;
/** These open a panel or go one page on, unless a message is filled in. */
const SENDS_COMPOSED = /\b(?:share|forward|repost|retweet)\b|分享|转发|轉發/i;
const OPENS_EDITOR =
  /^(?:new|create|add|write|start|schedule)\b|^(?:新建|新增|添加|写|寫|创建|建立)/i;
/** The same first words after which the browser tool takes nothing for sending. */
const SENDS_NOTHING =
  /^(?:cancel|close|discard|delete|remove|edit|hide|report|view|show|load|more|open|save|copy|pin|see|read)\b|^(?:取消|关闭|删除|编辑|隐藏|举报|查看|展开|收起|更多|保存|复制)/i;
/** A field whose Enter sends what it holds. */
const COMPOSER =
  /\b(?:message|reply|comment|tweet|chat)\b|what's happening|消息|訊息|回复|回覆|评论|評論|私信|留言|弹幕|说点什么|有什么新鲜事/i;
export const composerField = (role: string, name = "") =>
  !searchField(role, name) && COMPOSER.test(spaced(name));
/** Chat and mail services in the title of a browser window. */
const WEB_MESSENGER =
  /\b(?:gmail|outlook|whatsapp|telegram|messenger|slack|discord|microsoft teams|proton ?mail|yahoo mail|google chat|wechat|dingtalk|feishu|lark)\b|微信|企业微信|钉钉|飞书|QQ ?邮箱|网易邮箱|(?:163|126) ?(?:网易)?(?:免费)?邮/i;
export const webMessenger = (appId: string, title: string) =>
  BROWSERS.test(appId) && WEB_MESSENGER.test(title);

/**
 * Outside chat and mail apps, what sends in the person's own task. A line break in a document, a
 * search and a form are ordinary work and ask nothing.
 */
function sendsElsewhere({ appId, step, wrote, composed }: OutwardFacts): boolean {
  const sends = (label: string) => {
    const name = spaced(label).trim();
    if (SENDS_NOTHING.test(name) || (!composed && OPENS_EDITOR.test(name))) return false;
    return (
      SENDS_NOW.test(name) ||
      (((wrote && BROWSERS.test(appId)) || !!composed) && SENDS_WRITTEN.test(name)) ||
      (!!composed && (SENDS_COMPOSED.test(name) || buttonAction(name) === "send"))
    );
  };
  const press = (role: string, name: string) => {
    if (FIELD.test(role) || CHOICE.test(role)) return false;
    if (composed && sendsLater(role, name)) return true;
    if (BUTTON.test(role)) return /[\p{L}\p{N}]/u.test(name) ? sends(name) : !!composed;
    // The picture on a button, or its label with the shortcut behind it.
    if (!name) return !!composed && /image|img/i.test(role);
    const label = name.replace(/\s*[(（][^)）]*[)）]\s*$/, "");
    return label.length <= 12 && commandOnly(label) && sends(label);
  };
  if (step.kind === "press") return press(step.role, step.name?.trim() ?? "");
  if (step.kind === "menu") return sends(step.path.at(-1) ?? "");
  if (step.kind === "drag") return false;
  const role = step.role ?? "";
  const name = step.name?.trim() ?? "";
  const keys = normalizedKeys(step.combo ?? []);
  if (!keys.includes("tab") && (searchField(role, name) || ADDRESS_FIELD.test(name))) return false;
  const enter = keys.includes("enter") || /[\r\n]/.test(step.text ?? "");
  const goes = enter || keys.includes("space") || keys.includes("spacebar");
  if (BUTTON.test(role)) return goes && press(role, name);
  if (isLocalApp(appId)) return false;
  // Where the keys are is not known, and a message is filled in: it may be its button.
  if (!role && !name) return goes && !!composed;
  return (
    enter &&
    (COMPOSER.test(spaced(name)) || (!!composed && (keys.includes("cmd") || keys.includes("ctrl"))))
  );
}

/** A request can prepare a message, but it cannot authorise sending one. */
export function ownOutward(facts: OutwardFacts, platform?: string): boolean {
  const { step, wrote } = facts;
  if (!messagingApp(facts.appId)) return sendsElsewhere(facts);
  const sends = (label: string) =>
    deedOf(facts, label) === "send" || kindsOf(spaced(label)).includes("send");
  const press = (role: string, name: string) =>
    (wrote &&
      (!/[\p{L}\p{N}]/u.test(name) ||
        AREA.test(role) ||
        (BUTTON.test(role) && !harmlessName(name)))) ||
    sendsLater(role, name) ||
    (!FIELD.test(role) && sends(name));
  if (step.kind === "press") return press(step.role, step.name?.trim() ?? "");
  if (step.kind === "menu")
    return step.path.some((title) => sends(title) || SCHEDULE.test(title.trim()));
  if (step.kind === "drag") return sends(step.toName ?? "");
  const keys = normalizedKeys(step.combo ?? []);
  const role = step.role ?? "";
  const name = step.name?.trim() ?? "";
  // A send shortcut works from any field of the window, the search too.
  if (unknownShortcut(keys, platform)) return true;
  // Tab can move the next key away from the named field.
  if (!keys.includes("tab") && searchField(role, name)) return false;
  if (breaksMailLine(facts.appId, step, role)) return false;
  if (keys.includes("enter") || /[\r\n]/.test(step.text ?? "")) return true;
  return (keys.includes("space") || keys.includes("spacebar")) && press(role, name);
}

/**
 * Whether a step may reach outside or cannot be undone. Fails closed: outside the few local apps,
 * a button without a name, and after a write any button it does not know, count as outward.
 *
 * It cannot see what a page does behind an ordinary control: a checkbox, menu choice, drag or link
 * that saves or submits by itself, a field that sends on blur, or a misleading label.
 */
export function outward(facts: OutwardFacts, platform?: string): boolean {
  const { step } = facts;
  if (facts.others && losesWork(facts)) return true;
  const strict = facts.web || !isLocalApp(facts.appId);
  const press = (role: string, name: string) => {
    // Focusing a field or ticking a box is part of filling in a form, whatever its label says
    // ("Order number", "I agree"); in a local app a row or cell is named by the person's own files.
    if (CHOICE.test(role) || FIELD.test(role)) return false;
    if (!strict && !BUTTON.test(role)) return false;
    if (CONTENT.test(role))
      return (
        commandOnly(name) ||
        (!!facts.others && name.split(/\s+/).length <= 2 && !!buttonAction(name))
      );
    if (outwardName(name)) return true;
    if (!BUTTON.test(role)) return false;
    if (!name) return true;
    return strict && facts.wrote && !harmlessName(name);
  };
  switch (step.kind) {
    case "press":
      return press(step.role, step.name?.trim() ?? "");
    case "menu":
      return (
        step.path.some((title) => outwardName(title)) ||
        // Mail and chat menus act on messages; File, Edit and View items of those apps are named.
        (strict &&
          facts.wrote &&
          !/^(?:edit|view|编辑|显示|视图)$/i.test(step.path[0]?.trim() ?? ""))
      );
    case "drag":
      return outwardName(step.toName?.trim() ?? "");
    case "keys": {
      const names = normalizedKeys(step.combo ?? []);
      if (facts.others && unknownShortcut(names, platform)) return true;
      const keys = new Set(names);
      const enter = keys.has("enter");
      // Move to Trash in Finder, delete a message in a mail app; plain delete edits text.
      if (
        (keys.has("del") || keys.has("backspace")) &&
        (keys.has("cmd") || !step.role || (facts.others && !FIELD.test(step.role)))
      )
        return true;
      if (enter && (keys.has("cmd") || keys.has("ctrl"))) return true;
      if (facts.others && strict && pressesUnseen(step)) return true;
      if ((enter || keys.has("space")) && BUTTON.test(step.role ?? ""))
        return press(step.role ?? "", step.name?.trim() ?? "");
      return strict && (enter || /[\r\n]/.test(step.text ?? ""));
    }
  }
}

/** Space or Return on something nobody named, or after Tab went on from what was named. */
function pressesUnseen({ combo, role }: { combo?: readonly string[]; role?: string }): boolean {
  const keys = normalizedKeys(combo ?? []);
  const at = Math.max(keys.lastIndexOf("space"), keys.lastIndexOf("enter"));
  if (at < 0 || keys.some((key) => /^(?:cmd|ctrl|alt|option)$/.test(key))) return false;
  return !role || keys.slice(0, at).includes("tab");
}

/** What a key does in the words of a button, as far as it can be told; empty when it cannot. */
export function keyLabel(step: Extract<OutwardFacts["step"], { kind: "keys" }>): string {
  const keys = normalizedKeys(step.combo ?? []);
  if (keys.includes("del") || keys.includes("backspace")) return "delete";
  return BUTTON.test(step.role ?? "") && !keys.includes("tab") ? (step.name?.trim() ?? "") : "";
}

const ACKNOWLEDGES =
  /^(?:ok|okay|got it|dismiss|close|好|好的|知道了|我知道了|确定|確定|关闭|關閉)$/i;
/** Beginnings of words: what a message says was or will be done stands in any form. */
const TELLS_EN =
  /\b(?:sen[dt]|submi|post(?:s|ed|ing)?\b|publish|shar|repl|forward|buy|bought|purchas|order|pa(?:y|id)|charg|bids?\b|renew(?:s|ed|al)?\b|recharg|top(?:ped)?[ -]?up\b|upgrad|subscri|donat|transfer|approv|accept|agree|delet|remov|trash|eras|empt|clear|discard|los[et]|overwr|merg|archiv|restor|revert|reset|revok|burn|format|install|uninstall|log(?:ged)? ?out|sign(?:ed)? ?out|shut|restart|reboot|quit)/i;
/** These only close a message in Chinese as well: "the operation could not be completed". */
const PLAIN_ZH = /完成|继续|繼續|下一步|确定|確定|是$/g;
const TITLE_BAR = /title ?bar/i;

/**
 * An alert that only tells something: its one answer is that it was read. Anything else in it, a
 * second answer, a field, a box to tick, or words about a deed, and its button is judged like any
 * other. `elements`: the whole alert, read just now.
 */
export function onlyTells(
  elements: readonly {
    id: string;
    parent?: string;
    role: string;
    name?: string;
    value?: string;
  }[],
  title: string,
): boolean {
  const frame = new Set<string>();
  const parts = elements.filter((e) => {
    if (!TITLE_BAR.test(e.role) && !(e.parent && frame.has(e.parent))) return true;
    frame.add(e.id);
    return false;
  });
  const buttons = parts.filter((e) => BUTTON.test(e.role));
  if (buttons.length !== 1 || !ACKNOWLEDGES.test(buttons[0]?.name?.trim() ?? "")) return false;
  if (parts.some((e) => CHOICE.test(e.role) || FIELD.test(e.role) || /link|web|menu/i.test(e.role)))
    return false;
  const texts = [
    title,
    ...parts.filter((e) => !BUTTON.test(e.role)).flatMap((e) => [e.name, e.value]),
  ].filter((text): text is string => !!text?.trim());
  return (
    texts.length > 0 &&
    !texts.some((text) => TELLS_EN.test(text) || OUTWARD_ZH.test(text.replace(PLAIN_ZH, " ")))
  );
}

type Kind = "send" | "buy" | "pay" | "upgrade" | "delete" | "agree" | "lose";
const KINDS: readonly (readonly [Kind, RegExp])[] = [
  [
    "buy",
    /\b(?:buy|purchase|order|pay|check ?out|subscribe|donate|transfer|book|reserve)\b|购买|購買|买(?!家)|買|下单|下單|订购|訂購|付款|支付|结算|結帳|结账|订阅|訂閱|捐|转账|轉帳|预订|預訂|预约|預約/i,
  ],
  // Kinds of their own, for a button with the same word only: "stop the auto-renewal", "look at the
  // last bid" or "upgrade the app" must never allow Buy, Pay or Continue.
  ["pay", new RegExp(`\\b${PAYS_EN}\\b|${PAYS_ZH}`, "i")],
  ["upgrade", new RegExp(`\\b${UPGRADE_EN}\\b|${UPGRADE_ZH}`, "i")],
  [
    "delete",
    /\b(?:delete|remove|trash|erase|empty|clear|discard|uninstall|revoke|unsubscribe|archive|junk|reset)\b|删除|刪除|删掉|刪掉|移除|废纸篓|廢紙簍|抹掉|擦除|清除|清空|丢弃|丟棄|卸载|退订|归档|封存|重置|重設/i,
  ],
  [
    "send",
    /\b(?:send|submit|post|publish|share|reply|forward|invite|call|apply|register|sign ?up|hand in)\b|发送|發送|傳送|送出|寄出|寄给|寄給|发出|發出|发给|發給|发一|發一|发个|發個|发布|發布|發佈|发表|發表|提交|递交|遞交|分享|共享|回复|回覆|转发|轉發|转寄|轉寄|邀请|邀請|拨打|撥打|申请|申請|注册|註冊|报名|報名/i,
  ],
];
const OWN_WORD: ReadonlySet<Kind> = new Set(["pay", "upgrade"]);
/** An upgrade that says what is paid for needs a wish to buy. */
const PAID =
  /[¥￥$€£]|\d ?元|\d[.,]\d\d|\/ ?mo|会员|會員|套餐|订阅|訂閱|开通|開通|专业版|專業版|高级版|高級版|企业版|企業版|旗舰版|旗艦版|\b(?:plan|pro|plus|premium|business|team|enterprise|vip|subscription|membership|monthly?|year(?:ly)?)\b/i;
/** Beside one of those words: they stop it, or only want to know. */
const NOT_DOING =
  /取消|关|關|停|不|看|查|比较|比較|多少|\b(?:turn(?:ed|ing)? off|disable|cancel|stop|how|what|when|which|who|compare|look|check|read|show|find|list|tell|explain)\b/i;
const kindsOf = (text: string) =>
  KINDS.filter(([, words]) => words.test(text)).map(([kind]) => kind);

/** Hands something in, which may as well be an order or a payment. */
const HANDS_IN =
  /\b(?:submit|apply|register|sign ?up|hand in)\b|提交|递交|遞交|申请|申請|注册|註冊|报名|報名/i;

/**
 * What a step does, in one word the person can say back. Undefined when its name says nothing or
 * two different things: then nobody can be sure that a sending is not also a purchase.
 */
export function deedOf(
  facts: OutwardFacts,
  label: string,
): "send" | "pay" | "delete" | "discard" | undefined {
  const kinds = kindsOf(spaced(label));
  if (!kinds.length && !losesWork(facts)) return buttonAction(label);
  if (losesWork(facts)) return kinds.some((kind) => kind !== "delete") ? undefined : "discard";
  const [kind, other] = kinds;
  if (!kind || other || (kind === "send" && HANDS_IN.test(label))) return undefined;
  return kind === "buy" ? "pay" : kind === "delete" || kind === "send" ? kind : undefined;
}

/** Of the words above those that say no, not those that only name a time or a condition. */
const FORBIDS =
  /\b(?:not|never)\b|n['’]t\b|不要|不用|不必|不需要|无需|無需|请勿|請勿|勿|先不|暂不|暫不|[别別](?![的人处處])/i;
/** "Actually, don't": it takes back whatever was said before it. */
const ONLY_NO =
  /^[\s\p{P}]*(?:(?:actually|no|sorry|oh|please|but|其实|其實|还是|還是|哦|不)[\s\p{P}]*)*(?:don['’]?t|do not|不要|不用|别|別)(?:\s*(?:do )?(?:it|that)|了|吧)*[\s\p{P}]*$/iu;
const QUOTED = /「[^」]*」|『[^』]*』|“[^”]*”|"[^"\n]*"|《[^》]*》/g;
const NEGATED =
  /\b(?:not|never|without|nothing|no|before|until|unless|if)\b|n['’]t\b|不要|不用|不必|不需要|无需|無需|请勿|請勿|勿|先不|暂不|暫不|[别別](?![的人处處])|没有|沒有|之前|除非|如果|要是/i;
/** "The order", "Anna's post", "这封回复": the thing, not the deed. */
const AS_THING =
  /(?:\b(?:the|an?|this|that|these|those|my|your|his|her|their|our|every|each|all|new|last|latest|any|which|what)|['’]s)\s+(?:\w+\s+)?(?:order|post|reply|share|call|book|transfer|forward|trash|purchase|junk|archive)s?\b|(?:这|那|哪|每|的|条|條|封|个|個|份|笔|筆|看|读|讀|查)(?:一)?(?:订单|訂單|回复|回覆|分享|支付|付款|申请|申請|注册|註冊|预约|預約|邀请|邀請)/gi;

/** What only holds under a condition is not asked for yet, and the comma after it changes nothing. */
const CONDITION =
  /\b(?:if|unless|in case|provided|as long as|only when)\b|如果|除非|要是|假如|倘若|若是|只要|万一|萬一/i;

/** They want to stop, wait, or see it first. */
const HOLD =
  /\b(?:wait|stop|hold (?:on|off|it)|pause|cancel|abort|undo|hang on|never ?mind|forget it|later|tomorrow|tonight|first|let me|show me|ask me|check with me|my (?:ok|okay|approval|go)|draft only|only (?:a )?draft)\b|等|停|暂|暫|慢着|取消|撤|算了|作罢|作罷|稍后|稍後|晚点|晚點|晚些|一会|一會|回头|回頭|明天|今晚|改天|先|让我|讓我|我来|我來|问我|問我|给我看|給我看|草稿/i;
/** The same in a first message, where "first" and "tomorrow" mostly order the work. */
const ON_THEIR_WORD =
  /\b(?:wait for (?:me|my)|let me (?:check|see|look|read|review)|show (?:it to )?me (?:first|before)|ask me|check with me|my (?:ok|okay|approval|go[- ]ahead))\b|等我|让我(?:先)?(?:看|检查|確認|确认)|讓我(?:先)?(?:看|檢查|確認)|先(?:给|給|让|讓)我(?:看|过目|過目|确认|確認)|(?:问|問)我|我(?:同意|确认|確認)(?:后|後|了|之后|之後)/i;
const QUESTION =
  /[?？]|吗|嗎|\b(?:should|shall|did|have|has|can|could|would|will|is|are|do|does) (?:you|we|i|it|they)\b/i;

export interface Later {
  text: string;
  /** The model was given it for this very task; other words can only take a permission back. */
  forTask: boolean;
}

/**
 * Whether the person's own words ask for this kind of step. "Send it" does not cover buying; a
 * clause with a "not" or an "if" in it asks for nothing. What they said later comes after it, in
 * order: a "no", "wait" or "later" takes everything back, and only a plain request asks again.
 * Anything unclear is no: then they are asked.
 */
export function askedFor(
  words: string,
  label: string,
  later: readonly Later[] = [],
  /** The step throws unsaved work away: asked for by these words, or by a wish to delete. */
  loses = false,
): boolean {
  const said = ON_THEIR_WORD.test(plainly(words)) ? new Set<Kind>() : asks(words);
  for (const { text, forTask } of later) {
    const plain = plainly(text);
    if (NEGATED.test(plain) || HOLD.test(plain)) said.clear();
    // "Close it without saving" takes the rest back and still asks for that.
    if (NEGATED.test(lossAsked(plain)) || HOLD.test(plain)) continue;
    if (forTask && !QUESTION.test(plain)) for (const kind of asks(text)) said.add(kind);
  }
  const wanted = kindsOf(spaced(label));
  // "OK", "Continue", Return or a button without a name: whatever it is, one such thing was asked.
  // "Delete line three and save the file" wants the opposite of throwing it away.
  const saves = () => [words, ...later.map(({ text }) => text)].some(mentionsSaving);
  if (loses && !said.has("lose") && (!said.has("delete") || saves())) return false;
  if (wanted.length)
    return wanted.every(
      (kind) =>
        (said.has(kind) && !(kind === "upgrade" && PAID.test(spaced(label)))) ||
        (OWN_WORD.has(kind) && said.has("buy")) ||
        (loses && kind === "delete" && said.has("lose")),
    );
  return loses || [...said].some((kind) => kind !== "lose" && !OWN_WORD.has(kind));
}
const plainly = (text: string) => text.normalize("NFKC").replace(QUOTED, " ");

const CLOSES_ZH = "关闭|關閉|关掉|關掉|退出";
/** A message over the window, not the window. */
const BESIDE_ZH =
  "[^，。；：！？,.;:!?\\n]{0,6}(?:弹|彈|提示|广告|廣告|对话框|對話框|通知|横幅|橫幅|消息|訊息)";
/**
 * "Close it without saving" asks for something although it has a "without" in it. "Leave it open
 * and don't save it", "close the popup and don't save the form" and "don't save it yet" do not:
 * what is closed must be the thing itself, and nothing may follow that says more.
 */
const LOSS_ASKED = new RegExp(
  [
    "\\b(?:close|quit|exit)\\b(?:\\s+(?!(?:pop|dialog|banner|ad|ads|advert|notif|alert|message|prompt|tip|tooltip|open|save)\\w*\\b)[\\w'’-]+){0,4}?\\s+(?:without saving|(?:and |but )?(?:don['’]?t|do not) save)(?: (?:it|them|anything|(?:the |my |any )?changes))?(?=\\s*(?:$|[.,;:!?\\n]|(?:and|then|but)\\b))",
    "\\bleave(?: (?:the|this) (?:page|app|editor|document))? without saving(?=\\s*(?:$|[.,;:!?\\n]|(?:and|then|but)\\b))",
    `不(?:保存|儲存|储存)(?:就|并|並|直接|地|而)*(?:${CLOSES_ZH})(?!${BESIDE_ZH})`,
    `(?:${CLOSES_ZH})(?!${BESIDE_ZH})[^，。；：！？,.;:!?\\n]{0,8}?不(?:保存|儲存|储存)(?:更改|修改|变更|變更)?(?=\\s*(?:$|[，。；：！？,.;:!?\\n]|然后|然後|再|并|並))`,
  ].join("|"),
  "gi",
);
const lossAsked = (text: string) => text.replace(LOSS_ASKED, ` ${LOSS} `);
const SAVES = /\bsav(?:e|ing)\b|保存|储存|儲存|存盘|存檔/i;
const LOSS = "\ue000";
const mentionsSaving = (text: string) => SAVES.test(lossAsked(plainly(text)));
const LOSS_WORDS =
  /\ue000|\b(?:discard|revert)\b|(?:放弃|放棄|捨棄|舍弃|丢弃|丟棄|还原|還原|复原|復原|撤[销銷])(?:所有|全部|我的|这些|這些|刚才的|剛才的)*(?:更改|修改|改动|改動|变更|變更)/i;

/** Wider than the words that ask for it: "don't discard them", "不要放弃" take it back. */
const KEEPS =
  /\ue000|\b(?:discard|revert|undo|lose|throw|close|quit|exit)\b|放弃|放棄|捨棄|舍弃|丢|丟|还原|還原|复原|復原|撤[销銷]|关|關|退出/i;

/** The kinds of step a text asks for, clause by clause and in order. */
function asks(words: string): Set<Kind> {
  const said = new Set<Kind>();
  const clauses = lossAsked(plainly(words))
    .split(/[.;!?\n。；！？]/)
    .filter((sentence) => !CONDITION.test(sentence))
    .join("\n")
    .split(
      /[.,;:!?\n，。；：！？]|\b(?:but|and then|then)\b|但是?|然后|然後|(?<!不要|不用|不能|[别別不勿])再/i,
    );
  for (const clause of clauses) {
    const kinds = kindsOf(clause.replace(AS_THING, " "));
    if (!NEGATED.test(clause)) {
      for (const kind of kinds) if (!OWN_WORD.has(kind) || !NOT_DOING.test(clause)) said.add(kind);
      if (LOSS_WORDS.test(clause)) said.add("lose");
    }
    // "不要再发了" is a plain "don't" as well, whatever the words after it name.
    else if (
      ONLY_NO.test(clause) ||
      (clause.includes("再") && ONLY_NO.test(clause.split("再")[0] ?? ""))
    )
      said.clear();
    // "Send the draft. No, don't send it": in one message too, the later words count.
    else if (FORBIDS.test(clause)) {
      for (const kind of kinds) said.delete(kind);
      // "Discard" asked for both; a wish to delete alone would let the work go as well.
      if (KEEPS.test(clause) && said.delete("lose")) said.delete("delete");
    }
  }
  return said;
}

const GOES_ON =
  /^(?:ok|okay|yes|done|continue|next|proceed|finish|好|完成|继续|繼續|下一步|确定|確定|是)$/i;
const FILES = /finder|explorer\.exe|nautilus/i;
/** Where an address is typed to go there; a message box takes one as well, and Return sends it. */
const ADDRESS_FIELD =
  /\b(?:url|location|web ?site|(?<!e-?mail )address)\b|网址|網址|(?<!邮箱|邮件|電郵|郵件|收件|收货|收貨)地址/i;
const ADDRESS = /^(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:\/\S*)?$/i;
/**
 * Outward by the careful rule for plans, but nothing that leaves the app: confirming a dialog in a
 * local app (saving there), looking something up, opening an address.
 */
export function staysInside(facts: Omit<OutwardFacts, "wrote">): boolean {
  const { step } = facts;
  if (step.kind === "press")
    return !facts.web && isLocalApp(facts.appId) && GOES_ON.test(step.name?.trim() ?? "");
  if (step.kind !== "keys") return false;
  const keys = normalizedKeys(step.combo ?? []);
  // Delete edits text in an editor; in a list of files or messages it deletes one.
  if (keys.length === 1 && /^(?:del|backspace)$/.test(keys[0] ?? ""))
    return isLocalApp(facts.appId) && !FILES.test(facts.appId);
  if (keys.some((key) => key !== "enter")) return false;
  if (looksUp(step.role ?? "", step.name)) return true;
  // Without a named field only a browser is taken to have its address bar in use.
  const goesThere = step.role ? ADDRESS_FIELD.test(step.name ?? "") : BROWSERS.test(facts.appId);
  return goesThere && ADDRESS.test(step.text?.trim() ?? "");
}

/** Why an outward step may not run now; undefined when it may. */
export function outwardRefusal(state: {
  /** A later step presses, types, drags or opens: only waits, checks and reads may follow. */
  actsAfter: boolean;
  /** Every field this plan wrote was read back holding what was written. */
  writesConfirmed: boolean;
  /** A check failed or was skipped. */
  checkMissed: boolean;
  /** The window was read by the model before it wrote this plan. */
  windowRead: boolean;
}) {
  if (!state.windowRead) return "outward_needs_prior_read";
  if (state.checkMissed) return "outward_after_missed_check";
  if (!state.writesConfirmed) return "outward_after_unconfirmed_write";
  if (state.actsAfter) return "outward_must_be_last";
  return undefined;
}

type Seen = { role: string; name?: string; web?: boolean };
/** What fills in or looks, whatever it is done to. */
const FILLS = new Set(["setValue", "focus", "select", "scroll", "scrollTo", "showMenu"]);

/** Whether a call changes something, as the host gets it: all but moving the view and the mouse. */
export function changesCall(method: string, params: unknown): boolean {
  const call = params as { action?: string; kind?: string; actions?: unknown[] };
  if (method === "host.computer.pointer") return call.kind !== "scroll" && call.kind !== "move";
  if (call.action === "batch")
    return (call.actions ?? []).some((step) => changesCall(method, step));
  return call.action !== "scroll" && call.action !== "scrollTo";
}

/**
 * The same question for a call as the host gets it, plan or not. What cannot be told from the call
 * (a click at a place on the screenshot, an element not seen) counts as outward.
 */
export function outwardCall(
  method: string,
  params: unknown,
  appId: string,
  seen: (elementId: string) => Seen | undefined,
): boolean {
  const call = params as {
    action?: string;
    kind?: string;
    elementId?: string;
    path?: string[];
    text?: string;
    combo?: string[];
    actions?: unknown[];
  };
  if (method === "host.computer.pointer") return call.kind !== "scroll" && call.kind !== "move";
  if (call.action === "batch")
    return (call.actions ?? []).some((step) => outwardCall(method, step, appId, seen));
  const element = call.elementId ? seen(call.elementId) : undefined;
  const facts = { appId, web: element?.web ?? false, wrote: true };
  if (call.action === "menu")
    return outward({ ...facts, step: { kind: "menu", path: call.path ?? [] } });
  if (method === "host.computer.keys" || call.action === "keys") {
    const { text, combo } = call;
    return outward({
      ...facts,
      step: { kind: "keys", combo, text, role: element?.role, name: element?.name },
    });
  }
  if (FILLS.has(call.action ?? "")) return false;
  return !element || outward({ ...facts, step: { kind: "press", ...element } });
}
