import { setTimeout as sleep } from "node:timers/promises";
import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import { notDelivered } from "../core/errors.ts";
import type { Point, RawElement, Rect, WindowInfo } from "../core/types.ts";
import { focusedElement } from "./once-guard.ts";
import { near, TEXT_ROLE } from "./secure-input.ts";
import type { ElementFacts } from "./tree.ts";

/**
 * Safari puts a button of its own into fields for personal details once they have the cursor. It
 * offers the person's contacts, passwords and cards, and which of them goes to a page is theirs to
 * choose. So the button is shown as what it is and never pressed.
 *
 * It is told by both signs: it sits in a text field of a page, and it has one of the names WebKit
 * gives it. The place alone would also take a page's own buttons in a field (clear, show password);
 * the name alone a setting that is called the same.
 */
export const AUTOFILL_SHOWN = "AutoFill button, not used";

/** WebKit's names for it in every language of macOS; some do not contain a word for AutoFill. */
const NAMES = new Set(
  [
    "'Vul automatisch in' laden",
    "Auto-completare card credit",
    "Auto-completare info. contact",
    "Auto-completare parolă",
    "Auto-completare parolă puternică",
    "Automatikus kitöltés betöltése",
    "Isi Auto info hubungan",
    "Isi Auto kad kredit",
    "Isi Auto kata laluan",
    "Isi Auto kata laluan kukuh",
    "Isi-Auto info kontak",
    "Isi-Auto kartu kredit",
    "Isi-Auto kata sandi",
    "Isi-Auto kata sandi kuat",
    "Kontaktinformationen automatisch ausfüllen",
    "Kreditkarteninfos automatisch ausfüllen",
    "Passwort automatisch ausfüllen",
    "Starkes Passwort automatisch ausfüllen",
    "a carregar autopreenchimento",
    "auto ispuna kontaktnih informacija",
    "auto ispuna kreditne kartice",
    "auto ispuna lozinki",
    "auto ispuna snažne lozinke",
    "autocompleció de contrasenya",
    "autocompleció de contrasenya segura",
    "autocompleció de dades de contacte",
    "autocompleció de targeta de crèdit",
    "autofyll kontaktinfo",
    "autofyll kreditkort",
    "autofyll lösenord",
    "autofyll starkt lösenord",
    "automatické vyplnenie kontaktných údajov",
    "automatické vyplnenie kreditnej karty",
    "automatické vyplnenie silného hesla",
    "automatické vyplnění hesla",
    "automatické vyplnění kontaktních údajů",
    "automatické vyplnění silného hesla",
    "automatické vypĺňanie hesiel",
    "autopreenchimento de cartão de crédito",
    "autopreenchimento de informação de contacto",
    "autopreenchimento de palavra‑passe",
    "autopreenchimento de palavra‑passe segura",
    "autorrelleno de contraseña",
    "autorrelleno de contraseña segura",
    "autorrelleno de información de contacto",
    "autorrelleno de tarjeta de crédito",
    "autoudfyld adgangskode",
    "autoudfyld kontaktoplysninger",
    "autoudfyld kreditkort",
    "autoudfyld stærk adgangskode",
    "autoutfyll kontaktinfo",
    "autoutfyll kredittkort",
    "autoutfyll passord",
    "autoutfyll sterkt passord",
    "cargando autorrelleno",
    "carico inserimento automatico",
    "carregando Preenchimento Automático",
    "carregant l’autocompleció",
    "chargement du remplissage auto.",
    "chargement du remplissage automatique",
    "contact info AutoFill",
    "credit card AutoFill",
    "dane karty kredytowej",
    "erős jelszó automatikus kitöltése",
    "güçlü parolayı otomatik doldur",
    "hitelkártya automatikus kitöltése",
    "indlæser Autoudfyld",
    "informacja o kontakcie",
    "inserimento automatico carta di credito",
    "inserimento automatico informazioni contatto",
    "inserimento automatico password",
    "inserimento automatico password sicura",
    "jelszó automatikus kitöltése",
    "kişi bilgilerini otomatik doldur",
    "kontaktinformációk automatikus kitöltése",
    "kredi kartı bilgilerini otomatik doldur",
    "ladataan automaattista täyttöä",
    "laster inn autoutfylling",
    "loading AutoFill",
    "läser in Autofyll",
    "memuat Isi-Auto",
    "memuatkan Isi Auto",
    "nalaganje samodejnega izpolnjevanja",
    "načítají se data pro vyplnění",
    "načítavajú sa dáta pre AutoFill",
    "otomatik doldurma yükleniyor",
    "parolayı otomatik doldur",
    "password AutoFill",
    "preencher senha",
    "preenchimento automático da senha forte",
    "preenchimento automático das informações de contato",
    "preenchimento automático de cartão de crédito",
    "remplissage auto. de la carte de crédit",
    "remplissage auto. des coordonnées",
    "remplissage auto. du mot de passe",
    "remplissage auto. du mot de passe robuste",
    "remplissage automatique des cartes bancaires",
    "remplissage automatique des informations de contact",
    "remplissage automatique des mots de passe",
    "remplissage automatique des mots de passe robustes",
    "samodejno izpolnjevanje gesel",
    "samodejno izpolnjevanje kreditne kartice",
    "samodejno izpolnjevanje močnih gesel",
    "samodejno izpolnjevanje podatkov za stik",
    "silne hasło",
    "strong password AutoFill",
    "täytä luottokortti automaattisesti",
    "täytä salasana automaattisesti",
    "täytä vahva salasana automaattisesti",
    "täytä yhteystiedot automaattisesti",
    "tự động điền mật khẩu",
    "tự động điền mật khẩu mạnh",
    "tự động điền thông tin liên hệ",
    "tự động điền thẻ tín dụng",
    "učitavanje Auto ispune",
    "vul contactinfo automatisch in",
    "vul creditcard automatisch in",
    "vul sterk wachtwoord automatisch in",
    "vul wachtwoord automatisch in",
    "vyplnění údajů z platební karty",
    "wczytuję wypełnianie",
    "wypełnianie haseł",
    "încărcare Auto‑completare",
    "đang tải Tự động điền",
    "αυτοσυμπλήρωση ισχυρού συνθηματικού",
    "αυτοσυμπλήρωση στοιχείων επικοινωνίας",
    "αυτοσυμπλήρωση στοιχείων πιστωτικής κάρτας",
    "αυτοσυμπλήρωση συνθηματικού",
    "φόρτωση της Αυτοσυμπλήρωσης…",
    "автозаповнення контактної інформації",
    "автозаповнення кредитної картки",
    "автозаповнення надійним паролем",
    "автозаповнення пароля",
    "автозаполнить данные контакта",
    "автозаполнить данные кредитной карты",
    "автозаполнить надежный пароль",
    "автозаполнить пароль",
    "завантаження автозаповнення",
    "загрузка данных для автозаполнения",
    "טוען את המילוי האוטומטי",
    "מילוי אוטומטי של הסיסמה",
    "מילוי אוטומטי של סיסמה חזקה",
    "מילוי אוטומטי של פרטי איש הקשר",
    "מילוי אוטומטי של פרטי כרטיס האשראי",
    "التعبئة التلقائية لكلمة السر",
    "التعبئة التلقائية لكلمة السر القوية",
    "تعبئة تلقائية لبطاقة الائتمان",
    "تعبئة تلقائية لمعلومات جهة الاتصال",
    "يجري تحميل التعبئة التلقائية",
    "ऑटोफ़िल लोड किया जा रहा है",
    "क्रेडिट कार्ड ऑटोफ़िल",
    "पासवर्ड ऑटोफ़िल",
    "मज़बूत पासवर्ड ऑटोफ़िल",
    "संपर्क जानकारी ऑटोफ़िल",
    "การป้อนข้อมูลติดต่อโดยอัตโนมัติ",
    "การป้อนข้อมูลบัตรเครดิตโดยอัตโนมัติ",
    "การป้อนรหัสผ่านที่ปลอดภัยสูงโดยอัตโนมัติ",
    "การป้อนรหัสผ่านโดยอัตโนมัติ",
    "กำลังโหลดการป้อนอัตโนมัติ",
    "„Automatisch ausfüllen“ laden",
    "クレジットカードを自動入力",
    "パスワードを自動入力",
    "信用卡自動填寫",
    "密碼自動填寫",
    "強力なパスワードを自動入力",
    "正在加载自动填充",
    "正在載入自動填寫",
    "聯絡資訊自動填寫",
    "自动填充信用卡",
    "自动填充密码",
    "自动填充强密码",
    "自动填充联系人信息",
    "自動入力の読み込み",
    "自動填寫密碼",
    "自動填寫聯絡人資料",
    "連絡先情報を自動入力",
    "高強度密碼自動填寫",
    "강력한 암호 자동 완성",
    "신용카드 자동 완성",
    "암호 자동 완성",
    "연락처 정보 자동 완성",
    "자동 완성 로드 중",
  ].map(plain),
);

