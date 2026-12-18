import { z } from "zod";
import type { PhoneAction, PhoneElement, PhoneScreen } from "./phone-control.ts";

// What makes a phone step need the person's confirmation every time, and what a Bot may never
// touch. Pure data and functions, so the brain's common layer and a phone-side executor judge
// with the same lists. Keywords start with Chinese and English; matching is deliberately broad,
// since a needless card costs one click and a missed one can send or spend.

export const PHONE_RISKS = [
  "send",
  "pay",
  "order",
  "delete",
  "call",
  "install",
  "link",
  "settings",
] as const;
export const PhoneRiskSchema = z.enum(PHONE_RISKS);
export type PhoneRisk = z.infer<typeof PhoneRiskSchema>;
export const PhoneBlockSchema = z.enum([
  "finance_app",
  "protected_app",
  "secret_field",
  "unsafe_link",
]);
export type PhoneBlock = z.infer<typeof PhoneBlockSchema>;

const words = (list: readonly string[]) => list.map((word) => word.toLowerCase());
const KEYWORDS: Record<Exclude<PhoneRisk, "link" | "settings">, readonly string[]> = {
  send: words([
    "send",
    "post",
    "publish",
    "submit",
    "tweet",
    "repost",
    "发送",
    "发出",
    "发布",
    "发表",
    "提交",
    "转发",
  ]),
  pay: words([
    "pay",
    "pay now",
    "checkout",
    "check out",
    "purchase",
    "buy",
    "buy now",
    "transfer",
    "付款",
    "支付",
    "购买",
    "结算",
    "转账",
    "买单",
    "充值",
  ]),
  order: words([
    "place order",
    "order now",
    "confirm order",
    "book",
    "book now",
    "reserve",
    "subscribe",
    "下单",
    "提交订单",
    "预订",
    "预约",
    "订购",
    "订阅",
  ]),
  delete: words([
    "delete",
    "remove",
    "erase",
    "clear all",
    "trash",
    "uninstall",
    "删除",
    "移除",
    "清空",
    "清除",
    "卸载",
    "删掉",
  ]),
  call: words([
    "call",
    "dial",
    "video call",
    "voice call",
    "facetime",
    "拨打",
    "呼叫",
    "打电话",
    "视频通话",
    "语音通话",
  ]),
  install: words(["install", "安装"]),
};
/** Words that only install something inside an app store ("Get" elsewhere means many things). */
const STORE_INSTALL = words(["get", "download", "获取", "下载"]);
const STORE_APPS = [
  "com.android.vending",
  "com.apple.appstore",
  "com.xiaomi.market",
  "com.huawei.appmarket",
  "com.heytap.market",
  "com.oppo.market",
  "com.bbk.appstore",
  "com.sec.android.app.samsungapps",
  "com.tencent.android.qqdownloader",
];
const SETTINGS_APPS = [
  "com.android.settings",
  "com.apple.preferences",
  "com.android.systemui",
  "com.miui.securitycenter",
  "com.samsung.android.settings",
];
const SETTINGS_NAMES = words(["settings", "设置", "system settings", "系统设置"]);
/** Settings entries that hand out power (accessibility services, device admin): always ask. */
const POWER_SETTINGS =
  /accessibility|无障碍|device admin|设备管理|admin app|install unknown|未知来源|special app access|特殊应用权限|usage access|使用情况访问/i;
const CONFIRM_LABEL =
  /^(?:ok|apply|save|allow|activate|enable|turn on|install|确定|保存|应用|好|允许|激活|启用|开启|打开|安装)$/i;
const TOGGLE_ROLES = new Set(["switch", "checkbox", "radio", "slider", "seekbar", "toggle"]);
const SEARCH = /search|搜索|查找|搜一搜/i;

