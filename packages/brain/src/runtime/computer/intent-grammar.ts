import { isAppName } from "../tools/desktop-request.ts";

/**
 * Messages that are one fixed computer command and nothing else ("往下滚一下", "open Safari
 * please"), which can run without a model call. Pure text matching: whether an app of that name
 * exists, which app a page command means and whether it may be operated is decided by the computer
 * capability. Anything with a second thought in it does not match and goes to the model.
 */
export type InstantCommand =
  /**
   * `said`: the complete literal app slot spoken (unquoted when whole-quoted), kept before cutting
   * articles or "app"/"应用" so the caller can detect conflicts or re-match with installed apps.
   * `front`: "switch to" asks to see the app; opening stays in the background.
   * `provisional`: unreviewed or cut app name matched without an installed-apps list to confirm it.
   */
  | { kind: "open_app"; app: string; said: string; front?: true; provisional?: true }
  | { kind: "scroll"; direction: "up" | "down" | "top" | "bottom" }
  | { kind: "page"; action: "back" | "forward" | "reload" | "new_tab" };

/** Fixed volume commands that can run without a model call; `set` is capped at `VOLUME_DIRECT_MAX`. */
export type VolumeIntent =
  | { kind: "volume"; action: "up" | "down" | "mute" | "unmute" }
  | { kind: "volume"; action: "set"; level: number };

export type IntentCommand = InstantCommand | VolumeIntent;

/**
 * One installed app in the optional installed-apps list: either a single name, or a group of names
 * belonging to the same app (display name first, followed by localized names and aliases).
 */
export type InstalledApp = string | readonly string[];

export interface AppAliasEntry {
  /** Canonical name returned when an alias or reviewed recognition error is spoken. */
  readonly canonical: string;
  /** Official names kept with their own spelling when matched whole (case-insensitively). */
  readonly names: readonly string[];
  /** Spoken aliases and reviewed ASR misrecognitions mapped to `canonical`. */
  readonly aliases?: readonly string[];
  /**
   * Cross-locale names checked against `installedApps` without making those spellings match
   * lowercase unreviewed English words (e.g. ZH "邮件" -> installed "Mail", while "open mail" stays
   * with `isAppName`).
   */
  readonly installedNames?: readonly string[];
  /** Only matches when an app/window noun ("应用", "窗口", "app", "window") was spoken. */
  readonly requireAppWord?: true;
}

export interface OpenFrame {
  /** Must consume the whole polite-stripped utterance and expose a named `app` group. */
  readonly pattern: RegExp;
  /** True when the phrasing asks to bring the app to the front ("switch to", "切到"). */
  readonly front?: true;
  /**
   * When true, bare targets without an app/window word ("回到日历") only match reviewed app names;
   * explicit app/window frames ("回到日历那个窗口") still match any exact installed app.
   */
  readonly requireReviewedWithoutAppWord?: true;
}

export interface FixedPhrase<T> {
  readonly command: T;
  readonly pattern: RegExp;
  /** Only matches when a page or browser scope affix ("这页", "浏览器", "in the browser") was stripped. */
  readonly requirePageScope?: true;
  /** Only matches when an explicit browser scope affix ("浏览器", "in the browser") was stripped. */
  readonly requireBrowserScope?: true;
}

export interface ScopeAffix {
  /** Optional page/browser object stripped around scroll or page commands only. */
  readonly pattern: RegExp;
  readonly kinds: readonly ("scroll" | "page")[];
  /** True when the affix names the browser itself ("浏览器", "in the browser"). */
  readonly browser?: true;
}

export interface PoliteQuestionRule {
  readonly before: RegExp;
  readonly after?: RegExp;
  /** Rewrites a leading command gerund ("opening" -> "open") for "would you mind ...ing". */
  readonly rewriteLeadingGerund?: Readonly<Record<string, string>>;
}

export interface VolumeSetFrame {
  readonly pattern: RegExp;
  /**
   * Minimum integer value required when no percent sign/word was spoken
   * (e.g. 10 so "声音二" and bare "Volume two" stay with the model).
   */
  readonly minBareLevel?: number;
}

export type VolumeSetRule = RegExp | VolumeSetFrame;

export interface NumberPack {
  readonly percentPrefix?: readonly string[];
  readonly percentSuffix?: readonly string[];
  /** Direct whole-word values (0..100). */
  readonly exact?: Readonly<Record<string, number>>;
  /** Compound tens + units (e.g. "thirty-five"). */
  readonly tens?: Readonly<Record<string, number>>;
  readonly units?: Readonly<Record<string, number>>;
  /** Positional base-10 marker (e.g. "十") with allowed leading/trailing digit maps. */
  readonly tenChar?: string;
  readonly tenDigits?: Readonly<Record<string, number>>;
}

/**
 * Pure language data consumed by `matchIntent`. Adding a new language requires only adding a new
 * reviewed pack, never changing the matcher itself.
 */
export interface IntentPack {
  readonly id: string;
  /** Greetings allowed right before the Bot's name ("嘿", "hey"). */
  readonly wakeWords: readonly string[];
  /** Leading hesitation fillers stripped before matching ("嗯，", "um "). */
  readonly fillers: readonly RegExp[];
  /** Polite request questions where a trailing `?` is still a command ("Could you ...?"). */
  readonly politeQuestions: readonly PoliteQuestionRule[];
  /** Polite prefixes stripped from the start of the utterance. */
  readonly politeBefore: readonly RegExp[];
  /** Polite suffixes stripped from the end of the utterance. */
  readonly politeAfter: readonly RegExp[];
  /** Polite phrases removable anywhere outside quotes (e.g. "for me", "for a moment", "给我"). */
  readonly politeInfixes?: readonly RegExp[];
  /**
   * Attached trailing particles (e.g. Chinese "吧") that may also end a real app name ("百度贴吧").
   * Tried AFTER the whole utterance so whole names win before any particle is cut.
   */
  readonly trailingParticles?: readonly RegExp[];
  /** Trailing app-kind nouns stripped before checking the app name ("应用", "app"). */
  readonly appSuffixes: readonly RegExp[];
  /** Leading articles stripped from an unquoted app name ("the ", "my "). */
  readonly appPrefixes: readonly RegExp[];
  /** Whole-sentence guards (negation, correction, condition, report, question, second order). */
  readonly sentenceReject?: readonly RegExp[];
  /** Optional page/browser objects around scroll and page commands ("浏览器前进一下", "in the browser"). */
  readonly scopeAffixes?: readonly ScopeAffix[];
  /** Patterns that disqualify an unreviewed string from being a plain app name. */
  readonly appSlotReject: readonly RegExp[];
  /** Generic or anaphoric words that never name a concrete installed app ("刚才那个", "that"). */
  readonly genericAppTargets: ReadonlySet<string>;
  readonly scrollPhrases: readonly FixedPhrase<Extract<InstantCommand, { kind: "scroll" }>>[];
  readonly pagePhrases: readonly FixedPhrase<Extract<InstantCommand, { kind: "page" }>>[];
  readonly volumePhrases: readonly FixedPhrase<
    Extract<VolumeIntent, { action: "up" | "down" | "mute" | "unmute" }>
  >[];
  /** Patterns matching the whole utterance with a named `level` group. */
  readonly volumeSetFrames: readonly VolumeSetRule[];
  readonly openFrames: readonly OpenFrame[];
  readonly numbers: NumberPack;
  readonly apps: readonly AppAliasEntry[];
  /** Reviewed multi-char CJK tokens that may be rejoined across ASR spaces ("打 开" -> "打开"). */
  readonly cjkTokens?: readonly string[];
}