function plain(name: string) {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\-\u2010\u2011\p{Cf}]+/gu, " ")
    .trim();
}

const contains = (r: Rect, at: Point) =>
  at.x >= r.x && at.y >= r.y && at.x < r.x + r.width && at.y < r.y + r.height;

const BUTTON = /^(?:AX)?Button$/i;

const isAutofillName = (label: string) => NAMES.has(plain(label));

export function isAutofillButton(
  e: RawElement,
  label: string | undefined,
  raw: RawElement[],
  byIndex: Map<number, RawElement>,
): boolean {
  if (!label || !BUTTON.test(e.role) || !isAutofillName(label)) return false;
  let inField = false;
  let inPage = false;
  for (let at = e.parentIndex; at !== undefined && !inPage; ) {
    const up = byIndex.get(at);
    if (up?.role === "AXWebArea") inPage = true;
    else if (up && isField(up)) inField = true;
    at = up?.parentIndex;
  }
  const f = e.frame;
  if (!inPage) return false;
  if (inField || !f) return true;
  const middle = { x: f.x + f.width / 2, y: f.y + f.height / 2 };
  return raw.some((field) => isField(field) && field.frame && contains(field.frame, middle));
}

const isField = (e: Pick<RawElement, "role">) =>
  TEXT_ROLE.test(e.role) && !/StaticText/i.test(e.role);

