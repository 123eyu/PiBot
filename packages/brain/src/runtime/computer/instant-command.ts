import { isAppName } from "../tools/desktop-request.ts";

/**
 * Messages that are one fixed command and nothing else ("往下滚一下", "open Safari please"), which
 * can run without a model call. Pure text matching: whether an app of that name exists, which app
 * a page command means and whether it may be operated is decided by the computer capability.
 * Anything with a second thought in it does not match a phrase and goes to the model, and so does
 * a word that is as often an answer ("the top", "back", "find") or a thing ("open notes").
 */
export type InstantCommand =
  /** `front`: "switch to" asks to see the app; opening stays in the background. */
  | { kind: "open_app"; app: string; front?: true }
  | { kind: "scroll"; direction: "up" | "down" | "top" | "bottom" }
  | { kind: "page"; action: "back" | "forward" | "reload" | "new_tab" };

const MAX_CHARS = 60;

const PHRASES: readonly [InstantCommand, RegExp][] = [
  [
    { kind: "scroll", direction: "down" },
    /^(?:[往向]下|下)(?:滚动?|滑动?|翻)(?:页面|网页)?$|^(?:scroll|page) (?:(?:the )?page )?down(?:wards?)?$/,
  ],
  [
    { kind: "scroll", direction: "up" },
    /^(?:[往向]上|上)(?:滚动?|滑动?|翻)(?:页面|网页)?$|^(?:scroll|page) (?:(?:the )?page )?up(?:wards?)?$/,
  ],
  [
    { kind: "scroll", direction: "top" },
    /^(?:滚动?|滑动?|拉|翻|回)到(?:页面|网页)?(?:最?顶部|顶端|最上面)$|^(?:scroll|jump) to (?:the )?top(?: of (?:the )?page)?$|^(?:go|back) to (?:the )?top of (?:the )?page$/,
  ],
  [
    { kind: "scroll", direction: "bottom" },
    /^(?:滚动?|滑动?|拉|翻)到(?:页面|网页)?(?:最?底部|底端|底|最下面)$|^(?:scroll|jump) to (?:the )?bottom(?: of (?:the )?page)?$|^go to (?:the )?bottom of (?:the )?page$/,
  ],
  [
    { kind: "page", action: "back" },
    /^(?:(?:返回|回到|退回)?上一页|[往向]?后退(?:一页)?)$|^(?:(?:go|navigate) back|(?:go to )?(?:the )?previous page)$/,
  ],
  [{ kind: "page", action: "forward" }, /^前进(?:一页|到下一页)$|^(?:go|navigate) forward$/],
  [
    { kind: "page", action: "reload" },
    /^(?:刷新|重新加载|重新载入|重载)(?:一下)?(?:当前)?(?:页面|网页)$|^(?:reload|refresh) (?:the |this )?page$/,
  ],
  [
    { kind: "page", action: "new_tab" },
    /^(?:打开|新建|开)(?:一?个)?新?标签页$|^新标签页?$|^(?:(?:open|create) )?(?:a )?new tab$/,
  ],
];
const BEFORE =
  /^(?:(?:请帮我|麻烦帮我|麻烦你|请你|请|帮我|麻烦)[,\s]*|(?:could you|can you|please)[,\s]+)/i;
const AFTER = /(?:[,\s]*(?:谢谢你?|吧|一下)|[,\s]+(?:please|thanks|thank you))$/i;
const OPEN = /^(?:(?:打开|启动|切换到)(?:一下)?\s*|(?:open|launch|switch to)\s+)(.+)$/i;
const SWITCH = /^(?:切换到|switch to)/i;
const QUOTED = /^(?:"(.+)"|'(.+)'|“(.+)”|‘(.+)’|「(.+)」|『(.+)』)$/;

/** How a typed name and an app's own name are compared: whole, never in part. */
export const appNameKey = (name: string) =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\.app$/, "")
    .replace(/\s+/g, " ")
    .trim();

export function instantCommand(message: string): InstantCommand | undefined {
  if (!message.trim() || message.length > MAX_CHARS || /[\r\n\u2028\u2029]/.test(message))
    return undefined;
  let said = message
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*[.。!]$/, "");
  for (let i = 0; i < 3; i++) said = said.replace(BEFORE, "").replace(AFTER, "").trim();
  const text = said.toLowerCase();
  for (const [command, phrase] of PHRASES) if (phrase.test(text)) return { ...command };
  const target = OPEN.exec(said)?.[1]?.trim();
  if (!target) return undefined;
  const bare = target.replace(/(?:应用|软件|(?<![a-z])app)$/i, "").trim();
  const app = (QUOTED.exec(bare)?.slice(1).find(Boolean) ?? bare)
    .replace(/^(?:the|my) /i, "")
    .trim();
  return app && isAppName(app, { app: bare !== target })
    ? { kind: "open_app", app, ...(SWITCH.test(said) ? { front: true as const } : {}) }
    : undefined;
}
