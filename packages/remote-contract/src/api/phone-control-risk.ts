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
export const PhoneBlockSchema = z.enum(["finance_app", "secret_field", "unsafe_link"]);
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
const TOGGLE_ROLES = new Set(["switch", "checkbox", "radio", "slider", "seekbar", "toggle"]);
const SEARCH = /search|搜索|查找|搜一搜/i;

// Banking, wallet, payment and password-manager apps are invisible to Bots. Ids cover the common
// apps in China and the US; names catch the rest.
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
  "com.apple.passwords",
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
  /证券|brokerage/i,
  /passwords?\b/i,
  /密码/,
  /1password|bitwarden|lastpass|keepass|dashlane/i,
];
const SECRET_STATES = new Set(["password", "secure", "secret", "obscured"]);
const SECRET_LABEL =
  /密码|验证码|校验码|动态码|口令|password|passcode|\bpin\b|one[- ]time|verification code|security code|\bcvv\b|\bcvc\b|\botp\b|two-factor|2fa/i;
const UNSAFE_SCHEMES =
  /^(?:file|content|data|intent|android-app|javascript|itms-services|shortcuts|workflow):/i;
const PAY_SCHEMES = /^(?:upi|alipays?|paypal|bitcoin|ethereum|weixin:\/\/wxpay|wxpay|cashme):/i;

const normal = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const latin = /^[a-z0-9 ]+$/;
/** English words match whole words; Chinese anywhere in the label. */
function mentions(label: string, keyword: string) {
  const text = normal(label);
  if (!latin.test(keyword)) return text.includes(keyword);
  return new RegExp(`(?:^|[^a-z0-9])${keyword.replace(/ /g, "\\s+")}(?:$|[^a-z0-9])`).test(text);
}
const appId = (app: PhoneScreen["app"]) => app.id?.toLowerCase();

export function isBlockedPhoneApp(app: { id?: string; name?: string }): boolean {
  const id = app.id?.toLowerCase();
  if (id && BLOCKED_PHONE_APP_IDS.includes(id)) return true;
  return !!app.name && BLOCKED_NAMES.some((pattern) => pattern.test(app.name ?? ""));
}

/** A password, passcode or one-time-code field: Bots never type into it. */
export function isSecretField(element: PhoneElement): boolean {
  return (
    element.states.some((state) => SECRET_STATES.has(state.toLowerCase())) ||
    SECRET_LABEL.test(element.text)
  );
}

const isLink = (value: string) => /^[a-z][a-z0-9+.-]*:/i.test(value);

/**
 * The element a step's target names on this read: by number, else the one label equal to the
 * text, else the one label containing it. `ambiguous` lists the candidates.
 */
export function resolvePhoneTarget(
  screen: PhoneScreen,
  target: number | string,
): { element: PhoneElement } | { missing: true } | { ambiguous: PhoneElement[] } {
  if (typeof target === "number") {
    const element = screen.elements.find((item) => item.id === target);
    return element ? { element } : { missing: true };
  }
  const wanted = normal(target);
  const exact = screen.elements.filter((item) => normal(item.text) === wanted);
  const near = exact.length
    ? exact
    : screen.elements.filter((item) => item.text && normal(item.text).includes(wanted));
  if (near.length === 1 && near[0]) return { element: near[0] };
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
    if (!isLink(step.app) && isBlockedPhoneApp({ id: step.app, name: step.app }))
      return "finance_app";
  }
  if (
    screen &&
    step.action !== "home" &&
    step.action !== "open_app" &&
    (screen.blocked || isBlockedPhoneApp(screen.app))
  )
    return "finance_app";
  if (step.action === "type") {
    const field = element ?? screen?.elements.find((item) => item.states.includes("focused"));
    if (field && isSecretField(field)) return "secret_field";
    // Typing with no field in focus could land in a password field the read did not mark.
    if (!field && screen?.elements.some(isSecretField)) return "secret_field";
  }
  return undefined;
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
      if (list.some((keyword) => mentions(label, keyword))) risks.add(risk);
    if (app && STORE_APPS.includes(app) && STORE_INSTALL.some((word) => mentions(label, word)))
      risks.add("install");
    if (element?.role === "link" && !inSettings) risks.add("link");
  }
  if (inSettings) {
    const toggle = !!element && TOGGLE_ROLES.has(element.role.toLowerCase());
    if (
      (step.action === "tap" && (toggle || /^(?:ok|apply|save|确定|保存|应用|好)$/i.test(label))) ||
      (step.action === "swipe" && toggle) ||
      step.action === "type"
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

/** Nothing of a blocked app (name, content, picture) reaches a Bot; only that one is in front. */
export function hideBlockedApp(screen: PhoneScreen): PhoneScreen {
  if (!screen.blocked && !isBlockedPhoneApp(screen.app)) return screen;
  return { phone: screen.phone, app: {}, blocked: true, elements: [], texts: [] };
}
