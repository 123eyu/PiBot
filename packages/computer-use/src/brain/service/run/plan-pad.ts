import type { ComputerElement } from "@pibot/computer-use-contract/full";
import { WEB_ROLE } from "./computer-observe.ts";
import { openDialogs } from "./plan-target.ts";

/**
 * Keys that are meant to be pressed one after another: a number pad that fills a display, and the
 * two buttons that count one number up and down. Each press shows in the window at once, which is
 * what allows the next one. Told by how they are built, never by the app; a pad that takes a code
 * or dials a number, and anything in a page, is none.
 */
export type PadKey = { id: string } & (
  | { kind: "digit" | "point" | "sign"; key: string }
  | { kind: "more" | "less"; number: string }
);

const BUTTON = /^(?:AX)?(?:push ?)?button$/i;
const DIGIT = /^\d$/;
const POINT = /^(?:[.,]|(?:decimal )?point|decimal(?: separator)?|小数点|小數點)$/i;
const SIGNS: readonly [string, RegExp][] = [
  ["+", /^(?:\+|add|plus|加)$/i],
  ["-", /^(?:[-−–]|subtract|minus|减|減)$/i],
  ["*", /^(?:[*×]|multiply|times|乘)$/i],
  ["/", /^(?:[/÷]|divide|除)$/i],
];
const MORE = /^(?:\+|more|plus|increase|increment|增加|加)$/i;
const LESS = /^(?:[-−–]|less|minus|decrease|decrement|减少|減少|减|減)$/i;
const NUMBER = /^[-−]?\d[\d.,\s\u00a0]*$/;

/** A window that asks for a code or belongs to a call: its keys do more than fill a display. */
const CODE =
  /\b(?:pin|code|passcode|password|verification|authenticat\w*|unlock|otp|one[- ]time|sign[- ]?in|log[- ]?in|phone number|extension|dial ?pad|incoming|voicemail)\b|登录|登錄|登入|动态码|電話號碼|电话号码|手机号|手機號|分机|分機|语音信箱|密码|密碼|口令|验证|驗證|校验码|解锁|解鎖|暗証|認証|パスコード|암호|인증/i;