// Banking, wallet, payment, password-manager and authenticator apps are invisible to Bots. Ids
// cover the common apps in China, India and the US; names catch the rest. The Android module's
// PhoneControlGuard.kt keeps the same lists: change both together.
export const BLOCKED_PHONE_APP_IDS: readonly string[] = [
  "com.eg.android.alipaygphone",
  "com.alipay.iphoneclient",
  "com.unionpay",
  "com.unionpay.uppay",
  "cmb.pb",
  "com.cmbchina.mpbbank",
  "com.icbc",
  "com.icbc.iphoneclient",
  "com.chinamworld.main",
  "com.chinamworld.bocmbci",
  "com.android.bankabc",
  "com.bankcomm.bankcomm",
  "com.webank.wemoney",
  "com.paypal.android.p2pmobile",
  "com.yourcompany.ppclient",
  "com.venmo",
  "net.kortina.labs.venmo",
  "com.squareup.cash",
  "com.google.android.apps.walletnfcrel",
  "com.google.android.apps.nbu.paisa.user",
  "com.phonepe.app",
  "net.one97.paytm",
  "in.org.npci.upiapp",
  "com.samsung.android.spay",
  "com.mipay.wallet",
  "com.huawei.wallet",
  "com.finshell.wallet",
  "com.apple.passbook",
  "com.chase.sig.android",
  "com.chase",
  "com.infonow.bofa",
  "com.bankofamerica.bofa",
  "com.wf.wellsfargomobile",
  "com.citi.citimobile",
  "com.onepassword.android",
  "com.agilebits.onepassword",
  "com.x8bit.bitwarden",
  "com.8bit.bitwarden",
  "com.lastpass.lpandroid",
  "com.lastpass.ilastpass",
  "com.dashlane",
  "com.keepassdroid",
  "keepass2android.keepass2android",
  "com.kunzisoft.keepass.free",
  "com.kunzisoft.keepass.pro",
  "com.apple.passwords",
  "com.google.android.apps.authenticator2",
  "com.azure.authenticator",
  "com.authy.authy",
];
const BLOCKED_NAMES = [
  /\bbank(?:ing)?\b/i,
  /银行/,
  /\bwallet\b/i,
  /钱包/,
  /支付宝|alipay/i,
  /云闪付/,
  /paypal/i,
  /\bvenmo\b/i,
  /cash app/i,
  /\bzelle\b/i,
  /phonepe|paytm|\bgoogle pay\b|\bbhim\b/i,
  /证券|brokerage/i,
  /passwords?\b/i,
  /密码/,
  /1password|bitwarden|lastpass|keepass|dashlane/i,
  /authenticator|身份验证器/i,
];
// Apps a Bot could use to give itself more power: Pi Bot itself (its approval cards, switches and
// settings), the system permission dialog and the package installer. Shown by name, never acted on.
export const PROTECTED_PHONE_APP_IDS: readonly string[] = [
  "space.pibot.mobile",
  "space.pibot.app",
  "com.google.android.permissioncontroller",
  "com.android.permissioncontroller",
  "com.google.android.packageinstaller",
  "com.android.packageinstaller",
];
const PROTECTED_NAMES = [/^pi ?bot$/i];
const SECRET_STATES = new Set(["password", "secure", "secret", "obscured"]);
const SECRET_LABEL =
  /密码|验证码|校验码|动态码|口令|password|passcode|\bpin\b|one[- ]time|verification code|security code|\bcvv\b|\bcvc\b|\botp\b|two-factor|2fa/i;
const UNSAFE_SCHEMES =
  /^(?:file|content|data|intent|android-app|javascript|itms-services|shortcuts|workflow):/i;
const PAY_SCHEMES =
  /^(?:(?:upi|alipays?|paypal|bitcoin|ethereum|wxpay|cashme|phonepe|paytmmp|tez):|weixin:\/\/wxpay)/i;

const normal = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const latin = /^[a-z0-9 ]+$/;
/** English words match whole words; Chinese anywhere in the label. */
function mentions(label: string, keyword: string) {
  const text = normal(label);
  if (!latin.test(keyword)) return text.includes(keyword);
  return new RegExp(`(?:^|[^a-z0-9])${keyword.replace(/ /g, "\\s+")}(?:$|[^a-z0-9])`).test(text);
}
const appId = (app: PhoneScreen["app"]) => app.id?.toLowerCase();

