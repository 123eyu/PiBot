/**
 * Whether a message plainly orders work in an app's window, so that Pi Bot may read that window
 * before the model has answered.
 *
 * What is read goes to the model, so a window nobody asked for may give away something private,
 * while a missed order costs one more turn. Looking for words like "save" or "in Safari" finds
 * them in reports, questions and requests for advice as well. So the whole message has to be made
 * of orders: every clause is one, or names the place, or says more about the order before it. One
 * clause that is anything else ("tell me the steps", "it is broken") and nothing is read.
 * An order also ends after its object: "open the second link" is one, "open the second link opens a
 * blank page" is a fault report. Free text counts only in quotes, or as a word or two after a clear
 * mark ("called ...").
 */

/** More than an order or two is a text with orders in it. */
const MAX_CHARS = 400;
const QUOTED = "\u0001";

const either = (word: string) =>
  word.replace(/[a-z]/gi, (c) => `[${c.toUpperCase()}${c.toLowerCase()}]`);
const escaped = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A report, a question, a condition, a refusal or a wish for advice, in any clause. */
const NO_ORDER_ZH =
  /[没不别勿吗呢很就都又比却变能]|(?<!刚)才|什么|怎|如何|哪|多少|几[个点种天次]|为[啥了]|只|显示|因为|所以|但是|如果|假如|是否|可以|可能|应该|需要|有[人时点些]|无[法需效]|原因|方法|办法|步骤|建议|方案|教程|意思|区别|好处|坏处|技巧|思路|大纲|文案|说明|解释|分析|告诉|快捷键|脚本|代码|用例|[总还]会|会[卡崩闪报丢出让被]|总是|经常|失败|报错|出错|错误|崩溃|闪退|白屏|卡[住死顿]|转圈|太[慢卡大小多少]|时候|之[前后]|以[前后]|[时后前了过]$/;
