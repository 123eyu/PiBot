/**
 * Publishing on a website: posting, commenting, replying, sending a message. The person decides
 * every one on a card that shows the final text, also with YOLO on, in routines and on the phone
 * (`mustAskNow`); nothing remembered answers it.
 *
 * The rule is deliberately narrow so it stays explainable: a step publishes only when text or
 * files the Bot put on this site are waiting to go out, and the step is
 * - a click on a control named like a publish button (Post, Comment, Reply, Send, 发布, 评论…),
 *   or on a control Pi Bot cannot name (a screenshot point or an unknown ref);
 * - Cmd/Ctrl+Enter;
 * - Enter (or type with submit) in a field named like a composer (comment, reply, message…).
 * A search box never publishes.
 */
export const BROWSER_PUBLISH_REASON = "browser_publish_confirmation";

export interface BrowserPublishElement {
  role?: string;
  name?: string;
}

export interface BrowserPublishStep {
  action: "click" | "type_submit" | "keys";
  /** The element the step acts on; undefined when Pi Bot cannot tell which one it is. */
  element?: BrowserPublishElement;
  /** Whether the step names an element at all (keys may act on the focused one). */
  targeted: boolean;
  keys?: readonly string[];
  /** Text or files the Bot put on this site that have not gone out yet. */
  content: boolean;
  /** The field the Bot typed into last on this site, for Enter without a target. */
  lastField?: string;
}

const PUBLISH_WORDS = new Set(["post", "comment", "reply", "send", "tweet", "publish"]);
const PUBLISH_ZH = /发布|评论|回复|发送|发帖|发表|留言/;
// "Send code" and the like belong to signing in, not to publishing.
const SIGN_IN = /code|verif|otp|password|login|log in|sign in|验证码|密码|登录/;
const NOT_PUBLISH_FIRST = new Set([
  "cancel",
  "close",
  "discard",
  "delete",
  "remove",
  "edit",
  "hide",
  "report",
  "view",
  "show",
  "load",
  "more",
]);
const NOT_PUBLISH_ZH = /^(取消|关闭|删除|编辑|隐藏|举报|查看|展开|收起|更多)/;
const COMPOSER =
  /comment|reply|message|tweet|post|chat|caption|status|评论|回复|消息|私信|留言|弹幕|发帖|动态|说点什么|写下/;
const SEARCH = /search|find|filter|搜索|查找|筛选/;
// Login / account fields belong in their own row on a publish card, not under published content.
const ACCOUNT_ZH =
  /^(?:登录|发布|用户|当前|你的)?(?:账号|帐号|用户名|登录名|电子邮箱|邮箱地址|邮箱|手机号码|手机号)$/;
const ACCOUNT_EN =
  /^(?:(?:your|sign[\s-]?in|log[\s-]?in|login|account|user|member)\s+)?(?:user(?:\s*name|\s*id)?|username|userid|account(?:\s*name|\s*id)?|login(?:\s*name|\s*id)?|e-?mail(?:\s*address)?|phone(?:\s*number)?|mobile(?:\s*number)?|handle)$/;
const TEXT_ENTRY = new Set(["textbox", "searchbox", "combobox", "spinbutton", "textarea"]);

const plain = (value: string | undefined) =>
  (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** Whether a control's name reads like the button that sends a post, comment or message. */
export function publishControlName(name: string | undefined): boolean {
  const text = plain(name);
  if (!text || SIGN_IN.test(text)) return false;
  if (/\p{Script=Han}/u.test(text))
    return text.length <= 10 && PUBLISH_ZH.test(text) && !NOT_PUBLISH_ZH.test(text);
  const words = text.split(/[^a-z]+/).filter(Boolean);
  if (!words.length || words.length > 5 || NOT_PUBLISH_FIRST.has(words[0] as string)) return false;
  return words.some((word) => PUBLISH_WORDS.has(word));
}

/** Whether a text field reads like a composer whose Enter sends what it holds. */
export function composerFieldName(name: string | undefined): boolean {
  const text = plain(name);
  return !!text && !SEARCH.test(text) && COMPOSER.test(text);
}

/** Whether a text field names a login/account identifier rather than content to publish. */
export function accountFieldName(name: string | undefined): boolean {
  const text = plain(name);
  if (!text || SEARCH.test(text) || COMPOSER.test(text)) return false;
  return /\p{Script=Han}/u.test(text) ? ACCOUNT_ZH.test(text) : ACCOUNT_EN.test(text);
}

/**
 * The label of what publishes (the button or field name, "" when it cannot be named), or
 * undefined when the step is not publishing.
 */
export function browserPublishTarget(step: BrowserPublishStep): string | undefined {
  if (!step.content) return undefined;
  const role = plain(step.element?.role);
  const name = step.element?.name?.replace(/\s+/g, " ").trim().slice(0, 120) ?? "";
  if (step.action === "click") {
    // A point or a ref Pi Bot never saw: it cannot tell a publish button from anything else.
    if (!step.element) return "";
    if (TEXT_ENTRY.has(role)) return undefined;
    // A known ref with no readable name tells us no more than a point.
    if (!name || !/[\p{L}\p{N}]/u.test(name)) return "";
    return publishControlName(name) ? name : undefined;
  }
  const searchField = role === "searchbox" || SEARCH.test(plain(name));
  if (step.action === "type_submit")
    return !searchField && composerFieldName(name) ? name : undefined;
  const keys = (step.keys ?? []).map((key) => key.toLowerCase().replace(/^return$/, "enter"));
  // Enter or Space on a button is a click on it.
  if (step.element && role === "button" && (keys.includes("enter") || keys.includes("space")))
    return publishControlName(name) ? name : undefined;
  if (!keys.includes("enter")) return undefined;
  if (keys.includes("cmd") || keys.includes("ctrl") || keys.includes("meta"))
    return name || keys.join("+");
  if (step.targeted)
    return step.element && !searchField && composerFieldName(name) ? name : undefined;
  return composerFieldName(step.lastField) ? (step.lastField ?? "") : undefined;
}