export const refuseAutofill = () => notDelivered("unsupported", "autofill_button_not_used");

const known = (ctx: ServiceContext, window: WindowInfo) => [
  ...(ctx.elements.get(windowKey(window))?.facts.values() ?? []),
];

/** Whether the point is at an end of a page's text field, where the button appears. */
function atFieldEnd(at: Point, fields: ElementFacts[]) {
  return fields.some(({ role, frame: f, chain }) => {
    if (!f || !isField({ role }) || !contains(f, at)) return false;
    if (chain && !chain.some((up) => up.startsWith("AXWebArea"))) return false;
    return nearEnd(f, at);
  });
}

function nearEnd(f: Rect, at: Point) {
  const end = Math.min(f.height, 40) * 1.5;
  return at.x >= f.x + f.width - end || at.x <= f.x + end;
}

/** How long the button may take to appear once the field has the keyboard. */
const APPEARS_MS = 300;
const APPEARS_POLL_MS = 40;

/**
 * Refuses a click on it. The button comes and goes with the cursor, so the field at the point is
 * asked itself; a read of the window can end before it. Without an answer the window is read
 * (`read`).
 *
 * The first half of a double-click brings the button up, and the second would press it. So near the
 * end of a field without the keyboard, the field gets it first and is looked at again.
 */
export async function assertNotAutofillAt(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  at: Point,
  twice: boolean,
  read: () => Promise<unknown>,
) {
  if (ctx.driver.platform !== "darwin") return;
  const ask = async (focus: boolean) => {
    const field = await ctx.driver.fieldAt?.(window, at, focus, call.signal).catch(() => undefined);
    call.signal.throwIfAborted();
    if (field?.buttons.some((b) => isAutofillName(b.label) && contains(b.frame, at)))
      throw refuseAutofill();
    return field;
  };
  const field = await ask(false);
  if (!field) {
    const seen = () =>
      known(ctx, window).some((f) => f.autofill && f.frame && contains(f.frame, at));
    // The last read may be old: the page can have scrolled since.
    if (seen() || atFieldEnd(at, known(ctx, window))) await read();
    if (seen()) throw refuseAutofill();
    return;
  }
  if (!twice || field.focused || !nearEnd(field.frame, at)) return;
  const since = performance.now();
  let now = await ask(true);
  for (;;) {
    // Focusing it can scroll the page: the point would then be somewhere else.
    if (!now || !near(now.frame, field.frame))
      throw notDelivered("target_moved", "take_a_new_screenshot");
    if (performance.now() - since > APPEARS_MS) return;
    await sleep(APPEARS_POLL_MS, undefined, { signal: call.signal });
    now = await ask(false);
  }
}

/** Keys that move in a list or take an entry from it; with command or control they are shortcuts. */
const PICKS = /^(?:return|enter|tab|up|down|left|right|arrow(?:up|down|left|right))$/i;

/**
 * Refuses keys that could choose an entry while the system's AutoFill panel is open over the field.
 * Typing goes on: it changes the field, not the choice.
 */
export async function assertNoAutofillPanel(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  keys: { text?: string | undefined; combo?: string[] | undefined },
) {
  const picks =
    /[\r\n\t]/.test(keys.text ?? "") ||
    (PICKS.test(keys.combo?.at(-1) ?? "") &&
      (keys.combo ?? []).slice(0, -1).every((key) => /^shift$/i.test(key)));
  if (!picks || !ctx.driver.autofillPanel) return;
  // No answer is no panel: refusing every return over it would stop all forms.
  const open = await ctx.driver.autofillPanel(window, call.signal).catch(() => false);
  call.signal.throwIfAborted();
  if (open) throw notDelivered("unsupported", "autofill_panel_open");
}

/** Refuses keys that would go to it: space or return on a focused button presses it. */
export async function assertNotAutofillFocused(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
) {
  if (!known(ctx, window).some((f) => f.autofill)) return;
  if ((await focusedElement(ctx, call, window)).element?.facts.autofill) throw refuseAutofill();
}