const CALLS =
  /^(?:#|hash|pound|number sign|井号|井號|(?:start |end |video |audio )?call(?: .*)?|phone|dial|redial|hang ?up|answer|mute|呼叫|拨打|撥打|拨号|撥號|通话|通話|挂断|掛斷|接听|接聽|静音|靜音|発信|통화)$/i;

const plain = (text: string | undefined) =>
  (text ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
const shown = (e: ComputerElement) => plain(e.value) || plain(e.name);

/** What rules every such key out, whatever it looks like. The read must be a complete one. */
const elsewhere = (elements: readonly ComputerElement[]) =>
  // A page counts before it shows anything, too.
  elements.some((e) => WEB_ROLE.test(e.role)) ||
  openDialogs(elements).length > 0 ||
  elements.some(
    (e) =>
      e.secure ||
      (!BUTTON.test(e.role) && (MASKED.test(plain(e.value)) || MASKED.test(plain(e.name)))) ||
      CODE.test(plain(e.name)) ||
      (!BUTTON.test(e.role) && CODE.test(plain(e.value))) ||
      (BUTTON.test(e.role) && CALLS.test(plain(e.name))),
  );

/** Dots or stars in place of what was entered: a code, whatever the window says. */
const MASKED = /^[•●∙*＊○◦_\s-]*[•●∙*＊○◦][•●∙*＊○◦_\s-]*$/;

const near = (a: number, b: number, part: number) => Math.abs(a - b) <= Math.max(a, b) * part;

type Box = NonNullable<ComputerElement["bounds"]>;

/** The digits of a number pad: three or more in at least two rows. One row can be page numbers. */
const padOf = (buttons: readonly ComputerElement[]) => {
  const digits = buttons.filter((e) => DIGIT.test(plain(e.name)));
  const [first] = digits;
  const high = first?.bounds?.height ?? 0;
  const top = first?.bounds?.y ?? 0;
  const rows = digits.some((e) => e.bounds && Math.abs(e.bounds.y - top) > high / 2);
  return rows && new Set(digits.map((e) => plain(e.name))).size >= 3 ? digits : undefined;
};
/** Among the digits or right next to them; a "+" elsewhere in the window is another button. */
const atPad = (at: Box, digits: readonly ComputerElement[]) =>
  digits.some(({ bounds: d }) => {
    if (!d) return false;
    const gap = (from: number, size: number, other: number, wide: number) =>
      Math.max(from - (other + wide), other - (from + size), 0);
    return (
      gap(at.x, at.width, d.x, d.width) <= d.width / 2 &&
      gap(at.y, at.height, d.y, d.height) <= d.height / 2
    );
  });

export function padKey(elements: readonly ComputerElement[], id: string): PadKey | undefined {
  const key = elements.find((e) => e.id === id);
  const at = key?.bounds;
  if (!key || !at || !BUTTON.test(key.role) || key.enabled === false || elsewhere(elements))
    return undefined;
  const byId = new Map(elements.map((e) => [e.id, e]));
  const name = plain(key.name);
  // Its row, and what holds the rows; further out are other parts of the window.
  let around: string | undefined = key.parent;
  for (let up = 0; around && up < 3; up++, around = byId.get(around)?.parent) {
    const group = around;
    const inside = elements.filter((e) => {
      let parent = e.parent;
      for (let i = 0; parent && i < 4; i++) {
        if (parent === group) return true;
        parent = byId.get(parent)?.parent;
      }
      return false;
    });
    const buttons = inside.filter((e) => BUTTON.test(e.role) && e.bounds);
    const alike = buttons.filter(
      (e) =>
        e.bounds &&
        near(e.bounds.height, at.height, 0.3) &&
        // The key for zero is often two wide.
        (near(e.bounds.width, at.width, 0.3) ||
          near(e.bounds.width, at.width * 2, 0.2) ||
          near(e.bounds.width * 2, at.width, 0.2)),
    );
    const pad = padOf(alike);
    if (pad && atPad(at, pad)) {
      if (pad.filter((e) => plain(e.name) === name).length > 1) return undefined;
      const signs = new Set(
        alike
          .filter((e) => e.bounds && atPad(e.bounds, pad))
          .flatMap((e) => SIGNS.filter(([, words]) => words.test(plain(e.name))).map(([s]) => s)),
      );
      // A star with no sign of arithmetic is a telephone's; "×" is never one.
      const star = alike.some((e) => e.bounds && plain(e.name) === "*" && atPad(e.bounds, pad));
      if (star && signs.size === 1) return undefined;
      const sign = SIGNS.find(([, words]) => words.test(name));
      if (DIGIT.test(name)) return { id, kind: "digit", key: name };
      if (POINT.test(name)) return { id, kind: "point", key: "." };
      return sign ? { id, kind: "sign", key: sign[0] } : undefined;
    }
    // The signs of a pad elsewhere in the window are no part of a pair.
    const apart = buttons.filter((e) => !(pad && e.bounds && atPad(e.bounds, pad)));
    const up1 = apart.filter((e) => MORE.test(plain(e.name)));
    const down = apart.filter((e) => LESS.test(plain(e.name)));
    if (!up1.length || !down.length) continue;
    const [more, less] = [up1[0], down[0]];
    if (up1.length !== 1 || down.length !== 1 || !more?.bounds || !less?.bounds) return undefined;
    if (key !== more && key !== less) return undefined;
    const number = numberBeside(inside, more.bounds, less.bounds);
    return number && { id, kind: key === more ? "more" : "less", number: number.id };
  }
  return undefined;
}

/** The one number that sits between or right next to the pair, in line with it. */
function numberBeside(elements: readonly ComputerElement[], a: Box, b: Box) {
  if (!near(a.width, b.width, 0.3) || !near(a.height, b.height, 0.3)) return undefined;
  const reach = Math.max(a.width, a.height) * 4;
  const box = {
    left: Math.min(a.x, b.x),
    top: Math.min(a.y, b.y),
    right: Math.max(a.x + a.width, b.x + b.width),
    bottom: Math.max(a.y + a.height, b.y + b.height),
  };
  const wide = box.right - box.left;
  const high = box.bottom - box.top;
  // Side by side or one above the other, with room for a number and no more.
  if (Math.min(wide, high) > Math.max(a.width, a.height) * 1.5 || Math.max(wide, high) > reach)
    return undefined;
  const found = elements.filter((e) => {
    const at = e.bounds;
    if (!at || BUTTON.test(e.role) || !NUMBER.test(shown(e))) return false;
    const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
    const gap = Math.max(a.width, a.height) * 1.5;
    return (
      x >= box.left - gap &&
      x <= box.right + gap &&
      y >= box.top - gap / 3 &&
      y <= box.bottom + gap / 3
    );
  });
  return found.length === 1 ? found[0] : undefined;
}

const amount = (e: ComputerElement | undefined) => {
  const text = e ? shown(e) : "";
  return NUMBER.test(text) ? Number(text.replace("−", "-").replace(/[,\s]/g, "")) : Number.NaN;
};
const ENDS: Record<string, RegExp> = {
  ".": /[.,]$/,
  "+": /\+$/,
  "-": /[-−–]$/,
  "*": /[*×x]$/i,
  "/": /[/÷]$/,
};

/**
 * What a press did, from the whole window before and after it. "fits": what is displayed changed
 * the way this key changes it, and the key is still what it was. "none": nothing displayed changed
 * yet. Everything else is "other", and nothing more may be pressed on the strength of the plan.
 */
export function answers(
  key: PadKey,
  before: readonly ComputerElement[],
  after: readonly ComputerElement[],
): "fits" | "none" | "other" {
  const still = padKey(after, key.id);
  if (still?.kind !== key.kind) return "other";
  const was = new Map(before.map((e) => [e.id, e]));
  if ("number" in key) {
    const [old, now] = [
      amount(was.get(key.number)),
      amount(after.find((e) => e.id === key.number)),
    ];
    if (old === now) return "none";
    return (key.kind === "more" ? now > old : now < old) ? "fits" : "other";
  }
  const changed = after.filter((e) => {
    const old = was.get(e.id);
    return old && !BUTTON.test(e.role) && /\d/.test(shown(e)) && shown(old) !== shown(e);
  });
  if (!changed.length) return "none";
  const ends = (e: ComputerElement) => {
    const text = shown(e).replace(/[\s\u00a0\u200e\u200f\u2068\u2069]/g, "");
    return key.kind === "digit" ? text.endsWith(key.key) : !!ENDS[key.key]?.test(text);
  };
  return changed.every(ends) ? "fits" : "other";
}