/** A finance, password or authenticator app: nothing of it reaches a Bot. */
export function isBlockedPhoneApp(app: { id?: string; name?: string }): boolean {
  const id = app.id?.toLowerCase();
  if (id && BLOCKED_PHONE_APP_IDS.includes(id)) return true;
  return !!app.name && BLOCKED_NAMES.some((pattern) => pattern.test(app.name ?? ""));
}

/** Pi Bot itself, the permission dialog or the installer: a Bot never reads or acts in them. */
export function isProtectedPhoneApp(app: { id?: string; name?: string }): boolean {
  const id = app.id?.toLowerCase();
  if (id && PROTECTED_PHONE_APP_IDS.includes(id)) return true;
  return !!app.name && PROTECTED_NAMES.some((pattern) => pattern.test(app.name?.trim() ?? ""));
}

/** A password, passcode or one-time-code field: Bots never type into it. */
export function isSecretField(element: PhoneElement): boolean {
  return (
    element.states.some((state) => SECRET_STATES.has(state.toLowerCase())) ||
    SECRET_LABEL.test(element.text)
  );
}

const TEXT_FIELD = /field|input|edit|textbox|textarea|combobox|search/i;
/** Only a real text field takes text. Aiming "type" at a button would press it instead. */
export function isTextField(element: PhoneElement): boolean {
  return (
    (TEXT_FIELD.test(element.role) && !/button/i.test(element.role)) ||
    element.states.some((state) => /^(?:editable|password)$/i.test(state))
  );
}

/** How far an element may drift between two reads and still count as the same one. */
export const PHONE_MOVED_PX = 48;
const apart = (a: PhoneElement, b: PhoneElement) =>
  a.at && b.at ? Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y) : Number.POSITIVE_INFINITY;

/**
 * The element a Bot was shown, found again on a newer read: numbers are handed out afresh every
 * time, so the old number may now belong to something else. The same words and kind win wherever
 * they moved; an element with no words has only its place to go by.
 */
export function followPhoneElement(
  shown: PhoneElement,
  screen: PhoneScreen,
): PhoneElement | undefined {
  const same = screen.elements.filter(
    (item) => item.role === shown.role && item.text === shown.text,
  );
  const near = same
    .filter((item) => apart(item, shown) <= PHONE_MOVED_PX)
    .sort((a, b) => apart(a, shown) - apart(b, shown));
  if (near[0]) return near[0];
  return shown.text && same.length === 1 ? same[0] : undefined;
}