const NO_ORDER_EN =
  /n['’]t\b|\b(?:not|no|never|nothing|is|are|was|were|be|been|does|did|do|has|have|had|can|cannot|could|would|should|will|may|might|must|fail(?:s|ed|ing)?|broken|missing|slow(?:er)?|hard|steps|ideas?|tips?|tricks?|advice|examples?|options|how|why|what|which|who|whether|when|where|if|i|we|they|he|she|people|users?|someone|everyone|always|often|usually|because|than|like|instead|explain|tell|give|suggest|recommend|says?|said|takes?|took|makes|shows?|opens|works?|gets?|goes|went|feels?|felt|seems?|looks?|causes?|removes|needs?|returns|keeps?|stops|crash(?:es|ed)?|freezes|hangs|loses|jumps)\b/i;

/**
 * What ships is "strict": a few short orders with the app named, and nothing for a message that
 * does not name it. With "all", everyday sentences still read a window: "在微信里点链接跳转浏览器
 * 页面" is a fault report, and "undo the changes" may be about a text in the chat. No pattern tells
 * those apart.
 */
const ORDERS = "strict" as "all" | "strict";
/**
 * Signing in, paying and passwords: such a window is never read before the model has answered,
 * whatever else the message says. Looked for in the message, quoted text included, and in the
 * app's own name and bundle id. The background process refuses keychains and password managers
 * in any case (`isAlwaysBlocked`); wallets, banks and authenticators are only known here. A
 * browser's name says nothing about the page it shows, so there only the message counts.
 */
const PRIVATE_ZH =
  /登[录陆入錄]|注册|註冊|密[码碼]|口令|验证|驗證|支付|付款|付[钱费錢費]|付[清掉]|缴费|繳費|[买買购購]|下[单單]|[订訂][单單阅閱]|结[账帐]|結[帳賬]|转[账帐]|轉[帳賬]|汇款|匯款|充值|提现|提現|收款|退款|红包|紅包|银行|銀行|信用卡|钥匙串|鑰匙圈|钱包|錢包|网银|網銀|令牌|证券|證券|云闪付|卡号|卡號|[账帐帳賬][号户號戶]/;
const PRIVATE_EN =
  /\b(?:sign(?:ing)?[\s-]?(?:in|up|on)|log(?:ging)?[\s-]?(?:in|on)|register|registration|pay(?:ing|ment|ments|pal)?|buy|purchase|check\s?out|orders?|subscribe|donate|transfer|refund|wire|cards?|credit|cvv|cvc|pin|otp|2fa|passkeys?|credentials?|accounts?)\b|passw|passc|passphrase|\bbank|keychain|wallet|authenticator|vault|alipay|venmo|zelle|cash\s?app|phonepe|paytm|brokerage|bitwarden|keepass|lastpass|dashlane|enpass|proton\s?pass|(?<!studio\s|\bvs\s)\bcodes?\b/i;
const isPrivate = (text: string) => PRIVATE_ZH.test(text) || PRIVATE_EN.test(text);
const LEAD_ZH = "(?:请|帮我|麻烦你?|现在|先|再|然后|接着|并且?|最后|好的?|谢谢|可以了|对|你)*\\s*";
const LEAD_EN =
  "(?:(?:[Pp]lease|[Nn]ow|[Tt]hen|[Ff]irst|[Nn]ext|[Aa]nd|[Aa]lso|[Oo][Kk]|[Oo]kay|[Yy]es|[Tt]hanks|[Ff]inally)[,\\s]+)*";

const PART_ZH = "(?:页面|网页|窗口|标签页|侧边栏|工具栏|表单|对话框|弹窗)";
const PART_EN = "(?:page|window|tab|sidebar|toolbar|form|dialog)";

const NOUN_ZH =
  "(?:链接|按钮|标签页?|窗口|页面|文件夹?|文档|表格|菜单|选项|图标|设置|笔记|备忘录?|便签|提醒|事项|日程|事件|联系人|记录|清单|列表|标题|段落|图片|照片|邮件|消息|书签|单元格|复选框|输入框)";
const WHICH_ZH =
  "(?:第|最[后前上下新]|这|那|所有|全部|上一|下一|一|两|\\d|\\u0001|左|右|中间的|剩下的)";
/** "第二个链接", "最后一行", "下载文件夹": it ends with a thing on screen. */
const THING_ZH = `(?:${WHICH_ZH}[^的]{0,6}?(?:${NOUN_ZH}|[行列条项个张份页])|(?:[^的]{1,6}的)?[^的]{0,8}?${NOUN_ZH})`;
const LABEL_ZH =
  "(?:登[录陆]|注册|确[定认]|取消|提交|保存|发[送布]|完成|下一[步页]|上一[步页]|返回|关闭|同意|允许|继续|搜索|删除|编辑|添加|新建|打开|下载|开始|跳过|刷新|更多|[A-Z][A-Za-z ]+|\\u0001)";
const FIELD_ZH =
  "(?:姓名|名字|邮箱|电话|手机号?|地址|标题|内容|正文|主题|日期|时间|金额|数量|备注|城市|公司)";
/**
 * A name or a value: quoted, a word in Latin letters, or two characters. Chinese has no spaces to
 * show where a longer name ends and a remark begins: "改成周会难看".
 */
const VALUE_ZH = "(?:\\u0001|[\\w@.+-]+|(?![太真很好难])[\\u4e00-\\u9fff]{1,2})";
const CALLED_ZH = `(?:叫|名字叫|名为|命名为|取名|标题[写是为叫]|内容写)\\s*${VALUE_ZH}`;
const FILLED_ZH = `${FIELD_ZH}\\s*(?:(?:写|填|是|为|叫|改成)\\s*${VALUE_ZH}|(?:\\u0001|[\\w@.+-]+)(?:\\s[\\w@.+-]+)?)`;
const BUTTON_ZH = `(?:${LABEL_ZH}(?:按钮|键)?|[^的]{1,6}(?:按钮|(?<!关)键))`;
/** Without a key or a button "按" is "according to": "按第二种算", "按完成时间". */
const PRESS_ZH =
  "按一?下?\\s*(?:\\u0001(?:按钮|键)?|回车|空格|[Ee]nter|[Ee]sc|[Tt]ab|[^的]{1,6}(?:按钮|(?<!关)键))";
const SCROLL_ZH = "(?:[往向]?[上下]\\s*滚动?|滚动?到)\\s*(?:到?[底顶]部?|一[屏页点下])?";

/** What hands do in a window. Each has to end the clause. */
const ORDERS_ZH: readonly string[] = [
  `(?:点击?|点一下|点开|单击|双击|右键点击?)\\s*(?:${BUTTON_ZH}|${THING_ZH})`,
  PRESS_ZH,
  `(?:取消)?(?:勾选|勾上)\\s*(?:${BUTTON_ZH}|${THING_ZH}|[^的]{0,8}(?:条款|协议|框))`,
  `(?:选中|选择|选)\\s*(?:${THING_ZH}|\\u0001|[\\w.+-]+)`,
  `填(?:写|入|上)?\\s*(?:${FILLED_ZH}|${FIELD_ZH}|(?:这个|那个)?表单)`,
  // Letters, figures or a quoted text: "输入法" and "输入框" are words of their own.
  "输入\\s*[^\\u4e00-\\u9fff]+",
  // "搜索费劲" is no search for "费劲": Chinese words have to be quoted.
  "(?:搜索|搜一下|查找)\\s*(?:\\u0001|[\\w.+-]+(?:\\s[\\w.+-]+)?)",
  SCROLL_ZH,
  `(?:新建|创建|添加|建)\\s*(?:一?[个条张份]|(?:一?[个条张份])?[^的真挺好]{0,4}?${NOUN_ZH}(?:${CALLED_ZH})?)`,
  `(?:删除|删掉|打开|复制|展开|收起|播放)\\s*${THING_ZH}`,
  "(?:保存|提交|刷新|撤销|发送|粘贴|全选|最小化|最大化|放大|缩小)(?:一下|吧|它|这[个页]|页面|表单|文档|文件|窗口|笔记|修改|更改|上一步)?",
  `(?:关掉|关闭|关上)\\s*(?:它|这个|当前|${WHICH_ZH})?[^的]{0,6}(?:${PART_ZH}|标签)`,
  "记(?:一条|一笔|下)\\s*\\u0001",
  "算(?:一下)?\\s*[\\d(（][^\\u4e00-\\u9fff]*",
  `(?:重命名|改名)\\s*${THING_ZH}(?:[为成叫]\\s*${VALUE_ZH})?`,
  `[把将]\\s*.{1,30}?(?:拖到|拖进|移到|移动到|改成|改为|改名为|重命名为|复制到|粘贴到|设为|调到|填成)\\s*(?:${VALUE_ZH}|废纸篓|[^的\\s]{0,6}${NOUN_ZH})`,
  `[把将]\\s*${THING_ZH}(?:删掉|删除|关掉|勾上|选中|打开)`,
];
const MORE_ZH: readonly string[] = [FILLED_ZH, CALLED_ZH];

const DET_EN = "(?:the|a|an|this|that|these|those|my|all|both|each)\\s+";
const NTH_EN =
  "(?:first|second|third|fourth|fifth|last|next|previous|top|bottom|\\d+(?:st|nd|rd|th)?)";
const THING_EN =
  "(?:link|button|tab|window|page|note|folder|file|document|doc|sheet|spreadsheet|table|row|column|cell|line|item|entry|event|appointment|meeting|reminder|list|contact|message|email|mail|draft|bookmark|dialog|menu|option|checkbox|box|field|form|image|picture|photo|playlist|song|title|name|heading|paragraph|word|sentence|text|selection|sidebar|settings|preferences|download|result|channel|conversation|chat|record|calendar|alarm|timer|card|board|issue|task|icon|slider|switch|toggle)s?";
/** A control is named the way it is written on it: `click Save`, `press "OK"`. */
const LABEL_EN =
  "(?:\\u0001|[Ee]nter|[Rr]eturn|[Ee]scape|[A-Z][\\w+-]*(?:\\s+[A-Z][\\w+-]*){0,3})(?![\\w+-])";
const OBJECT_EN = `(?:${DET_EN}(?:(?!(?:to|for|of|in|on|with|from|that)\\s)\\S+\\s+){0,4}?${THING_EN}|\\u0001|(?:the\\s+)?${NTH_EN}(?:\\s+${THING_EN})?)`;
const NAME_EN = "(?:\\u0001|[A-Z][\\w+-]*(?:\\s+[A-Z][\\w+-]*){0,2}|[\\w.+-]+)";
const CALLED_EN = `(?:called|named|titled|saying)\\s+${NAME_EN}`;
/** What may still follow: "… on the left", "… called Shopping". Nothing after that. */
const END_EN = `(?:\\s+(?:(?:in|on|at|of|from)\\s+(?:the|this|that|my)\\s+(?:\\w+\\s+)?(?:${THING_EN}|left|right|top|bottom|end|corner|desktop)|${CALLED_EN}))?$`;
const PRESS_EN = `(?:[Cc]lick|[Dd]ouble-?\\s?click|[Rr]ight-?\\s?click|[Tt]ap|[Pp]ress|[Hh]it|[Tt]ick|[Uu]ntick|[Uu]ncheck)\\s+(?:on\\s+)?(?:${LABEL_EN}|${OBJECT_EN})`;
const FILL_EN = `[Ff]ill\\s+(?:(?:in|out)\\s+)?(?:${OBJECT_EN}|the\\s+rest)`;
const SCROLL_EN =
  "[Ss]croll\\s+(?:up|down)(?:\\s+a\\s+(?:bit|little))?(?:\\s+to\\s+the\\s+(?:top|bottom|end))?";
const SELECT_EN = `[Ss]elect\\s+(?:all|${OBJECT_EN})`;
const CLOSE_EN = `[Cc]lose\\s+${DET_EN}(?:\\S+\\s+){0,2}?(?:tab|window|dialog|page)s?`;
const PASTE_EN = "[Pp]aste\\s+(?:it|this|that|\\u0001|the\\s+(?:text|link|image|table|list))";
const TYPE_EN = "(?:[Tt]ype|[Ee]nter)";

/** Orders that need no more than their place, before or after them. */
const HANDS_EN: readonly string[] = [PRESS_EN, FILL_EN, SCROLL_EN, SELECT_EN, CLOSE_EN, PASTE_EN];
/** Work that is as often done in a text or a list of ideas: only with the place named first. */
const ORDERS_EN: readonly string[] = [
  ...HANDS_EN.map((order) => order + END_EN),
  `${TYPE_EN}\\s+(?:\\u0001|\\d\\S*|\\S+@\\S+)${END_EN}`,
  `[Ss]earch\\s+(?:\\u0001|for\\s+(?:the\\s+|a\\s+)?${NAME_EN})$`,
  `(?:[Oo]pen|[Dd]elete|[Cc]opy|[Dd]uplicate)\\s+${OBJECT_EN}${END_EN}`,
  // "Create a list of ten names" is a text to write, wherever it then goes.
  `(?:[Cc]reate|[Aa]dd|[Mm]ake)\\s+${OBJECT_EN}(?:\\s+${CALLED_EN})?$`,
  `(?:[Rr]ename|[Dd]rag|[Mm]ove)\\s+${OBJECT_EN}\\s+(?:to|into)\\s+(?:the\\s+|my\\s+)?(?:${NAME_EN}|[\\w.+-]+\\s+${THING_EN})$`,
  `[Cc]hange\\s+${OBJECT_EN}\\s+to\\s+\\u0001$`,
  "(?:[Ss]ave|[Ss]ubmit|[Uu]ndo|[Rr]efresh|[Rr]eload|[Ss]end)(?:\\s+(?:it|this|that|the\\s+(?:page|form|document|file|note|message|email|mail|draft|changes)))?$",
  "[Gg]o\\s+(?:back|forward)$",
];
const MORE_EN: readonly string[] = [
  `${CALLED_EN}$`,
  `(?:the\\s+)?(?:name|e?-?mail|phone|title|subject|date|address)\\s+${NAME_EN}$`,
];

const whole = (lead: string, body: readonly string[], flags = "") =>
  new RegExp(`^${lead}(?:${body.join("|")})$`, flags);
const starts = (lead: string, body: readonly string[]) =>
  new RegExp(`^${lead}(?:${body.join("|")})`);
/**
 * What is left with "strict". The labels are a fixed list: any word with a capital, or anything in
 * quotes, would let "Pay now" in.
 */
const SAFE_ZH = "(?:保存|确[定认]|取消|完成|关闭|返回|刷新|上一[步页]|下一[步页])";
const SAFE_EN = "(?:Save|OK|Cancel|Done|Close|Back|Next|Refresh|Reload)";
const FEW_ZH = [`(?:点击?|点一下)\\s*${SAFE_ZH}(?:按钮)?`, SCROLL_ZH, "(?:保存|刷新)(?:一下)?"];
const FEW_EN = [
  `(?:[Cc]lick|[Pp]ress)\\s+(?:${SAFE_EN}|the\\s+${SAFE_EN}\\s+button)$`,
  `${SCROLL_EN}$`,
  "(?:[Ss]ave|[Rr]efresh|[Rr]eload)(?:\\s+(?:it|the\\s+page))?$",
];
const ORDER_ZH = whole(LEAD_ZH, ORDERS === "all" ? ORDERS_ZH : FEW_ZH);
const ORDER_EN = starts(LEAD_EN, ORDERS === "all" ? ORDERS_EN : FEW_EN);
const CONTINUES_ZH = whole(LEAD_ZH, MORE_ZH);
const CONTINUES_EN = starts(LEAD_EN, MORE_EN);

/** Clauses with quoted text taken out; undefined for what cannot be a plain order. */
function clausesOf(message: string): string[] | undefined {
  const text = message.trim();
  if (!text || text.length > MAX_CHARS) return undefined;
  if (isPrivate(text)) return undefined;
  const plain = text.replace(/"[^"\n]*"|“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|《[^》\n]*》/g, QUOTED);
  if (/[?？`]/.test(plain)) return undefined;
  const clauses = plain
    .split(
      /[,，;；。！!\n：]|:(?=\s|$)|\.(?=\s|$)|\s+(?:and\s+then|and|then)\s+|(?<=[^\s,，;；。])\s*(?:并且?|然后|接着)(?=[点填提保删打关新搜选勾输复粘按刷发把在])/i,
    )
    .map((clause) => clause.trim())
    .filter(Boolean);
  if (clauses.some((clause) => NO_ORDER_ZH.test(clause) || NO_ORDER_EN.test(clause)))
    return undefined;
  return clauses.length ? clauses : undefined;
}
const isOrder = (clause: string) => ORDER_ZH.test(clause) || ORDER_EN.test(clause);
const saysMore = (clause: string) =>
  ORDERS === "all" && (CONTINUES_ZH.test(clause) || CONTINUES_EN.test(clause));

/** "in Safari", "在备忘录的侧边栏里", with what follows it in the same clause. */
function placeFirst(en: string, zh: string): readonly RegExp[] {
  return [
    new RegExp(
      `^${LEAD_EN}(?:[Ii]n|[Uu]sing|[Uu]se|[Oo]pen|[Ll]aunch|[Ss]witch\\s+to|[Gg]o\\s+to)\\s+(?:the\\s+|my\\s+)?(?:${en})(?:\\s+(?:app|${PART_EN}))?(?:$|\\s+(?<rest>.+)$)`,
    ),
    new RegExp(
      `^${LEAD_EN}[Oo]n\\s+(?:the\\s+|my\\s+)(?:${en})\\s+${PART_EN}(?:$|\\s+(?<rest>.+)$)`,
    ),
    new RegExp(
      `^${LEAD_ZH}(?:在|到|切到|切换到|打开|启动|用)\\s*(?:${zh})\\s*(?:的|当前的?|这个)?\\s*(?:(?:里|中)?(?:已?打开的?|开着的)(?:文件夹|文档|${PART_ZH})|${PART_ZH})?\\s*(?:里面?|上面?|中)?\\s*(?<rest>.*)$`,
    ),
  ];
}
/** "click Save in the Safari window": only what hands do, and the app's name ends the place. */
const placeLast = (en: string) =>
  new RegExp(
    `^${LEAD_EN}(?:(?:${HANDS_EN.join("|")})|${TYPE_EN}\\s+(?:\\u0001|\\S+)(?=\\s+into\\s))\\s+(?:in|into|on|to)\\s+(?:the\\s+|my\\s+)?(?:${en})(?:\\s+(?:app|${PART_EN}))?$`,
  );
/** "把 Safari 的窗口关掉": the action has to end the clause, or it is part of a noun. */
const partMoved = (zh: string) =>
  new RegExp(
    `^${LEAD_ZH}把\\s*(?:${zh})\\s*的?\\s*${PART_ZH}\\s*(?:关掉|关上|关闭|最小化|最大化|放大|缩小|刷新|${SCROLL_ZH})(?:一下|一点|吧)?$`,
  );

/** "把文本编辑里开着的单号填进 Safari 页面上的表单": from one app into another. */
const between = (from: string, to: string) =>
  new RegExp(
    `^${LEAD_ZH}把\\s*(?:${from})\\s*(?:里面?|中|上)(?:开着|打开|选中)?的.{1,12}?(?:填进|填到|填入|复制到|粘贴到|拖到)\\s*(?:${to})\\s*(?:里面?|中)?(?:的?\\s*${PART_ZH}\\s*(?:里面?|上面?|中)?(?:的\\s*(?:表单|${NOUN_ZH}))?)?$`,
  );

/** Everyday words: as an app only with "应用" after them. */
const WORDS_ZH = /^(?:预览|日历|邮件|照片|音乐|地图|提醒事项|信息|图书|新闻|家庭|天气|通讯录)$/;
const ANY_EN = "[A-Z][\\w.+-]*(?:\\s+[A-Z][\\w.+-]*){0,2}";
const ANY_ZH = "(?:[A-Z][\\w.+-]*(?:\\s[A-Z][\\w.+-]*)?|[\\u4e00-\\u9fff]{2,5}?)";
/** Another app in the same message: the orders there are orders too. */
const ELSEWHERE: readonly RegExp[] = [
  ...placeFirst(ANY_EN, "(?!)"),
  new RegExp(
    `^${LEAD_ZH}(?:在|到|切到|打开|用)\\s*[^，。]{2,14}?(?:里面?|中|上面?)\\s*(?<rest>.+)$`,
  ),
];

/** The name as it is written, or with "app" after it in any case; aliases in any case. */
function namesOf(name: string, aliases: readonly string[]) {
  const en: string[] = [];
  const zh: string[] = [];
  for (const [i, raw] of [name, ...aliases].entries()) {
    const word = raw.trim();
    if (word.length < 2) continue;
    if (!/^[\x20-\x7e]+$/.test(word)) {
      zh.push(
        WORDS_ZH.test(word) ? `${word}\\s*(?:应用|[Aa]pp|APP)` : `${escaped(word)}(?:应用|浏览器)?`,
      );
      continue;
    }
    const written = i ? either(escaped(word)) : escaped(word);
    en.push(`${written}(?![\\w.])`, `${either(escaped(word))}(?=\\s+app\\b)`);
    zh.push(`${written}(?!\\w|\\.\\w)(?:\\s*(?:应用|浏览器))?`);
  }
  return { en: en.join("|") || "(?!)", zh: zh.join("|") || "(?!)" };
}

/** Whether it is worth looking which app is meant: no more than a first, cheap look. */
export const mayOrder = (message: string) =>
  /[在到用把]|打开|启动|\b(?:in|into|on|to|use|using|open|launch)\b/i.test(message) &&
  clausesOf(message) !== undefined;

/**
 * The message orders work in this app and nothing else. `aliases` are what people call it; `id` is
 * its bundle id, so an app about passwords or money is known under any name.
 */
export function worksIn(
  message: string,
  name: string,
  aliases: readonly string[] = [],
  id = "",
): boolean {
  // Asked for every installed app, and nearly none of them is named.
  const said = message.toLowerCase();
  if (![name, ...aliases].some((word) => said.includes(word.trim().toLowerCase()))) return false;
  if ([name, ...aliases, id].some(isPrivate)) return false;
  const clauses = clausesOf(message);
  if (!clauses) return false;
  const { en, zh } = namesOf(name, aliases);
  const first = placeFirst(en, zh);
  const forms =
    ORDERS === "all"
      ? [placeLast(en), partMoved(zh), between(zh, ANY_ZH), between(ANY_ZH, zh)]
      : [];
  let here = false;
  let ordered = false;
  /** A place on its own ("在 Safari 的页面上，"): the next clause has to be the order. */
  let open = false;
  for (const clause of clauses) {
    if (forms.some((pattern) => pattern.test(clause))) {
      here = ordered = true;
      open = false;
      continue;
    }
    const place = first.map((pattern) => pattern.exec(clause)).find((found) => found);
    const other = place ? undefined : ELSEWHERE.map((p) => p.exec(clause)).find((found) => found);
    const rest = (place ?? other)?.groups?.rest?.trim();
    if (place && !rest && !open) {
      here = open = true;
      continue;
    }
    if (rest && (isOrder(rest) || (place && ordered && saysMore(rest)))) {
      if (place) here = true;
      ordered = true;
      open = false;
      continue;
    }
    if (isOrder(clause)) {
      ordered = true;
      open = false;
      continue;
    }
    if (ordered && !open && saysMore(clause)) continue;
    return false;
  }
  return here && ordered && !open;
}

/** The window the work was in, without the app's name. */
const THAT_ZH = "(?:刚才的?|那个|这个|当前的?|上面的?)";
const GOES_ON_ZH = whole(LEAD_ZH, [
  "(?:继续|接着)填(?:写)?(?:剩下|其余|下面|后面)的?(?:部分|字段|内容)?(?:吧)?",
  "(?:提交|保存|发送|撤销)(?:一下|吧|它|表单|上一步)?",
  `(?:点击?|点一下)\\s*(?:${BUTTON_ZH}|第[一二三四五六七八九十\\d]{1,3}[个条项]?(?:链接|按钮|标签页?|选项|图标|菜单|输入框|复选框))`,
  PRESS_ZH,
  `填(?:写|入|上)?\\s*(?:${FILLED_ZH}|剩下的|其余的)`,
  "勾选\\s*(?:\\u0001|[^的]{0,8}(?:条款|协议|选项|复选框))",
  SCROLL_ZH,
  `在\\s*${THAT_ZH}\\s*${PART_ZH}\\s*(?:里面?|上面?|中)?\\s*(?:${ORDERS_ZH.join("|")})`,
]);
const GOES_ON_EN = whole(LEAD_EN, [
  "[Ff]inish\\s+the\\s+form",
  "(?:[Ss]ubmit|[Ss]ave|[Ss]end|[Uu]ndo)(?:\\s+(?:it|the\\s+(?:form|page|note|message|changes)))?(?:\\s+(?:now|please))?",
  // "Press Kit" and "Hit the right note" are no clicks: a label known from buttons, or a control.
  `(?:[Cc]lick|[Pp]ress|[Tt]ap|[Hh]it|[Tt]ick)\\s+(?:on\\s+)?(?:\\u0001|(?:Enter|Return|Escape|Save|Submit|OK|Cancel|Next|Continue|Done|Send|Close|Search|Log\\s?in|Sign\\s?(?:in|up))|the\\s+(?:\\S+\\s+){0,3}?(?:button|link|tab|checkbox|option|menu|icon))`,
  "[Ff]ill\\s+(?:in|out)\\s+the\\s+(?:rest|form|(?:other|remaining)\\s+fields)",
  "[Ss]croll\\s+(?:up|down)(?:\\s+a\\s+(?:bit|little))?",
  `(?:${HANDS_EN.join("|")}|(?:[Ss]ave|[Ss]ubmit|[Dd]elete|[Uu]ndo)\\s+(?:it|this|that|${OBJECT_EN}))\\s+(?:in|on)\\s+(?:that|this|the\\s+same)\\s+${PART_EN}`,
]);

/** The message only goes on with the work in the window of the message before it. */
export function goesOn(message: string): boolean {
  if (ORDERS === "strict") return false;
  const clauses = clausesOf(message);
  if (!clauses) return false;
  const orders = clauses.filter(
    (clause) => !/^(?:ok|okay|yes|thanks|好的?|谢谢|对|可以了)$/i.test(clause),
  );
  return (
    orders.length > 0 &&
    orders.every((clause) => GOES_ON_ZH.test(clause) || GOES_ON_EN.test(clause))
  );
}
