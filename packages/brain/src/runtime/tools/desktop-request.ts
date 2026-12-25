/**
 * How plainly a request is about operating something open on this computer.
 *
 * "weak": it mentions an app, a window or a control. That may load the computer tools early in a
 * new chat, so the first turn is not spent on tool_discover, and nothing else: "write a summary
 * using the notes in meeting.md" names an app only by accident.
 * "strong": an app, a window or a control is clearly the place to do it in. Only then is the model
 * told to do it there. Reading a window before the model answers takes more: desktop-order.ts.
 *
 * A missed "strong" costs a few seconds; a wrong one takes a file or writing task to the screen.
 * So whatever is in doubt is weak.
 */
export type DesktopRequest = "strong" | "weak";

const APPS =
  "Safari|Finder|TextEdit|Notes|Preview|Calculator|System Settings|Notepad|File Explorer|访达|文本编辑|备忘录|预览|计算器|系统设置|记事本|资源管理器|文件资源管理器";
const MENTIONS: readonly RegExp[] = [
  // Something that is open or on screen now.
  /(?:打开着|开着|正开着|已经打开|已打开|当前打开|屏幕上|前台)的?.{0,24}(?:应用|软件|程序|窗口|页面|网页|网站|浏览器|文档|文件夹|访达)/,
  /(?:应用|软件|窗口|页面|浏览器|访达|文本编辑|备忘录|记事本)(?:里|中|上)?(?:正)?(?:打开|开)(?:着|了)/,
  /\b(?:open|frontmost|current|active)\s+(?:\w+\s+){0,2}(?:window|app|application|tab|dialog)\b/i,
  /\b(?:on|from) (?:my|the) screen\b/i,
  /\b(?:is|are|that'?s|already) open in (?:my )?(?:browser|safari|chrome|edge|firefox|finder|textedit|notes)\b/i,
  // An app named as the place to do it in.
  new RegExp(`(?:在|用|打开|切到)\\s*(?:${APPS})\\s*(?:里|中|上|把|新建|打开|，|,|$)`, "i"),
  // "in Safari" alone is as often a question about Safari.
  new RegExp(`\\b(?:using|use|with|open|switch to)\\s+(?:the\\s+)?(?:${APPS})\\b`, "i"),
  // Hands on a control.
  /(?:点击|点一下|按一下|勾选|拖动|拖到).{0,20}(?:按钮|窗口|菜单|滑块|图标|复选框|卡片)/,
  /\b(?:click|press|drag|tick)\b.{0,40}\b(?:button|window|menu|slider|icon|checkbox)\b/i,
  /操作(?:我的|这台|一下)?电脑|\b(?:operate|control|use) my (?:computer|mac|pc|desktop)\b/i,
];

/** Names that mean nothing but the app, in any case. */
const OWN_NAMES =
  "Safari|Finder|TextEdit|System Settings|Notepad|File Explorer|Google Chrome|Chrome|Microsoft Edge|Firefox";
/** Everyday words: the app only as it writes itself, or with "app" after it. */
const WORDS =
  "Notes|Preview|Calculator|Calendar|Mail|Photos|Music|Maps|Reminders|Messages|Books|News|Home|Weather|Contacts|Pages|Numbers|Keynote";
const OWN_NAMES_ZH =
  "Safari|Finder|TextEdit|Chrome|访达|文本编辑|备忘录|系统设置|记事本|文件资源管理器|资源管理器|计算器";
const WORDS_ZH = "预览|日历|邮件|照片|音乐|地图|提醒事项|信息|图书|新闻|家庭|天气|通讯录";

const either = (word: string) =>
  word.replace(/[a-z]/gi, (c) => `[${c.toUpperCase()}${c.toLowerCase()}]`);
// Its name ends the phrase: in "in Preview mode", "the Notes section" or "in Home Depot's list" the
// word is part of something else.
const ENDS = "(?=\\s*(?:[,;:!]|\\.(?!\\w)|$)|\\s+(?:and|then|to|titled|called|named|with)\\b)";
const ZH_NAME = "(?:应用|浏览器)?";
const ZH_WORD = "\\s*(?:应用|软件|[Aa]pp|APP)";

/** The ways a request names an app as the place to work in; `en` and `zh` match its name. */
function places(en: string, zh: string): readonly RegExp[] {
  const app = `(?:${en})${ENDS}`;
  return [
    // "In Safari, …", "Open Notes and …", "Use the Calculator app to …": where the request starts.
    new RegExp(
      `^(?:(?:[Pp]lease|[Nn]ow|[Tt]hen|[Cc]an you|[Cc]ould you)[,\\s]+)*(?:[Ii]n|[Uu]sing|[Uu]se|[Oo]pen|[Ll]aunch|[Ss]witch to|[Gg]o to)\\s+(?:the\\s+)?${app}`,
    ),
    // "…, open in TextEdit", "the page open in Safari".
    new RegExp(`\\bopen(?:ed)?(?:\\s+and\\s+\\w+)?\\s+in\\s+(?:the\\s+)?${app}`),
    // Work that is done with hands, with the app as the place at the end of its clause.
    new RegExp(
      `\\b(?:[Cc]lick|[Pp]ress|[Tt]ype|[Ff]ill|[Ss]elect|[Rr]ename|[Dd]rag|[Pp]aste|[Ss]croll|[Cc]lose|[Cc]reate|[Aa]dd|[Mm]ake|[Dd]elete|[Mm]ove|[Cc]opy|[Ss]ave|[Cc]hange)\\b(?:[^.;?!]|\\.(?=\\w)){0,80}\\s(?:in|into|to)\\s+(?:the\\s+)?${app}`,
    ),
    new RegExp(
      `(?<![\\w\\u4e00-\\u9fff])(?:请|帮我|请帮我|麻烦|先|再|然后|现在)*(?:在|用|打开|启动|切到|切换到|到)\\s*(?:${zh})\\s*(?:里|中|把|将|新建|打开|找|搜|写|记|建|改|删|算|，|,|。|$)`,
    ),
    new RegExp(`(?:${zh})(?:里|中|上)?(?:正|已经?)?(?:打开|开)(?:着|了)`),
    new RegExp(`在\\s*(?:${zh})(?:里|中)?(?:当前|已)?(?:打开的|开着的)`),
  ];
}
const OWN = either(OWN_NAMES);
const PLACES = places(
  `(?:(?:${OWN})(?:\\s+(?:app|window|browser))?|(?:${WORDS})(?:\\s+app)?|(?:my\\s+)?(?:${either(WORDS)})\\s+app)\\b`,
  `(?:${either(OWN_NAMES_ZH)})${ZH_NAME}|(?:${WORDS_ZH})${ZH_WORD}`,
);
/** A window or a control on screen, without an app's name. */
const ON_SCREEN: readonly RegExp[] = [
  /浏览器(?:里|中|上)?(?:正|已经?)?(?:打开|开)(?:着|的)/,
  /在浏览器.{0,24}(?:页面|网页|标签页)(?:上|里|中)/,
  /(?:当前|前台|最前面的?|打开着的?|开着的?|已打开的?)(?:这个|那个)?(?:应用|浏览器)?(?:窗口(?!期)|标签页|对话框|弹窗)/,
  /屏幕上.{0,8}(?:窗口|按钮|对话框|弹窗|弹出)/,
  /(?:^|[，,。；;、]|请|帮我|然后|再)(?:点击|点一下|按一下|勾选|拖动)(?!率|量).{0,20}(?:按钮|窗口|菜单|滑块|图标|复选框)/,
  /(?:^|请|帮我)\s*操作(?:我的|这台|一下(?:我的)?)?电脑/,
  /\b(?:the|this|my)\s+(?:frontmost|current|active|open)\s+(?:(?:browser|safari|finder|app)\s+)?(?:window|tab|dialog)\b(?=\s*(?:[,.;:!]|$)|\s+(?:and|to|then)\b)/i,
  /(?:^|[,.;:]\s*|\b(?:please|and|then)\s+)(?:click|press|tick|drag)\s+(?:on\s+)?(?:the|this|that)\b[^.;?!]{0,40}\b(?:button|menu|slider|icon|checkbox)\b/i,
  /^(?:please\s+)?(?:operate|control|use) my (?:computer|mac|pc)\b/i,
  /\b(?:read|look at|see|describe|check|close|click)\b[^.;?!]{0,40}\bon (?:my|the) screen\b(?=\s*(?:[,.;:!]|$)|\s+(?:and|now|right now|then)\b)/i,
];

/** Requests about code or text that mention the same words. */
const ABOUT_CODE =
  /```|\b(?:component|css|react|vue|selector|onclick|function|repo|commit|unit tests?|playwright|electron)\b|代码|组件|样式|函数|仓库|单元测试|兼容性|怎么(?:实现|写)/i;
/** Questions and explanations about an app are not work in it. */
const EXPLAINS =
  /怎么|如何|为什么|为何|是什么|什么是|区别|教程|攻略|原理|使用(?:方法|技巧|说明)|\b(?:how (?:to|do|does|can|should)|why|what (?:is|are|does)|difference|tutorial|explain|support(?:s|ed)?|compatib\w*)\b|(?:^|[.;:!?]\s+|\b(?:me|know|check|see|whether|if)\s+)(?:which|does|is it)\b|,\s+(?:does|is it)\b/i;
/** Writing that may tell of windows and buttons. */
const WRITES =
  /^(?:请|帮我|请帮我|给我)*\s*(?:写|起草|翻译|总结|概括|润色|改写|拟)|^(?:please\s+)?(?:write|draft|translate|summari[sz]e|rewrite|proofread|compose|outline)\b/i;
/** A file, a path or a file extension. */
const FILE =
  /(?:^|[\s"'“‘「(（:：,，在把将用])(?:~|\.{1,2})?\/[\w.\-\u4e00-\u9fff]+|[A-Za-z]:\\|[\w\-\u4e00-\u9fff]\.[A-Za-z][A-Za-z0-9]{1,4}(?![\w.])|(?:^|\s)\.[a-z][a-z0-9]{1,4}\b/;

/** Mail addresses and links have dots too, and are what forms are filled with. */
const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\bhttps?:\/\/[^\s，。；]+/gi;

export function desktopRequest(request: string | undefined): DesktopRequest | undefined {
  // The start says what is wanted; pasted material further down is not the request.
  const text = request?.slice(0, 2000).trim();
  if (!text || ABOUT_CODE.test(text)) return undefined;
  if (!EXPLAINS.test(text)) {
    if (PLACES.some((pattern) => pattern.test(text))) return "strong";
    if (
      !FILE.test(text.replace(ADDRESS, " ")) &&
      !WRITES.test(text) &&
      ON_SCREEN.some((pattern) => pattern.test(text))
    )
      return "strong";
  }
  return MENTIONS.some((pattern) => pattern.test(text)) ? "weak" : undefined;
}

/**
 * Whether "open <name>" alone, as the person wrote it, means the app: "open notes" may be about
 * notes, "open Notes", "open the notes app" and "open safari" are not.
 */
export function isAppName(name: string, said: { app: boolean }): boolean {
  // "open notes.txt", "open Notes, then …": a file, or more than one thing.
  if (/[,;:?!]|\.(?!app$)[a-z0-9]{1,5}$/i.test(name)) return false;
  if (said.app) return true;
  if (new RegExp(`^(?:${WORDS_ZH})$`).test(name)) return false;
  if (new RegExp(`^(?:${OWN})$`).test(name)) return true;
  // Other names in Latin letters: only as a name is written.
  return !/^[\x20-\x7e]+$/.test(name) || /[A-Z]/.test(name);
}