/** Above 80% the person must go through the model path, same ceiling as `device-levels.ts`. */
export const VOLUME_DIRECT_MAX = 80;

const MAX_CHARS = 80;
const MAX_APP_CHARS = 36;
const MAX_APP_WORDS = 4;
const MAX_CJK_APP_CHARS = 10;

const WHOLE_QUOTED = /^(?:"[^"]+"|'[^']+'|“[^”]+”|‘[^’]+’|「[^」]+」|『[^』]+』|《[^》]+》)$/;
const INNER_QUOTED = /^(?:"([^"]+)"|'([^']+)'|“([^”]+)”|‘([^’]+)’|「([^」]+)」|『([^』]+)』)$/;
const HAS_QUOTE = /["'“”‘’「」『』《》]/;
const FORBIDDEN_APP_CHARS = /[,;:?!。、()[\]{}\\/~@#$%^*=<>'"“”‘’「」『』《》]/;
const ONLY_DIGITS = /^\d+$/;
const CJK_ONLY = /^[\u3400-\u9fff]+$/;
const SINGLE_CJK_SPACED =
  /(?<![\u3400-\u9fff])[\u3400-\u9fff](?:\s+[\u3400-\u9fff])+(?![\u3400-\u9fff])/g;
const HAS_CJK_SPACE = /[\u3400-\u9fff]\s+[\u3400-\u9fff]/;
const CJK_SPACED_SPAN = /[\u3400-\u9fff]+(?:\s+[\u3400-\u9fff]+)+/g;
const HAS_LATIN_END = /[a-z0-9]$/i;
const STARTS_LATIN = /^[a-z0-9]/i;
const ASCII_INT = /^(?:0|[1-9]\d{0,2})$/;
const EDGE_DASH = /^[-−–—‐‑‒]|[-−–—‐‑‒]$/;
const PI_BOT_NAME = /^pi(?:\s+bot)?$/i;
const HEY_PIE_PREFIX = /^(?:hey|hi)[,\s]+pie(?![a-z0-9])[,:\s]*/i;
const BOT_VOCATIVE_HEAD = /^[呀啊呐啦](?![a-z0-9])/i;
const BOT_VOCATIVE_TAIL = /[呀啊呐啦]$/;
const REPEAT_SPLIT = /\s*(?:[,;!。、]|\.(?=\s))\s*/;
const EXACT_SPACE_REPEAT = /^(.+?)\s+\1$/i;

/** Collapses ASR spaces between single Chinese characters ("打 开 微 信" -> "打开微信"). */
function collapseSingleCjkSpaces(text: string): string {
  return text.replace(SINGLE_CJK_SPACED, (run) => run.replace(/\s+/g, ""));
}

/**
 * Rejoins partly spaced Chinese ("微 信", "打 开微信", "四 十 二") only when the joined substring
 * spanning the space is a reviewed token, reviewed/installed app name, or valid Chinese number.
 */
function collapseReviewedCjkSpaces(
  text: string,
  index: PackIndex,
  installed: InstalledIndex | undefined,
): string {
  if (!HAS_CJK_SPACE.test(text)) return text;
  const maxLen = Math.max(index.maxCjkTokenLen, installed?.maxCjkLen ?? 0);
  if (maxLen < 2) return text;
  return text.replace(CJK_SPACED_SPAN, (span) => {
    const parts = span.split(/\s+/);
    if (parts.length < 2) return span;
    const joined = parts.join("");
    const gapPositions: number[] = [];
    let pos = 0;
    for (let i = 0; i < parts.length - 1; i++) {
      pos += (parts[i] ?? "").length;
      gapPositions.push(pos);
    }
    const removeGap = new Set<number>();
    for (const gap of gapPositions) {
      const startMin = Math.max(0, gap - maxLen + 1);
      for (let start = startMin; start < gap; start++) {
        const endMax = Math.min(joined.length, start + maxLen);
        for (let end = gap + 1; end <= endMax; end++) {
          const piece = joined.slice(start, end);
          if (
            index.cjkJoinTokens.has(piece) ||
            (installed?.cjkNames.has(piece) && !index.genericAppTargets.has(piece))
          ) {
            for (const g of gapPositions) {
              if (g > start && g < end) removeGap.add(g);
            }
          }
        }
      }
    }
    if (!removeGap.size) return span;
    let out = parts[0] ?? "";
    pos = out.length;
    for (let i = 1; i < parts.length; i++) {
      const part = parts[i] ?? "";
      out += removeGap.has(pos) ? part : ` ${part}`;
      pos += part.length;
    }
    return out;
  });
}

/** How a spoken or typed name and an app's own name are compared: whole, never in part. */
export function appNameKey(name: string): string {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\.app$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

interface ReviewedName {
  readonly app: string;
  readonly requireAppWord?: true;
}

interface PackIndex {
  readonly wakeWords: readonly string[];
  readonly fillers: readonly RegExp[];
  readonly politeQuestions: readonly PoliteQuestionRule[];
  readonly politeAffixes: readonly RegExp[];
  readonly politeInfixes: readonly RegExp[];
  readonly trailingParticles: readonly RegExp[];
  readonly appSuffixes: readonly RegExp[];
  readonly appPrefixes: readonly RegExp[];
  readonly sentenceReject: readonly RegExp[];
  readonly scopeAffixes: readonly ScopeAffix[];
  readonly appSlotReject: readonly RegExp[];
  readonly genericAppTargets: ReadonlySet<string>;
  /** Official names kept apart from aliases so quoted names are never replaced by an alias. */
  readonly officialByPack: ReadonlyMap<string, ReadonlyMap<string, ReviewedName>>;
  readonly allOfficial: ReadonlyMap<string, ReviewedName>;
  readonly aliasByPack: ReadonlyMap<string, ReadonlyMap<string, ReviewedName>>;
  readonly allAliases: ReadonlyMap<string, ReviewedName>;
  /** Reviewed CJK tokens, app names, aliases and Chinese numbers eligible for partial-space join. */
  readonly cjkJoinTokens: ReadonlySet<string>;
  readonly maxCjkTokenLen: number;
}

interface InstalledGroup {
  readonly id: number;
  readonly display: string;
  readonly displayKey: string;
}

interface InstalledEntry {
  readonly group: InstalledGroup;
  readonly name: string;
}

interface InstalledIndex {
  /** Keyed by `appNameKey(name)`; `null` means more than one installed app group shares the key. */
  readonly byKey: ReadonlyMap<string, InstalledEntry | null>;
  /** Pure-CJK installed app names (length >= 2) eligible for partial-space joining. */
  readonly cjkNames: ReadonlySet<string>;
  readonly maxCjkLen: number;
}

function buildInstalledIndex(installedApps?: readonly InstalledApp[]): InstalledIndex | undefined {
  if (installedApps === undefined) return undefined;
  const byKey = new Map<string, InstalledEntry | null>();
  const cjkNames = new Set<string>();
  let maxCjkLen = 0;
  let nextId = 0;
  for (const entry of installedApps) {
    const names = typeof entry === "string" ? [entry] : entry;
    const valid: { trimmed: string; key: string }[] = [];
    for (const raw of names) {
      const trimmed = raw.trim();
      const key = appNameKey(trimmed);
      if (!key) continue;
      valid.push({ trimmed, key });
    }
    const first = valid[0];
    if (!first) continue;
    const group: InstalledGroup = { id: nextId++, display: first.trimmed, displayKey: first.key };
    const seenKeys = new Set<string>();
    for (const { trimmed, key } of valid) {
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        byKey.set(key, byKey.has(key) ? null : { group, name: trimmed });
      }
      if (CJK_ONLY.test(trimmed) && trimmed.length >= 2) {
        cjkNames.add(trimmed);
        if (trimmed.length > maxCjkLen) maxCjkLen = trimmed.length;
      }
    }
  }
  return { byKey, cjkNames, maxCjkLen };
}

const INDEX_CACHE = new WeakMap<readonly IntentPack[], PackIndex>();

function indexPacks(packs: readonly IntentPack[]): PackIndex {
  const cached = INDEX_CACHE.get(packs);
  if (cached) return cached;

  const wakeWords = [
    ...new Set(packs.flatMap((pack) => pack.wakeWords.map((w) => w.toLowerCase()))),
  ].sort((a, b) => b.length - a.length);
  const fillers = packs.flatMap((pack) => pack.fillers);
  const politeQuestions = packs.flatMap((pack) => pack.politeQuestions);
  const politeAffixes = packs.flatMap((pack) => [...pack.politeBefore, ...pack.politeAfter]);
  const politeInfixes = packs.flatMap((pack) => pack.politeInfixes ?? []);
  const trailingParticles = packs.flatMap((pack) => pack.trailingParticles ?? []);
  const appSuffixes = packs.flatMap((pack) => pack.appSuffixes);
  const appPrefixes = packs.flatMap((pack) => pack.appPrefixes);
  const sentenceReject = packs.flatMap((pack) => pack.sentenceReject ?? []);
  const scopeAffixes = packs.flatMap((pack) => pack.scopeAffixes ?? []);
  const appSlotReject = packs.flatMap((pack) => pack.appSlotReject);
  const genericAppTargets = new Set(
    packs.flatMap((pack) => [...pack.genericAppTargets].map((t) => appNameKey(t))),
  );
  const officialByPack = new Map<string, Map<string, ReviewedName>>();
  const allOfficial = new Map<string, ReviewedName>();
  const aliasByPack = new Map<string, Map<string, ReviewedName>>();
  const allAliases = new Map<string, ReviewedName>();
  const cjkJoinTokens = new Set<string>();
  const addCjk = (token: string) => {
    if (CJK_ONLY.test(token) && token.length >= 2) cjkJoinTokens.add(token);
  };

  for (const pack of packs) {
    for (const token of pack.cjkTokens ?? []) addCjk(token);
    for (const prefix of pack.numbers.percentPrefix ?? []) addCjk(prefix);
    if (pack.numbers.tenChar && pack.numbers.tenDigits && CJK_ONLY.test(pack.numbers.tenChar)) {
      const ten = pack.numbers.tenChar;
      const digitChars = Object.entries(pack.numbers.tenDigits).filter(
        ([ch, n]) => CJK_ONLY.test(ch) && n >= 1 && n <= 9,
      );
      for (const [uCh, uVal] of digitChars) {
        if (10 + uVal <= VOLUME_DIRECT_MAX) cjkJoinTokens.add(`${ten}${uCh}`);
      }
      for (const [tCh, tVal] of digitChars) {
        if (tVal >= 2 && tVal * 10 <= VOLUME_DIRECT_MAX) {
          cjkJoinTokens.add(`${tCh}${ten}`);
          for (const [uCh, uVal] of digitChars) {
            if (tVal * 10 + uVal <= VOLUME_DIRECT_MAX) cjkJoinTokens.add(`${tCh}${ten}${uCh}`);
          }
        }
      }
    }
    const officialMap = new Map<string, ReviewedName>();
    const aliasMap = new Map<string, ReviewedName>();
    for (const entry of pack.apps) {
      addCjk(entry.canonical);
      const req = entry.requireAppWord ? { requireAppWord: true as const } : {};
      for (const official of entry.names) {
        addCjk(official);
        const key = appNameKey(official);
        if (!key) continue;
        const item: ReviewedName = { app: official, ...req };
        if (!officialMap.has(key)) officialMap.set(key, item);
        if (!allOfficial.has(key)) allOfficial.set(key, item);
      }
      for (const alias of entry.aliases ?? []) {
        addCjk(alias);
        const key = appNameKey(alias);
        if (!key) continue;
        const item: ReviewedName = { app: entry.canonical, ...req };
        if (!officialMap.has(key) && !aliasMap.has(key)) aliasMap.set(key, item);
        if (!allOfficial.has(key) && !allAliases.has(key)) allAliases.set(key, item);
      }
    }
    officialByPack.set(pack.id, officialMap);
    aliasByPack.set(pack.id, aliasMap);
  }
  let maxCjkTokenLen = 0;
  for (const token of cjkJoinTokens) {
    if (token.length > maxCjkTokenLen) maxCjkTokenLen = token.length;
  }

  const built: PackIndex = {
    wakeWords,
    fillers,
    politeQuestions,
    politeAffixes,
    politeInfixes,
    trailingParticles,
    appSuffixes,
    appPrefixes,
    sentenceReject,
    scopeAffixes,
    appSlotReject,
    genericAppTargets,
    officialByPack,
    allOfficial,
    aliasByPack,
    allAliases,
    cjkJoinTokens,
    maxCjkTokenLen,
  };
  INDEX_CACHE.set(packs, built);
  return built;
}

/**
 * All official app names associated with `name` across `packs` (e.g. "微信" <-> "WeChat"),
 * so the caller can match installed apps in either locale without edit-distance guessing.
 */
export function appCandidates(name: string, packs: readonly IntentPack[]): readonly string[] {
  const key = appNameKey(name);
  if (!key) return [];
  const names = new Set<string>([name.trim()]);
  for (const pack of packs) {
    for (const entry of pack.apps) {
      const matches =
        appNameKey(entry.canonical) === key ||
        entry.names.some((n) => appNameKey(n) === key) ||
        (entry.aliases ?? []).some((a) => appNameKey(a) === key);
      if (!matches) continue;
      names.add(entry.canonical);
      for (const n of entry.names) names.add(n);
      for (const n of entry.installedNames ?? []) names.add(n);
    }
  }
  return [...names];
}

/** Whether a Bot name is long enough to strip without colliding with ordinary words. */
function callableName(name: string): boolean {
  const plain = name.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "");
  return [...plain].length >= 2;
}

function normalizedBotNames(botNames: readonly string[]): readonly string[] {
  return [
    ...new Set(
      botNames.map((n) => n.normalize("NFKC").replace(/\s+/g, " ").trim()).filter(callableName),
    ),
  ].sort((a, b) => b.length - a.length);
}

/**
 * Strips an optional wake word plus one or two occurrences of the Bot's name from the front of
 * `text`. Also accepts "pie" directly after "hey"/"hi" when the Bot is named Pi.
 */
function stripBotPrefix(
  text: string,
  botNames: readonly string[],
  wakeWords: readonly string[],
): string | undefined {
  const names = normalizedBotNames(botNames);
  if (!names.length) return undefined;
  const hasPiBot = names.some((name) => PI_BOT_NAME.test(name));

  let current = text;
  let stripped = false;
  for (let count = 0; count < 2; count++) {
    let next: string | undefined;

    if (hasPiBot && count === 0) {
      const pieMatch = HEY_PIE_PREFIX.exec(current);
      if (pieMatch) {
        const rest = current.slice(pieMatch[0].length).trim();
        if (!rest) return undefined;
        next = rest;
      }
    }

    if (next === undefined) {
      const candidates = [current];
      const lowerText = current.toLowerCase();
      for (const wake of wakeWords) {
        if (!lowerText.startsWith(wake)) continue;
        const afterWake = current.slice(wake.length);
        if (HAS_LATIN_END.test(wake) && STARTS_LATIN.test(afterWake)) continue;
        const trimmed = afterWake.replace(/^[,:\s]+/, "");
        if (trimmed && trimmed !== current) {
          candidates.push(trimmed);
          break;
        }
      }

      outer: for (const candidate of candidates) {
        const lower = candidate.toLowerCase();
        for (const name of names) {
          const target = name.toLowerCase();
          if (!lower.startsWith(target)) continue;
          const afterName = candidate.slice(name.length);
          // Never cut inside a Latin word ("Pi" must not strip the start of "Pixelmator").
          if (HAS_LATIN_END.test(name) && STARTS_LATIN.test(afterName)) continue;
          const afterParticle = HAS_LATIN_END.test(name)
            ? afterName
            : afterName.replace(BOT_VOCATIVE_HEAD, "");
          const rest = afterParticle.replace(/^[,:\s]+/, "").trim();
          if (!rest) return undefined;
          next = rest;
          break outer;
        }
      }
    }

    if (next === undefined) break;
    current = next;
    stripped = true;
  }

  return stripped ? current : undefined;
}

/** Strips a trailing Bot vocative ("Go back a page, Pi", "Unmute please Pi", "打开微信，小派呀"). */
function stripBotSuffix(text: string, botNames: readonly string[]): string | undefined {
  const names = normalizedBotNames(botNames);
  if (!names.length) return undefined;
  for (const name of names) {
    const trimmed = HAS_LATIN_END.test(name) ? text : text.replace(BOT_VOCATIVE_TAIL, "");
    if (!trimmed.toLowerCase().endsWith(name.toLowerCase())) continue;
    const before = trimmed.slice(0, trimmed.length - name.length);
    if (!before) continue;
    // Never cut inside a Latin word ("Scampi" must not lose "pi").
    if (STARTS_LATIN.test(name) && !/[,\s]$/.test(before)) continue;
    const rest = before.replace(/[,\s]+$/, "").trim();
    if (rest) return rest;
  }
  return undefined;
}

function stripLoop(text: string, patterns: readonly RegExp[], maxPasses: number): string {
  let out = text;
  for (let i = 0; i < maxPasses; i++) {
    let changed = false;
    for (const pattern of patterns) {
      const next = out.replace(pattern, "").trim();
      if (next !== out) {
        out = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return out;
}

function stripFillers(text: string, fillers: readonly RegExp[]): string {
  return stripLoop(text, fillers, 2);
}

function stripAffixes(text: string, index: PackIndex): string {
  return stripLoop(text, index.politeAffixes, 5);
}

function stripInfixes(text: string, index: PackIndex): string {
  if (!index.politeInfixes.length || HAS_QUOTE.test(text)) return text;
  let out = text;
  for (const infix of index.politeInfixes) out = out.replace(infix, " ");
  if (out === text) return text;
  return out
    .replace(/\s*,\s*,+/g, ",")
    .replace(/^[,:\s]+|[,:\s]+$/g, "")
    .replace(/\s+/g, " ")
    .replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, "$1")
    .trim();
}

function addTrailingVariants(base: string, index: PackIndex, out: Set<string>): void {
  out.add(base);
  let current = base;
  for (let i = 0; i < 2; i++) {
    let next = current;
    for (const particle of index.trailingParticles) {
      const trimmed = next.replace(particle, "").trim();
      if (trimmed !== next) {
        next = trimmed;
        break;
      }
    }
    if (next === current) break;
    current = stripAffixes(next, index);
    if (!current) break;
    out.add(current);
  }
}

function addAffixVariants(raw: string, index: PackIndex, out: Set<string>): void {
  const base = stripAffixes(raw, index);
  if (!base) return;
  addTrailingVariants(base, index, out);
  const withoutInfix = stripInfixes(base, index);
  if (withoutInfix && withoutInfix !== base) {
    const cleaned = stripAffixes(withoutInfix, index);
    if (cleaned) addTrailingVariants(cleaned, index, out);
  }
}

/**
 * Strips polite framing across all packs. When `isQuestion` is true, a trailing `?` was present,
 * so only an explicit polite-request question frame ("Could you ...?", "能帮我...吗？") may pass.
 */
function stripPolite(text: string, index: PackIndex, isQuestion: boolean): readonly string[] {
  const variants = new Set<string>();

  for (const rule of index.politeQuestions) {
    const beforeMatch = rule.before.exec(text);
    if (!beforeMatch) continue;
    let body = text.slice(beforeMatch[0].length).trim();
    if (rule.after) {
      const afterMatch = rule.after.exec(body);
      if (!afterMatch) continue;
      body = body.slice(0, body.length - afterMatch[0].length).trim();
    }
    if (rule.rewriteLeadingGerund) {
      const wordMatch = /^([a-z]+)(?=\s|$)/i.exec(body);
      const baseVerb = wordMatch?.[1]
        ? rule.rewriteLeadingGerund[wordMatch[1].toLowerCase()]
        : undefined;
      if (!wordMatch || !baseVerb) continue;
      body = `${baseVerb}${body.slice(wordMatch[0].length)}`;
    }
    addAffixVariants(body, index, variants);
  }

  // Bare questions ("打开微信？", "mute?") are never treated as commands.
  if (isQuestion) return [...variants];

  addAffixVariants(text, index, variants);
  return [...variants];
}

function parseVolumeDetail(
  raw: string,
  packs: readonly IntentPack[],
): { level: number; hasPercent: boolean } | undefined {
  let text = raw.normalize("NFKC").toLowerCase().trim();
  if (!text || EDGE_DASH.test(text)) return undefined;
  let hasPercent = false;

  if (text.endsWith("%")) {
    text = text.slice(0, -1).trim();
    hasPercent = true;
  }
  for (const pack of packs) {
    for (const prefix of pack.numbers.percentPrefix ?? []) {
      if (text.startsWith(prefix)) {
        text = text.slice(prefix.length).trim();
        hasPercent = true;
        break;
      }
    }
    for (const suffix of pack.numbers.percentSuffix ?? []) {
      if (text.endsWith(suffix)) {
        const before = text.slice(0, -suffix.length);
        if (!HAS_LATIN_END.test(before) || before.endsWith(" ")) {
          text = before.trim();
          hasPercent = true;
          break;
        }
      }
    }
  }
  if (!text || EDGE_DASH.test(text)) return undefined;

  let value: number | undefined;
  if (ASCII_INT.test(text)) {
    value = Number(text);
  } else {
    for (const pack of packs) {
      value = parsePackNumber(text, pack.numbers);
      if (value !== undefined) break;
    }
  }
  if (value === undefined || !Number.isInteger(value) || value < 0 || value > VOLUME_DIRECT_MAX)
    return undefined;
  return { level: value, hasPercent };
}

/** Parses a whole number string into an integer in `0..VOLUME_DIRECT_MAX`, or undefined. */
export function parseVolumeNumber(raw: string, packs: readonly IntentPack[]): number | undefined {
  return parseVolumeDetail(raw, packs)?.level;
}

function parsePackNumber(text: string, rules: NumberPack): number | undefined {
  if (EDGE_DASH.test(text)) return undefined;
  const exact = rules.exact?.[text];
  if (exact !== undefined) return exact;

  if (rules.tens && rules.units) {
    const parts = text.split(/(?:\s+|-)/);
    if (parts.length === 2) {
      const tens = parts[0] !== undefined ? rules.tens[parts[0]] : undefined;
      const units = parts[1] !== undefined ? rules.units[parts[1]] : undefined;
      if (tens !== undefined && units !== undefined && units >= 1 && units <= 9)
        return tens + units;
    }
  }

  if (rules.tenChar && rules.tenDigits) {
    if (text === rules.tenChar) return 10;
    if (text.length === 1) return rules.tenDigits[text];
    const idx = text.indexOf(rules.tenChar);
    if (idx >= 0 && text.indexOf(rules.tenChar, idx + 1) < 0) {
      const left = text.slice(0, idx);
      const right = text.slice(idx + 1);
      if (left.length <= 1 && right.length <= 1) {
        const tens = left ? rules.tenDigits[left] : 1;
        const units = right ? rules.tenDigits[right] : 0;
        if (
          tens !== undefined &&
          units !== undefined &&
          tens >= 1 &&
          tens <= 9 &&
          (!right || (units >= 1 && units <= 9))
        )
          return tens * 10 + units;
      }
    }
  }

  return undefined;
}

interface ResolvedAppSlot {
  readonly app: string;
  readonly said: string;
  readonly provisional?: true;
}

interface SlotForm {
  readonly candidate: string;
  readonly key: string;
  readonly quoted: boolean;
  readonly saidApp: boolean;
}

interface InstalledMatch {
  readonly app: string;
  readonly installedTarget?: number;
}

type InstalledFormResult = "conflict" | InstalledMatch | undefined;

function unquoteSlot(raw: string): { text: string; quoted: boolean } {
  const match = INNER_QUOTED.exec(raw);
  if (!match) return { text: raw, quoted: false };
  return { text: (match.slice(1).find(Boolean) ?? "").trim(), quoted: true };
}

function stripOne(text: string, patterns: readonly RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const next = text.replace(pattern, "").trim();
    if (next && next !== text) return next;
  }
  return undefined;
}

function buildSlotForms(
  target: string,
  index: PackIndex,
): { said: string; whole: SlotForm; cuts: readonly SlotForm[] } | undefined {
  const wholeUnquoted = unquoteSlot(target);
  if (wholeUnquoted.quoted) {
    if (!wholeUnquoted.text) return undefined;
    const key = appNameKey(wholeUnquoted.text);
    if (!key) return undefined;
    // Never cut articles or "app"/"应用" from inside a quoted literal.
    return {
      said: wholeUnquoted.text,
      whole: { candidate: wholeUnquoted.text, key, quoted: true, saidApp: false },
      cuts: [],
    };
  }

  const wholeKey = appNameKey(target);
  if (!wholeKey) return undefined;
  const cuts: SlotForm[] = [];
  const pushCut = (raw: string, saidApp: boolean) => {
    const stripped = unquoteSlot(raw);
    const key = appNameKey(stripped.text);
    if (stripped.text && key)
      cuts.push({ candidate: stripped.text, key, quoted: stripped.quoted, saidApp });
    return stripped.quoted;
  };

  const withoutSuffix = stripOne(target, index.appSuffixes);
  if (withoutSuffix && !pushCut(withoutSuffix, true)) {
    const withoutBoth = stripOne(withoutSuffix, index.appPrefixes);
    if (withoutBoth) pushCut(withoutBoth, true);
  }
  const withoutPrefix = stripOne(target, index.appPrefixes);
  if (withoutPrefix) pushCut(withoutPrefix, false);

  return {
    said: target,
    whole: { candidate: target, key: wholeKey, quoted: false, saidApp: false },
    cuts,
  };
}

function lookupReviewed(
  key: string,
  packId: string,
  quoted: boolean,
  saidApp: boolean,
  index: PackIndex,
): { app: string; isAlias: boolean } | undefined {
  const official = index.officialByPack.get(packId)?.get(key) ?? index.allOfficial.get(key);
  if (official && (!official.requireAppWord || saidApp)) {
    return { app: official.app, isAlias: false };
  }
  // Quoted names are never replaced by an alias ("open 'WeeChat'" stays "WeeChat").
  if (quoted) return undefined;
  const aliased = index.aliasByPack.get(packId)?.get(key) ?? index.allAliases.get(key);
  if (aliased && (!aliased.requireAppWord || saidApp)) {
    return { app: aliased.app, isAlias: true };
  }
  return undefined;
}

function resolvedAppName(entry: InstalledEntry, installed: InstalledIndex): string {
  // Prefer the group's display name when it uniquely identifies the group; otherwise return the
  // matched unambiguous name so the caller can still find the right group.
  return installed.byKey.get(entry.group.displayKey) ? entry.group.display : entry.name;
}

function matchReviewedCandidates(
  reviewedApp: string,
  packs: readonly IntentPack[],
  installed: InstalledIndex,
): InstalledFormResult {
  const matched = new Map<number, InstalledEntry>();
  for (const candidate of appCandidates(reviewedApp, packs)) {
    const k = appNameKey(candidate);
    if (!installed.byKey.has(k)) continue;
    const entry = installed.byKey.get(k);
    if (!entry) return "conflict";
    if (!matched.has(entry.group.id)) matched.set(entry.group.id, entry);
  }
  if (matched.size > 1) return "conflict";
  const [only] = matched.values();
  // When an installed-apps list is provided, even a reviewed app must exist on this computer.
  return only
    ? { app: resolvedAppName(only, installed), installedTarget: only.group.id }
    : undefined;
}

function resolveReviewedWithInstalled(
  form: SlotForm,
  reviewed: { app: string; isAlias: boolean },
  packs: readonly IntentPack[],
  installed: InstalledIndex,
): InstalledFormResult {
  if (!reviewed.isAlias) {
    if (installed.byKey.has(form.key)) {
      const exact = installed.byKey.get(form.key);
      if (!exact) return "conflict";
      return { app: resolvedAppName(exact, installed), installedTarget: exact.group.id };
    }
    return matchReviewedCandidates(reviewed.app, packs, installed);
  }

  if (installed.byKey.has(form.key)) {
    const literal = installed.byKey.get(form.key);
    if (!literal) return "conflict";
    // Exact name and alias point to different installed apps: leave to the model.
    const candidateKeys = new Set(appCandidates(reviewed.app, packs).map(appNameKey));
    candidateKeys.delete(form.key);
    for (const k of candidateKeys) {
      if (!installed.byKey.has(k)) continue;
      const other = installed.byKey.get(k);
      if (!other || other.group.id !== literal.group.id) return "conflict";
    }
    return { app: resolvedAppName(literal, installed), installedTarget: literal.group.id };
  }

  return matchReviewedCandidates(reviewed.app, packs, installed);
}

function resolveFormWithInstalled(
  form: SlotForm,
  packId: string,
  packs: readonly IntentPack[],
  index: PackIndex,
  installed: InstalledIndex,
  requireReviewedWithoutAppWord: boolean,
): InstalledFormResult {
  const reviewed = lookupReviewed(form.key, packId, form.quoted, form.saidApp, index);
  if (reviewed) return resolveReviewedWithInstalled(form, reviewed, packs, installed);
  if (requireReviewedWithoutAppWord && !form.saidApp) return undefined;
  if (!installed.byKey.has(form.key)) return undefined;
  if (index.genericAppTargets.has(form.key)) return undefined;
  if (!isAppName(form.candidate, { app: form.saidApp })) return undefined;
  const found = installed.byKey.get(form.key);
  return found
    ? { app: resolvedAppName(found, installed), installedTarget: found.group.id }
    : "conflict";
}

function isProvisionalCandidate(form: SlotForm, index: PackIndex): boolean {
  const { candidate, key, saidApp } = form;
  if (candidate.length > MAX_APP_CHARS) return false;
  if (FORBIDDEN_APP_CHARS.test(candidate)) return false;
  if (ONLY_DIGITS.test(candidate)) return false;
  if (candidate.startsWith(".") || candidate.endsWith(".") || candidate.includes(".."))
    return false;
  if (candidate.includes("://")) return false;

  const words = candidate.split(/\s+/).filter(Boolean);
  if (words.length > MAX_APP_WORDS) return false;
  if (CJK_ONLY.test(candidate) && (candidate.length < 2 || candidate.length > MAX_CJK_APP_CHARS))
    return false;
  if (index.genericAppTargets.has(key)) return false;

  for (const reject of index.appSlotReject) {
    if (reject.test(candidate)) return false;
  }

  return isAppName(candidate, { app: saidApp });
}

/** Validates and resolves the captured app slot; rejects clauses, negations, and non-app targets. */
function resolveAppSlot(
  rawTarget: string,
  packId: string,
  packs: readonly IntentPack[],
  index: PackIndex,
  installed: InstalledIndex | undefined,
  requireReviewedWithoutAppWord = false,
): ResolvedAppSlot | undefined {
  const target = rawTarget.trim();
  if (!target) return undefined;

  const forms = buildSlotForms(target, index);
  if (!forms) return undefined;
  const { said, whole, cuts } = forms;

  if (installed) {
    // An exact installed whole-name match wins before article/suffix cuts ("My Notes" over "Notes"),
    // while alias conflicts on the whole name still defer to the model.
    const wholeRes = resolveFormWithInstalled(
      whole,
      packId,
      packs,
      index,
      installed,
      requireReviewedWithoutAppWord,
    );
    if (wholeRes === "conflict") return undefined;
    if (wholeRes && wholeRes.installedTarget !== undefined) {
      return { app: wholeRes.app, said };
    }

    const results: InstalledMatch[] = [];
    for (const form of cuts) {
      const res = resolveFormWithInstalled(
        form,
        packId,
        packs,
        index,
        installed,
        requireReviewedWithoutAppWord,
      );
      if (res === "conflict") return undefined;
      if (res && res.installedTarget !== undefined) results.push(res);
    }
    if (!results.length) return undefined;

    const targets = new Set(results.map((r) => r.installedTarget));
    if (targets.size > 1) return undefined;
    const chosen = results[0];
    return chosen ? { app: chosen.app, said } : undefined;
  }

  // Without an installed-apps list, only an uncut reviewed whole name is confirmed; any cut or
  // free name stays provisional with the complete literal in `said` so the caller re-matches.
  const wholeReviewed = lookupReviewed(whole.key, packId, whole.quoted, whole.saidApp, index);
  if (wholeReviewed) return { app: wholeReviewed.app, said };

  const cutReviewed: string[] = [];
  for (const form of cuts) {
    const reviewed = lookupReviewed(form.key, packId, form.quoted, form.saidApp, index);
    if (reviewed) cutReviewed.push(reviewed.app);
  }
  if (cutReviewed.length) {
    const unique = new Set(cutReviewed.map(appNameKey));
    if (unique.size > 1) return undefined;
    const chosen = cutReviewed[0];
    return chosen ? { app: chosen, said, provisional: true } : undefined;
  }

  if (!requireReviewedWithoutAppWord && isProvisionalCandidate(whole, index)) {
    return { app: whole.candidate, said, provisional: true };
  }
  for (const form of cuts) {
    if (requireReviewedWithoutAppWord && !form.saidApp) continue;
    if (isProvisionalCandidate(form, index)) {
      return { app: form.candidate, said, provisional: true };
    }
  }
  return undefined;
}

interface ScopedCandidate {
  readonly lower: string;
  readonly allowScroll: boolean;
  readonly allowPage: boolean;
  readonly hasPageScope: boolean;
  readonly hasBrowserScope: boolean;
}

function buildScopedCandidates(
  text: string,
  variants: readonly string[],
  isQuestion: boolean,
  index: PackIndex,
): readonly ScopedCandidate[] {
  const out: ScopedCandidate[] = [];
  const seen = new Set<string>();
  const add = (
    body: string,
    allowScroll: boolean,
    allowPage: boolean,
    hasPageScope: boolean,
    hasBrowserScope: boolean,
  ) => {
    const lower = body.toLowerCase();
    const key = `${lower}\0${allowScroll ? 1 : 0}${allowPage ? 1 : 0}${hasPageScope ? 1 : 0}${hasBrowserScope ? 1 : 0}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ lower, allowScroll, allowPage, hasPageScope, hasBrowserScope });
  };

  for (const body of variants) add(body, true, true, false, false);

  for (const scope of index.scopeAffixes) {
    const allowScroll = scope.kinds.includes("scroll");
    const allowPage = scope.kinds.includes("page");
    const hasBrowser = Boolean(scope.browser);

    // Strip scope before polite framing ("这页帮我往上滚一下", "In the browser, could you go forward?").
    const fromRaw = text.replace(scope.pattern, "").trim();
    if (fromRaw && fromRaw !== text) {
      for (const body of stripPolite(fromRaw, index, isQuestion)) {
        add(body, allowScroll, allowPage, true, hasBrowser);
      }
    }

    // Strip scope after polite framing ("帮我把浏览器前进一下", "Could you go forward in the browser?").
    for (const body of variants) {
      const fromVariant = body.replace(scope.pattern, "").trim();
      if (!fromVariant || fromVariant === body) continue;
      const sub = new Set<string>();
      addAffixVariants(fromVariant, index, sub);
      for (const clean of sub) {
        add(clean, allowScroll, allowPage, true, hasBrowser);
      }
    }
  }

  return out;
}

function isBlockedBySentenceGuards(text: string, index: PackIndex): boolean {
  for (const guard of index.sentenceReject) {
    if (guard.test(text)) return true;
  }
  return false;
}

function matchFixedPhrases<T extends IntentCommand>(
  phrases: readonly FixedPhrase<T>[],
  candidate: ScopedCandidate,
): T | undefined {
  for (const phrase of phrases) {
    if (phrase.requireBrowserScope && !candidate.hasBrowserScope) continue;
    if (phrase.requirePageScope && !candidate.hasPageScope) continue;
    if (phrase.pattern.test(candidate.lower)) return { ...phrase.command };
  }
  return undefined;
}

function sameCommand(a: IntentCommand, b: IntentCommand): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "scroll" && b.kind === "scroll") return a.direction === b.direction;
  if (a.kind === "page" && b.kind === "page") return a.action === b.action;
  if (a.kind === "volume" && b.kind === "volume") {
    return (
      a.action === b.action && (a.action !== "set" || b.action !== "set" || a.level === b.level)
    );
  }
  if (a.kind === "open_app" && b.kind === "open_app") {
    return appNameKey(a.app) === appNameKey(b.app) && Boolean(a.front) === Boolean(b.front);
  }
  return false;
}

function splitRepeatPair(text: string): readonly [string, string] | undefined {
  const parts = text
    .split(REPEAT_SPLIT)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 2 && parts[0] && parts[1]) return [parts[0], parts[1]];
  const exact = EXACT_SPACE_REPEAT.exec(text);
  return exact?.[1] ? [exact[1], exact[1]] : undefined;
}

function matchClean(
  text: string,
  isQuestion: boolean,
  packs: readonly IntentPack[],
  index: PackIndex,
  installed: InstalledIndex | undefined,
  allowRepeat = true,
): IntentCommand | undefined {
  // Any internal question mark means a compound or interrogative utterance, never a single command.
  if (text.includes("?")) return undefined;

  const variants = stripPolite(text, index, isQuestion);
  const scoped = buildScopedCandidates(text, variants, isQuestion, index);

  // Fixed phrases run first so "打开新标签" and "打开静音" never fall through to open_app.
  for (const candidate of scoped) {
    for (const pack of packs) {
      const hit =
        (candidate.allowScroll ? matchFixedPhrases(pack.scrollPhrases, candidate) : undefined) ??
        (candidate.allowPage ? matchFixedPhrases(pack.pagePhrases, candidate) : undefined);
      if (hit) return hit;
    }
  }

  if (!variants.length) return undefined;

  for (const body of variants) {
    const lower = body.toLowerCase();
    for (const pack of packs) {
      for (const { command, pattern } of pack.volumePhrases)
        if (pattern.test(lower)) return { ...command };
      for (const rule of pack.volumeSetFrames) {
        const pattern = rule instanceof RegExp ? rule : rule.pattern;
        const minBareLevel = rule instanceof RegExp ? undefined : rule.minBareLevel;
        const match = pattern.exec(body);
        const rawLevel = match?.groups?.level;
        if (!rawLevel) continue;
        const parsed = parseVolumeDetail(rawLevel, packs);
        if (!parsed) continue;
        if (minBareLevel !== undefined && !parsed.hasPercent && parsed.level < minBareLevel)
          continue;
        return { kind: "volume", action: "set", level: parsed.level };
      }
    }
  }

  // Open and switch-to frames: confirmed (reviewed or installed) wins over provisional across
  // variants, while whole-name order wins among provisional matches ("百度贴吧" over "百度贴").
  let provisionalMatch: IntentCommand | undefined;
  for (const body of variants) {
    for (const pack of packs) {
      for (const frame of pack.openFrames) {
        const match = frame.pattern.exec(body);
        const rawApp = match?.groups?.app;
        if (!rawApp) continue;
        const resolved = resolveAppSlot(
          rawApp,
          pack.id,
          packs,
          index,
          installed,
          Boolean(frame.requireReviewedWithoutAppWord),
        );
        if (!resolved) continue;
        const command: IntentCommand = {
          kind: "open_app",
          app: resolved.app,
          said: resolved.said,
          ...(frame.front ? { front: true as const } : {}),
          ...(resolved.provisional ? { provisional: true as const } : {}),
        };
        if (!resolved.provisional) return command;
        if (!provisionalMatch) provisionalMatch = command;
      }
    }
  }

  if (provisionalMatch || !allowRepeat) return provisionalMatch;

  // A command repeated twice for emphasis ("刷新，刷新一下！", "Mute, mute") resolves only when
  // both halves independently match the exact same command.
  for (const body of variants) {
    const pair = splitRepeatPair(body);
    if (!pair) continue;
    const first = matchClean(
      stripFillers(pair[0], index.fillers),
      false,
      packs,
      index,
      installed,
      false,
    );
    if (!first) continue;
    const second = matchClean(
      stripFillers(pair[1], index.fillers),
      false,
      packs,
      index,
      installed,
      false,
    );
    if (!second || !sameCommand(first, second)) continue;
    return first.kind === "open_app" &&
      first.provisional &&
      second.kind === "open_app" &&
      !second.provisional
      ? second
      : first;
  }

  return undefined;
}

/**
 * Matches one complete utterance against `packs`. Must consume the whole sentence; returns
 * `undefined` on any ambiguity, negation, condition, quotation, or compound request.
 */
export function matchIntent(
  text: string,
  botNames: readonly string[] = [],
  packs: readonly IntentPack[] = [],
  installedApps?: readonly InstalledApp[],
): IntentCommand | undefined {
  if (!packs.length || !text.trim() || text.length > MAX_CHARS || /[\r\n\u2028\u2029]/.test(text))
    return undefined;

  const trimmed = text.trim();
  // Whole-utterance quotes are mentions ("“打开微信”"), never commands.
  if (WHOLE_QUOTED.test(trimmed)) return undefined;

  const index = indexPacks(packs);
  const installed = buildInstalledIndex(installedApps);
  const normalized = collapseReviewedCjkSpaces(
    collapseSingleCjkSpaces(trimmed.normalize("NFKC").replace(/\s+/g, " ")),
    index,
    installed,
  ).trim();
  const isQuestion = normalized.endsWith("?");
  // Trailing ellipsis ("打开微信...") signals an unfinished thought and must not be stripped.
  const withoutEnd = isQuestion
    ? normalized.slice(0, -1).trim()
    : normalized.replace(/(?<!\.)\s*[.。!]$/, "").trim();
  if (!withoutEnd || WHOLE_QUOTED.test(withoutEnd)) return undefined;

  // Run whole-sentence guards (negation, correction, condition, report, question, second order)
  // before any stripping or command matching.
  if (withoutEnd.includes("?")) return undefined;
  if (isBlockedBySentenceGuards(withoutEnd, index)) return undefined;

  const tryClean = (candidate: string | undefined, question: boolean) =>
    candidate && !WHOLE_QUOTED.test(candidate)
      ? matchClean(candidate, question, packs, index, installed)
      : undefined;

  const tryMatch = (candidate: string): IntentCommand | undefined => {
    const clean = stripFillers(candidate, index.fillers);
    const direct = tryClean(clean, isQuestion);
    if (direct || !clean || !botNames.length) return direct;
    const withoutTailBot = tryClean(stripBotSuffix(clean, botNames), isQuestion);
    if (withoutTailBot || isQuestion) return withoutTailBot;
    const strippedPolite = stripAffixes(clean, index);
    return strippedPolite && strippedPolite !== clean
      ? tryClean(stripBotSuffix(strippedPolite, botNames), false)
      : undefined;
  };

  const base = stripFillers(withoutEnd, index.fillers);

  // Strip a valid Bot address before direct matching so "小派微信打开一下" never captures "小派微信".
  if (botNames.length) {
    const afterBot =
      (base ? stripBotPrefix(base, botNames, index.wakeWords) : undefined) ??
      (base !== withoutEnd ? stripBotPrefix(withoutEnd, botNames, index.wakeWords) : undefined);
    if (afterBot) {
      const addressed = tryMatch(afterBot);
      if (addressed) return addressed;
    }
  }

  return base ? tryMatch(base) : undefined;
}

const WARMUP_SENTENCES: readonly string[] = [
  "小派，今天天气不错",
  "嗯，小派，能帮我打开一个普通的测试吗？",
  "请帮我打开测试好吗？",
  "小派，打开未知应用吧",
  "小派，把音量调到四 十 二",
  "打开“未知”",
  "这页帮我往上滚一下",
  "Hey Pi, what is the weather today",
  "Hey Pi, would you mind opening an unknown app for me?",
  "Hey Pi, set the volume to twenty-five percent",
  "Go back a page, Pi.",
];
const WARMUP_BOTS: readonly string[] = ["小派", "Pi"];

/**
 * Runs the matcher once on a few fixed sentences so regex compilation and pack indexing happen
 * during startup instead of on the first spoken command.
 */
export function warmIntentGrammar(packs: readonly IntentPack[]): void {
  for (const sentence of WARMUP_SENTENCES) matchIntent(sentence, WARMUP_BOTS, packs);
}