/** A target written as an element number: `12`, or "12", "#12", "[12]" from flat schemas. */
export function phoneTargetNumber(target: number | string): number | undefined {
  if (typeof target === "number") return target;
  const match = /^(?:#|\[)?(\d+)\]?$/.exec(target.trim());
  return match ? Number(match[1]) : undefined;
}

const PASSIVE_ROLES = new Set(["text", "view", "image", "other", "statictext"]);
const actionable = (item: PhoneElement) =>
  !PASSIVE_ROLES.has(item.role.toLowerCase()) ||
  item.states.some((state) => /^(?:long_)?clickable$/i.test(state));

/** A row and the label inside it carry the same words: one thing to the person, so one match. */
function single(candidates: readonly PhoneElement[]): PhoneElement | undefined {
  if (candidates.length < 2) return candidates[0];
  const usable = candidates.filter(actionable);
  if (usable.length === 1) return usable[0];
  const group = usable.length ? usable : candidates;
  const first = group[0];
  return first && group.every((item) => apart(item, first) <= PHONE_MOVED_PX)
    ? group.at(-1)
    : undefined;
}

const isLink = (value: string) => /^[a-z][a-z0-9+.-]*:/i.test(value);

/**
 * The element a step's target names on this read: by number, else the one label equal to the
 * text, else the one label containing it. `ambiguous` lists the candidates.
 */
export function resolvePhoneTarget(
  screen: PhoneScreen,
  target: number | string,
  /** A later step names what it sees: "5" is then a key labelled 5, never element number 5. */
  byText = false,
): { element: PhoneElement } | { missing: true } | { ambiguous: PhoneElement[] } {
  const number = byText ? undefined : phoneTargetNumber(target);
  const byNumber =
    number === undefined ? undefined : screen.elements.find((item) => item.id === number);
  if (byNumber) return { element: byNumber };
  if (typeof target === "number") return { missing: true };
  const wanted = normal(target);
  const exact = screen.elements.filter((item) => normal(item.text) === wanted);
  const near = exact.length
    ? exact
    : screen.elements.filter((item) => item.text && normal(item.text).includes(wanted));
  const only = single(near);
  if (only) return { element: only };
  return near.length ? { ambiguous: near.slice(0, 8) } : { missing: true };
}

/** What a step may never do, judged on the screen it starts from. */
export function phoneStepBlock(
  step: PhoneAction,
  screen: PhoneScreen | undefined,
  element: PhoneElement | undefined,
): PhoneBlock | undefined {
  if (step.action === "open_app" && step.app) {
    if (isLink(step.app) && UNSAFE_SCHEMES.test(step.app)) return "unsafe_link";
    // A payment link opens a payment app (or its sheet inside another app).
    if (isLink(step.app) && PAY_SCHEMES.test(step.app)) return "finance_app";
    if (!isLink(step.app) && isProtectedPhoneApp({ id: step.app, name: step.app }))
      return "protected_app";
    if (!isLink(step.app) && isBlockedPhoneApp({ id: step.app, name: step.app }))
      return "finance_app";
  }
  if (screen && step.action !== "home" && step.action !== "open_app") {
    if (isProtectedPhoneApp(screen.app)) return "protected_app";
    if (screen.blocked || isBlockedPhoneApp(screen.app)) return "finance_app";
  }
  if (step.action === "type") {
    const field = element ?? screen?.elements.find((item) => item.states.includes("focused"));
    if (field && isSecretField(field)) return "secret_field";
    // Typing with no field in focus could land in a password field the read did not mark.
    if (!field && screen?.elements.some(isSecretField)) return "secret_field";
  }
  return undefined;
}

/**
 * "3000人付款", "1.2万+已购买", "500+ sold": how many people did it, on a list item. A count needs
 * its unit, and an amount never counts as one: "¥99 支付" is a pay button.
 */
const COUNT_LABEL =
  /(?<![¥￥$€£₹\d.,]\s*)\d[\d.,]*\s*(?:(?:[万千kw]\+?|\+)\s*(?:人|次|位)?|人|次|位)\s*(?:已)?(?:付款|支付|购买|下单|预订|预约|订阅|转发|sold|bought)/gi;
/** Longer than this is a whole list item read as one label; tapping it opens the item. */
const BUTTON_LABEL_MAX = 40;
/**
 * Whether tapping this label commits to something. In a long label only its first or last words
 * name the action (a bar ends in its button); paying asks wherever the word stands.
 */
function commits(label: string, keyword: string, risk: PhoneRisk) {
  let text = normal(label).replace(COUNT_LABEL, " ").trim();
  // "已安装" names a state, not what a tap does. "已付款" stays: pressing it claims a payment.
  if (risk !== "pay") text = text.replaceAll(`已${keyword}`, " ");
  if (!mentions(text, keyword)) return false;
  if (risk === "pay" || text.length <= BUTTON_LABEL_MAX) return true;
  const reach = keyword.length + 6;
  return mentions(text.slice(0, reach), keyword) || mentions(text.slice(-reach), keyword);
}

/** This many labelled rows make a menu, where one row naming "Accessibility" is only a link. */
const MENU_ROWS = 8;
/** A page that hands out power: by its heading, or by any mention unless the page is a menu. */
function powerPage(screen: PhoneScreen) {
  const named = screen.elements.filter((item) => item.text);
  const rows = named.filter(actionable);
  const heading = [...named]
    .filter((item) => item.at)
    .sort((a, b) => (a.at?.y ?? 0) - (b.at?.y ?? 0))
    .slice(0, 3);
  const judged = rows.length >= MENU_ROWS && heading.length ? heading : named;
  return [...(judged === named ? screen.texts : []), ...judged.map((item) => item.text)].some(
    (text) => POWER_SETTINGS.test(text),
  );
}

/** The kinds of commitment a step makes; any of them needs the person's confirmation. */
export function phoneStepRisks(
  step: PhoneAction,
  screen: PhoneScreen | undefined,
  element: PhoneElement | undefined,
): PhoneRisk[] {
  const risks = new Set<PhoneRisk>();
  const label = element?.text ?? (typeof step.target === "string" ? step.target : "");
  const app = screen ? appId(screen.app) : undefined;
  const inSettings =
    !!screen &&
    ((!!app && SETTINGS_APPS.includes(app)) ||
      (!!screen.app.name && SETTINGS_NAMES.includes(normal(screen.app.name))));
  if (step.action === "open_app" && step.app && isLink(step.app)) {
    risks.add("link");
    if (/^(?:tel|facetime|facetime-audio):/i.test(step.app)) risks.add("call");
    if (/^(?:sms|smsto|mms|mailto):/i.test(step.app)) risks.add("send");
    if (PAY_SCHEMES.test(step.app)) risks.add("pay");
  }
  if (step.action === "tap" && label) {
    for (const [risk, list] of Object.entries(KEYWORDS) as [PhoneRisk, readonly string[]][])
      if (list.some((keyword) => commits(label, keyword, risk))) risks.add(risk);
    if (app && STORE_APPS.includes(app) && STORE_INSTALL.some((word) => mentions(label, word)))
      risks.add("install");
    if (element?.role === "link" && !inSettings) risks.add("link");
  }
  if (inSettings) {
    const toggle = !!element && TOGGLE_ROLES.has(element.role.toLowerCase());
    // On a screen about accessibility services or device admin every tap asks: their buttons
    // ("Use", "Activate this admin app") vary by vendor and give a Bot lasting power.
    const powerScreen = !!screen && powerPage(screen);
    if (
      (step.action === "tap" &&
        (toggle ||
          CONFIRM_LABEL.test(normal(label)) ||
          POWER_SETTINGS.test(label) ||
          powerScreen)) ||
      (step.action === "swipe" && toggle) ||
      (step.action === "type" && !(element && SEARCH.test(element.text)))
    )
      risks.add("settings");
  }
  const pressesEnter =
    (step.action === "type" && step.submit === true) ||
    (step.action === "key" && step.key === "enter");
  if (pressesEnter) {
    const field = element ?? screen?.elements.find((item) => item.states.includes("focused"));
    if (!field || !SEARCH.test(field.text)) risks.add("send");
  }
  return PHONE_RISKS.filter((risk) => risks.has(risk));
}

/**
 * Nothing of a blocked app (name, content, picture) reaches a Bot; only that one is in front. A
 * protected app keeps its name so the Bot can say why it stopped (Pi Bot itself, a permission
 * dialog, the installer); its content is withheld all the same.
 */
export function hideBlockedApp(screen: PhoneScreen): PhoneScreen {
  if (isProtectedPhoneApp(screen.app)) {
    const app = {
      ...(screen.app.id ? { id: screen.app.id } : {}),
      ...(screen.app.name ? { name: screen.app.name } : {}),
    };
    return { phone: screen.phone, app, blocked: true, elements: [], texts: [] };
  }
  if (!screen.blocked && !isBlockedPhoneApp(screen.app)) return screen;
  return { phone: screen.phone, app: {}, blocked: true, elements: [], texts: [] };
}
