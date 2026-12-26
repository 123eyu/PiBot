import type { IntentPack, VolumeSetRule } from "./intent-grammar.ts";

const words = (text: string): readonly string[] => text.trim().split(/\s+/);

const ZH_PAGE_OBJ = "(?:这(?:一)?页|当前(?:页面|网页)|这(?:个)?(?:页面|网页)|页面|网页)";
const ZH_DEV = "(?:(?:这(?:台|个)?|我的?)?(?:系统|电脑)的?)";
const ZH_SOUND = "(?:音量|声音|volume|sound)";
const ZH_VOL_TARGET = `(?:${ZH_DEV}?${ZH_SOUND})`;
const ZH_DEGREE = "(?:一?点儿?|一点点|一?些)";
const ZH_SET_VERB =
  "(?:调到|调至|调成|调为|设为|设置为|设成|定为|定到|开到|放到|降到|升到|打到|改到|改成|改为)";
const ZH_NUM_BARE =
  "(?:\\d{1,3}%?|百分之[零〇一二两三四五六七八九十百]+|[零〇一二两三四五六七八九十百]+%?)";
const ZH_FRONT_TAIL =
  "(?:(?:调|切|拉|唤)(?:出来|过来|回来)|(?:切|调|拉|放)(?:到|至)(?:前台|最?前面(?:来)?))";

function zhVolumeSet(noun: string, minBareLevel?: number): readonly VolumeSetRule[] {
  const target = `${ZH_DEV}?${noun}`;
  const opt = minBareLevel !== undefined ? { minBareLevel } : {};
  return [
    {
      pattern: new RegExp(
        `^(?:把)?${target}[,\\s]*${ZH_SET_VERB}\\s*(?<level>.+?)(?:\\s*一下)?$`,
        "i",
      ),
      ...opt,
    },
    {
      pattern: new RegExp(
        `^(?:调|设置)(?:一下)?${target}(?:到|为|至|成)\\s*(?<level>.+?)(?:\\s*一下)?$`,
        "i",
      ),
      ...opt,
    },
    { pattern: new RegExp(`^${target}[,\\s]*(?<level>${ZH_NUM_BARE})$`, "i"), ...opt },
  ];
}

/**
 * Reviewed Chinese intent pack. Every expression, alias, recognition error, and clause blocker is
 * curated data; adding another language means adding a new pack here, never changing the matcher.
 */
export const ZH_INTENT_PACK: IntentPack = {
  id: "zh",
  wakeWords: ["嘿", "嗨", "喂", "哎", "诶", "你好", "哈喽"],
  fillers: [
    /^(?:好的?|哎呀?|诶|嗯+|呃+|额+|啊+|唔+|那个)[,\s]+/,
    // ASR often omits the comma between a short vocal filler and the command.
    /^(?:嗯+|呃+|额+)(?=[帮请麻把切打启调静取往向回返前刷开拉直再我这页浏声系电音快赶])/,
  ],
  politeQuestions: [
    {
      // Capability prefixes ("能"/"可以"/"能不能"/"可不可以") count as a request only with an
      // explicit request marker ("帮我", "给我", "帮忙", "麻烦", "请", or "你/您 + 帮").
      before:
        /^(?:(?:能不能|可不可以|(?:能|可以)(?!不))(?:(?:麻烦|请)(?:你|您)?(?:帮我|给我|帮忙)?|(?:你|您)(?:帮我|帮忙|帮)|(?:帮我|给我|帮忙))|(?:你|您)(?:能不能|可不可以|(?:能|可以)(?!不))(?:麻烦|请)?(?:帮我|给我|帮忙|帮))[,\s]*/,
      after: /(?:[,\s]*(?:吗|好吗|行吗|可以吗|谢谢你?))?$/,
    },
    {
      before:
        /^(?:(?:快(?:点儿?)?|赶紧|赶快)[,\s]*)?(?:(?:请|麻烦|劳驾)?(?:你|您)?(?:帮我|给我|帮忙)|(?:请|麻烦|劳驾)(?:你|您)?)[,\s]*/,
      after: /[,\s]*(?:好吗|行吗|可以吗|行不行|好不好)$/,
    },
  ],
  politeBefore: [
    /^(?:谢谢你?|多谢)[,\s]+/,
    /^(?:赶紧|赶快|快点儿?)[,\s]*/,
    // Guard bare "快" with a command-start lookahead so apps like "快手" stay intact.
    /^快(?:[,\s]+|(?=[帮请麻把切打启调静取往向回返前刷开拉再音量声]))/,
    /^(?:(?:请|麻烦|劳驾)(?:你|您)?(?:帮我|给我|帮忙)?|帮我|给我|帮忙)[,\s]*/,
    /^我想[,\s]*/,
  ],
  // Attached single-char particles ("吧") and trailing "一下" live in `trailingParticles` so
  // whole app names ("百度贴吧") and object-verb frames ("微信打开一下") win before cutting.
  politeAfter: [
    /(?:[,\s]*(?:谢谢你?|多谢|辛苦了|快点儿?|赶紧|赶快|就好|就行了?|就好了|好吗|(?:给我|让我)看(?:一下|下|看))|[,\s]+(?:快|吧|呀|啊|哦|哈|呗))$/,
  ],
  // Only remove mid-sentence "给我/帮我/帮忙" directly before a command verb (never before "看"/"查").
  politeInfixes: [
    /(?:帮我|给我|帮忙)(?=[调条放开加拉提升高减降压关静取消解恢打启切唤转跳往向返反回退前刷重大小低响轻])/g,
  ],
  trailingParticles: [/(?:吧|呀|啊|哦|哈|呗)$/, /(?<=.)\s*一下$/],
  appSuffixes: [/(?:(?:这个|那个)\s*)?(?:应用|软件|程序|窗口|(?<![a-z])app)$/i],
  appPrefixes: [/^(?:刚才(?:那个|这个)?的|刚才(?:那个|这个))/],
  sentenceReject: [
    // Negation and refusal (keeps polite 能不能/可不可以/行不行/好不好 and names like 不背单词).
    /(?:不要|不用|不必|不想|(?<!能)不能|(?<!可)不可|(?<!行)不行|(?<!好)不好|没让|没有|没叫|没说|算了|先别|先不|千万别|莫要|打不开|切不过去|调不了|(?<!特)别)/,
    // Self-correction and hesitation stops.
    /(?:不对|不是|搞错了|说错了|重来|换一个|等等|等一下)/,
    // Conditions, time clauses, and deferred intent.
    /(?:如果|要是|假如|假设|只要|除非|虽然|尽管|即使|哪怕|否则|不然|以免|免得|的话|之前|之后|以前|以后|的时候|等会儿?|待会儿?|一会儿?|过会儿?)/,
    // Speech reports, hearsay, and meta-references.
    /(?:他说|她说|你说|我说|别人说|有人说|刚才说|刚刚说|以为|觉得|意思是?|是指|叫做|叫作|写着|写的是|指的是|这几个字|这个词|这句话)/,
    // Interrogative words that never appear in polite requests (handles omitted '?').
    /(?:为什么|为何|怎么|如何|什么|哪个|哪儿|哪里|几点|多少|是否|有没有|是不是|要不要|用不用|对不对|谁)|呢$/,
    // Compound / second-order joiners and never-local sensitive verbs (keeps 支付宝 and 另外开一个标签页).
    /(?:然后|接着|顺便|并且|同时|而且|或者|还是|以及|另外(?!(?:打开|新建|开)(?:一下|下|一?个)?(?:新)?标签页)|还要|第一步|第二步|发送|发给|发消息|付款|支付给|转账|购买|下单|删除|删掉|卸载|提交|授权|批准)/,
  ],
  scopeAffixes: [
    { pattern: new RegExp(`^(?:把)?${ZH_PAGE_OBJ}[,\\s]*`), kinds: ["scroll", "page"] },
    { pattern: /^(?:把)?浏览器[,\s]*/, kinds: ["scroll", "page"], browser: true },
  ],
  appSlotReject: [
    // Second clauses, time expressions, conditions, and meta comments.
    /(?:之前|之后|以前|以后|的时候|的话|然后|接着|顺便|并且|同时|而且|但是|不过|可是|或者|还是|以及|因为|所以|如果|要是|假如|只要|除非|虽然|尽管|即使|哪怕|否则|不然|以免|免得|为了|以便|才怪|第一步|第二步|这几个字|这个词|这句话)/,
    // Negation, self-correction, and refusal (leaves leading "不" in real names like "不背单词").
    /(?:不对|不是|不用|不要|不行|不能|不好|不必|算了|没让|没有|打不开|别开|关掉|关闭|退出|卸载|删除|先别|先不)|[别没]/,
    // Questions, speech reports, and uncertainty.
    /(?:为什么|为何|怎么|如何|什么|哪个|哪儿|哪里|几点|多少|是否|有没有|行不行|好不好|可不可以|能不能|告诉我|他说|她说|你说|我说|觉得|意思|以为|好像|大概|可能|应该|是不是)|[吗呢谁]/,
    // Multi-char action phrases indicating a compound request (keeps single chars in app names safe).
    /(?:一下|打开|启动|切到|切换到|调出来|发消息|发个|发给|发送|搜一下|搜索|查一下|看看|看下|看一下|帮我|给我|让我|问一下|写一个|写个|输入(?!法)|点击|点一下|登录|付款|支付给|购买|提交|授权|新建|创建|下载|安装|复制|粘贴|截图|翻译(?:一下|成|为|这)|总结|现在|刚才|上一个|前一个|下一个)/,
    // Particles and joiners that never belong inside an unreviewed app name (trailing "中" only,
    // so proper names like "中国银行" stay intact).
    /[是的了着过和跟与或及把被让给在里]|中$/,
    // Ordinal and demonstrative non-app targets ("第一个", "那个文件", "昨天那张表").
    /(?:^第[一二两三四五六七八九十\d]+[个项条页张份篇]?$|[这那][个些张份篇])/,
    // Mid-slot clause adverbs ("微信再搜", "微信才怪", "微信先看").
    /(?<=.)[先再就都也还却只才]/,
  ],
  genericAppTargets: new Set(
    words(
      "它 这个 那个 这 那 我的 你的 应用 软件 程序 窗口 浏览器 页面 网页 首页 主页 主界面 顶部 底部 上面 下面 前面 后面 刚才 当前 刚刚 刚刚的 标签 新标签 标签页 文件 文件夹 文档 链接 网址 网站 图片 视频 音频 桌面 下载 刚才那个 刚才的 上一个 前一个 下一个 最后一个 第一个 第二个 当前窗口 这个窗口 那个窗口 这个文件 那个文件 英文 英语 中文 汉语 日文 日语 韩文 韩语 拼音 一下 下 去 来",
    ),
  ),
  scrollPhrases: [
    {
      command: { kind: "scroll", direction: "down" },
      // Deliberately excludes "一点"/"一点儿"/"一些"/"一小段": small scrolls stay with the model.
      pattern:
        /^(?:(?:[往向]下[,\s]+)?(?:再|继续)?(?:[往向]下|下)(?:滚动?|滚滚|滑动?|滑滑|翻翻?)(?:一?页|页面|网页)?|scroll\s+down(?:\s*(?:一?页|页面|网页))?)$/,
    },
    {
      command: { kind: "scroll", direction: "up" },
      pattern:
        /^(?:(?:[往向]上[,\s]+)?(?:再|继续)?(?:[往向]上|上)(?:滚动?|滚滚|滑动?|滑滑|翻翻?)(?:一?页|页面|网页)?|scroll\s+up(?:\s*(?:一?页|页面|网页))?)$/,
    },
    {
      command: { kind: "scroll", direction: "top" },
      pattern: new RegExp(
        `^(?:直接|一直)?(?:(?:[往向]上)?(?:滚动?|滑动?|拉|翻|跳)(?:到|回)|回到)${ZH_PAGE_OBJ}?(?:的)?(?:最?顶部|最?顶上|顶端|最?顶|最上面|最上边|最上头|页首|页头)(?:去)?$`,
      ),
    },
    {
      command: { kind: "scroll", direction: "bottom" },
      pattern: new RegExp(
        `^(?:直接|一直)?(?:[往向]下)?(?:滚动?|滑动?|拉|翻|跳)到${ZH_PAGE_OBJ}?(?:的)?(?:最?底部|底端|最?底|最下面|最下边|最底下|最下头|页尾|页底)(?:去)?$`,
      ),
    },
  ],
  pagePhrases: [
    {
      command: { kind: "page", action: "back" },
      // Includes reviewed ASR errors "返回上一夜" and "反回上一页" without matching bare "上一夜".
      pattern:
        /^(?:(?:再)?(?:返回|反回|回到|退回|切回)到?(?:(?:上|前)一(?:[页夜]|个?(?:页面|网页))|刚才那(?:一?页|个?(?:页面|网页)))|上一(?:页|个?(?:页面|网页))|(?:再)?[往向]?后退(?:一页)?|go\s+back\s*一页)(?:去)?$/,
    },
    {
      command: { kind: "page", action: "back" },
      pattern: /^(?:go\s+)?back(?:\s*一页)?$/,
      requireBrowserScope: true,
    },
    {
      command: { kind: "page", action: "forward" },
      pattern: /^(?:(?:再)?[往向]?前进(?:一页|到下一页)|(?:再)?[往向]前进|go\s+forward\s*一页)$/,
    },
    {
      command: { kind: "page", action: "forward" },
      pattern: /^(?:(?:再)?前进|(?:go\s+)?forward(?:\s*一页)?)$/,
      requireBrowserScope: true,
    },
    {
      command: { kind: "page", action: "reload" },
      pattern: new RegExp(
        `^(?:刷新|重新加载|重新载入|重载)(?:\\s*(?:一下|下))?(?:\\s*${ZH_PAGE_OBJ})?$`,
      ),
    },
    {
      command: { kind: "page", action: "reload" },
      pattern: new RegExp(`^(?:refresh|reload)(?:\\s*(?:一下|下))?\\s*${ZH_PAGE_OBJ}$`),
    },
    {
      command: { kind: "page", action: "reload" },
      pattern: /^(?:refresh|reload)$/,
      requirePageScope: true,
    },
    {
      command: { kind: "page", action: "new_tab" },
      // Bare "新标签" without a verb or "页" can name a label and stays with the model.
      pattern:
        /^(?:(?:再|另外|另)?(?:打开|新建|开)(?:一下|下|一?个)?(?:新标签页?|另一?个标签页|标签页)|(?:再|另外|另)?(?:打开|新建|开)(?:一?个|一下|下)?\s*(?:(?:a\s+)?new|another)\s+tab|新标签页)$/,
    },
  ],
  volumePhrases: [
    {
      command: { kind: "volume", action: "up" },
      // Requires an audio word ("音量"/"声音") or plain "大声一点"; bare "再调大一点" goes to model.
      // Includes reviewed ASR error "条大" ("音量条大一点").
      pattern: new RegExp(
        `^(?:(?:把)?${ZH_VOL_TARGET}[,\\s]*(?:再)?(?:调大|条大|调高|放大|开大|加大|拉高|提高|升高)(?:${ZH_DEGREE}|一下)?|(?:调大|条大|调高|放大|开大|加大|提高)(?:一下)?\\s*${ZH_VOL_TARGET}${ZH_DEGREE}?|${ZH_VOL_TARGET}[,\\s]*(?:再)?(?:大|高|响)${ZH_DEGREE}|大声${ZH_DEGREE})$`,
      ),
    },
    {
      command: { kind: "volume", action: "down" },
      // Requires an audio word ("音量"/"声音") or plain "小声一点"; bare "调低一点" goes to model.
      pattern: new RegExp(
        `^(?:(?:把)?${ZH_VOL_TARGET}[,\\s]*(?:再)?(?:调小|调低|放小|开小|减小|降低|拉低|压低)(?:${ZH_DEGREE}|一下)?|(?:调小|调低|放小|开小|减小|降低)(?:一下)?\\s*${ZH_VOL_TARGET}${ZH_DEGREE}?|${ZH_VOL_TARGET}[,\\s]*(?:再)?(?:小|低|轻)${ZH_DEGREE}|小声${ZH_DEGREE})$`,
      ),
    },
    {
      command: { kind: "volume", action: "mute" },
      // "声音关了" without "把" reports state; "把电脑关掉" is shutdown, so never match it here.
      pattern: new RegExp(
        `^(?:(?:开|开启|打开|设为|调成)?静音|把${ZH_DEV}?静音(?:打开|开启)|(?:把)?${ZH_DEV}${ZH_SOUND}?[,\\s]*(?:静音|消音|调成静音|设为静音|mute)|(?:把)?${ZH_VOL_TARGET}[,\\s]*(?:关掉|关闭|静音|消音|调成静音|设为静音|mute)|把${ZH_VOL_TARGET}[,\\s]*关了|(?:关掉|关闭)(?:一下)?\\s*${ZH_VOL_TARGET}|mute(?:\\s*一下)?(?:\\s*${ZH_VOL_TARGET})?)$`,
      ),
    },
    {
      command: { kind: "volume", action: "unmute" },
      pattern: new RegExp(
        `^(?:(?:取消|关闭|关掉|解除)(?:一下)?\\s*${ZH_DEV}?静音|把${ZH_DEV}?静音(?:取消|关掉|关了|关闭|解除)(?:掉|了)?|${ZH_DEV}?静音(?:取消|关掉|关闭|解除)(?:掉)?|(?:把)?${ZH_DEV}${ZH_SOUND}?[,\\s]*(?:取消静音|解除静音|unmute)|(?:把)?${ZH_VOL_TARGET}[,\\s]*(?:打开|开启|恢复|开回来?|放回来|取消静音|解除静音|unmute)|(?:打开|开启|恢复)(?:一下)?\\s*${ZH_VOL_TARGET}|unmute(?:\\s*一下)?(?:\\s*${ZH_VOL_TARGET})?)$`,
      ),
    },
  ],
  volumeSetFrames: [
    ...zhVolumeSet("(?:音量|volume)"),
    // Numbers below 10 after "声音" without % can select a voice ("声音二") and go to the model.
    ...zhVolumeSet("(?:声音|sound)", 10),
  ],
  openFrames: [
    {
      pattern: new RegExp(`^(?:把|将)\\s*(?<app>.+?)\\s*${ZH_FRONT_TAIL}(?:\\s*(?:一下|下))?$`),
      front: true,
    },
    { pattern: /^(?:把|将)\s*(?<app>.+?)\s*(?:打开|启动|开)(?:\s*(?:一下|下))?$/ },
    {
      pattern:
        /^(?:切换?(?:到|至|回来?到?)|转到|跳到)(?:一下|下)?\s*(?<app>.+?)(?:\s*(?:去|那边|那里))?$/,
      front: true,
    },
    {
      pattern: /^回到\s*(?<app>.+?)(?:\s*去)?$/,
      front: true,
      requireReviewedWithoutAppWord: true,
    },
    { pattern: /^(?:调出|切出|拉出|唤出)(?:一下|下)?\s*(?<app>.+?)(?:\s*一下)?$/, front: true },
    { pattern: /^(?:打开|启动)(?:一下|下|一?个)?\s*(?<app>.+?)(?:\s*一下)?$/ },
    { pattern: /^开(?:一下|下|一?个)\s*(?<app>.+?)(?:\s*一下)?$/ },
    { pattern: /^开\s+(?<app>[A-Za-z0-9].+?)(?:\s*一下)?$/ },
    { pattern: /^开\s*(?<app>.+?)(?:\s*一下)?$/, requireReviewedWithoutAppWord: true },
    {
      pattern: new RegExp(`^(?<app>.+?)[,\\s]*${ZH_FRONT_TAIL}(?:\\s*(?:一下|下))?$`),
      front: true,
    },
    {
      pattern:
        /^(?<app>.+?)[,\s]*(?:(?:帮我|给我|帮忙)\s*(?:打开|启动|开)(?:\s*(?:一下|下))?|(?:打开|启动|开)\s*(?:一下|下))$/,
    },
  ],
  numbers: {
    percentPrefix: ["百分之"],
    exact: { 两: 2, 一半: 50 },
    tenChar: "十",
    tenDigits: { 零: 0, 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 },
  },
  apps: [
    { canonical: "微信", names: ["微信", "WeChat"], aliases: ["威信", "微辛", "微心", "微新"] },
    { canonical: "企业微信", names: ["企业微信", "WeCom"], aliases: ["企微", "企威", "企业威信"] },
    { canonical: "钉钉", names: ["钉钉", "DingTalk"], aliases: ["丁丁", "叮叮", "盯盯"] },
    { canonical: "飞书", names: ["飞书", "Feishu", "Lark"], aliases: ["飞输", "飞鼠"] },
    { canonical: "QQ", names: ["QQ"], aliases: ["扣扣"] },
    { canonical: "QQ音乐", names: ["QQ音乐", "QQ 音乐"], aliases: ["扣扣音乐"] },
    { canonical: "网易云音乐", names: ["网易云音乐"], aliases: ["网易云", "云音乐"] },
    {
      canonical: "Google Chrome",
      names: ["Google Chrome", "Chrome"],
      aliases: ["谷歌浏览器", "chrome浏览器", "chrome 浏览器", "克罗姆"],
    },
    {
      canonical: "Safari",
      names: ["Safari"],
      aliases: ["safari浏览器", "safari 浏览器", "苹果浏览器"],
    },
    {
      canonical: "Microsoft Edge",
      names: ["Microsoft Edge", "Edge"],
      aliases: ["edge浏览器", "edge 浏览器", "微软浏览器"],
    },
    {
      canonical: "Firefox",
      names: ["Firefox", "火狐浏览器"],
      aliases: ["火狐", "firefox浏览器", "firefox 浏览器"],
    },
    {
      canonical: "Visual Studio Code",
      names: ["Visual Studio Code", "VS Code"],
      aliases: ["vscode", "vsc"],
    },
    { canonical: "腾讯会议", names: ["腾讯会议"], aliases: ["腾迅会议"] },
    {
      canonical: "备忘录",
      names: ["备忘录"],
      installedNames: ["Notes"],
      aliases: ["苹果备忘录", "备忘路"],
    },
    { canonical: "计算器", names: ["计算器"], installedNames: ["Calculator"] },
    { canonical: "邮件", names: ["邮件"], installedNames: ["Mail"], requireAppWord: true },
    { canonical: "地图", names: ["地图"], installedNames: ["Maps"], requireAppWord: true },
    { canonical: "预览", names: ["预览"], installedNames: ["Preview"], requireAppWord: true },
    { canonical: "照片", names: ["照片"], installedNames: ["Photos"], requireAppWord: true },
    { canonical: "日历", names: ["日历"], installedNames: ["Calendar"], requireAppWord: true },
    { canonical: "音乐", names: ["音乐"], installedNames: ["Music"], requireAppWord: true },
    { canonical: "访达", names: ["访达", "Finder"] },
    {
      canonical: "系统设置",
      names: ["系统设置", "System Settings"],
      aliases: ["系统偏好设置", "电脑设置"],
    },
    { canonical: "文本编辑", names: ["文本编辑", "TextEdit"] },
    { canonical: "记事本", names: ["记事本", "Notepad"] },
    {
      canonical: "文件资源管理器",
      names: ["文件资源管理器", "资源管理器", "File Explorer"],
    },
    { canonical: "终端", names: ["终端", "Terminal"], aliases: ["命令行"] },
    { canonical: "WPS Office", names: ["WPS Office", "WPS"], aliases: ["wps办公"] },
    { canonical: "哔哩哔哩", names: ["哔哩哔哩", "Bilibili"], aliases: ["b站"] },
    { canonical: "小红书", names: ["小红书"] },
    { canonical: "抖音", names: ["抖音"] },
    { canonical: "剪映", names: ["剪映", "CapCut"] },
    { canonical: "百度网盘", names: ["百度网盘"], aliases: ["百度云"] },
    { canonical: "印象笔记", names: ["印象笔记", "Evernote"] },
    { canonical: "有道词典", names: ["有道词典", "网易有道词典"] },
    { canonical: "腾讯文档", names: ["腾讯文档"] },
    { canonical: "金山文档", names: ["金山文档"] },
    { canonical: "腾讯视频", names: ["腾讯视频"] },
    { canonical: "爱奇艺", names: ["爱奇艺"] },
    { canonical: "优酷", names: ["优酷"] },
    { canonical: "夸克", names: ["夸克", "夸克浏览器"] },
    { canonical: "迅雷", names: ["迅雷"] },
    { canonical: "高德地图", names: ["高德地图"] },
    { canonical: "百度地图", names: ["百度地图"] },
    { canonical: "支付宝", names: ["支付宝", "Alipay"] },
    { canonical: "淘宝", names: ["淘宝"] },
    { canonical: "京东", names: ["京东"] },
    { canonical: "拼多多", names: ["拼多多"] },
    { canonical: "美团", names: ["美团"] },
    { canonical: "豆瓣", names: ["豆瓣"] },
    { canonical: "知乎", names: ["知乎"] },
    { canonical: "搜狗输入法", names: ["搜狗输入法"] },
    { canonical: "网易邮箱大师", names: ["网易邮箱大师", "邮箱大师"] },
  ],
  cjkTokens: words(
    "打开 启动 开一下 开下 切到 切至 切换 切换到 切换至 切回 切回来 调出 调出来 切出来 切到前台 拉出来 唤出来 前台 最前面 一下 应用 软件 程序 浏览器 麻烦 劳驾 帮我 给我 帮忙 能不能 可不可以 谢谢 谢谢你 多谢 辛苦了 赶紧 赶快 快点 往下 向下 往上 向上 滚动 滑动 翻页 往下翻 往上翻 页面 网页 顶部 最顶部 最顶上 顶端 最上面 底部 最底部 底端 最下面 返回 反回 回到 退回 上一页 上一夜 上一个 刚才那 后退 前进 往前进 下一页 刷新 重新加载 重新载入 重载 新建 另外 新标签 标签页 新标签页 系统 电脑 音量 声音 静音 调大 条大 调高 放大 开大 加大 拉高 提高 升高 调小 调低 调低些 放小 开小 减小 降低 拉低 压低 大声 小声 大一点 小一点 高一点 低一点 响一点 轻一点 一点儿 开启 设为 设置为 设成 调成 调为 调到 调至 定为 定到 开到 放到 降到 升到 打到 设置 关掉 关闭 消音 取消 解除 恢复 开回来 百分之 我想 就好 就行 好吗 开个 这个 那个 窗口 刚才 切过来 前面 前面来 拉到 最底下 最上边 最下边 最上头 最下头 页尾 页底 页首 页头 滚回 滑回 翻回 拉回 滑滑 滚滚 这页 这一页 当前 一半 直接",
  ),
};

/** Command gerunds rewritten to base verbs only after stripping "would/do you mind". */
const EN_GERUND_TO_BASE: Readonly<Record<string, string>> = {
  adjusting: "adjust",
  bringing: "bring",
  bumping: "bump",
  changing: "change",
  clicking: "click",
  creating: "create",
  decreasing: "decrease",
  dropping: "drop",
  firing: "fire",
  flipping: "flip",
  focusing: "focus",
  getting: "get",
  going: "go",
  hitting: "hit",
  increasing: "increase",
  jumping: "jump",
  launching: "launch",
  lowering: "lower",
  making: "make",
  moving: "move",
  muting: "mute",
  navigating: "navigate",
  opening: "open",
  paging: "page",
  pressing: "press",
  pulling: "pull",
  putting: "put",
  raising: "raise",
  reducing: "reduce",
  refreshing: "refresh",
  reloading: "reload",
  restoring: "restore",
  scrolling: "scroll",
  setting: "set",
  silencing: "silence",
  starting: "start",
  switching: "switch",
  taking: "take",
  turning: "turn",
  unmuting: "unmute",
};

const EN_POLITE_TAIL =
  "(?:please|for\\s+me|for\\s+a\\s+(?:moment|sec(?:ond)?)|thanks(?:\\s+a\\s+lot)?|thank\\s+you|real\\s+quick|quick(?:ly)?)";
const EN_PAGE_OF = "(?:\\s+of\\s+(?:(?:the|this)\\s+)?(?:current\\s+)?(?:web\\s*)?page)?";
const EN_TO_END = "(?:all\\s+the\\s+way|right|straight)";
const EN_VOL_STEP = "(?:a\\s+(?:bit|little(?:\\s+bit)?|notch|touch))";
const EN_COMPUTER_SCOPE = "(?:\\s+(?:on|of)\\s+(?:this|the|my)\\s+(?:computer|system))?";
const EN_VOL_OBJ = `(?:(?:(?:the|my|this)\\s+)?(?:(?:system|computer)\\s+)?(?:volume|sound)${EN_COMPUTER_SCOPE})`;
const EN_AUDIO_OBJ = `(?:(?:(?:the|my|this)\\s+)?(?:(?:system|computer)\\s+)?(?:sound|volume|audio)${EN_COMPUTER_SCOPE})`;
const EN_MUTE_OBJ = `(?:${EN_AUDIO_OBJ}|(?:(?:the|my|this)\\s+)?(?:computer|system))`;
const EN_FRONT_DEST =
  "(?:back\\s+)?(?:up(?:\\s+front)?|(?:to|in(?:to)?)\\s+(?:the\\s+)?(?:front|foreground))";

const EN_UNITS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
};
const EN_TENS: Readonly<Record<string, number>> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
};
const EN_EXACT: Readonly<Record<string, number>> = {
  half: 50,
  zero: 0,
  ...EN_UNITS,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  ...EN_TENS,
};

/**
 * Reviewed English intent pack. Ambiguous everyday nouns ("notes", "mail", "music") are omitted
 * from `apps` so lowercase "open notes" keeps going to `isAppName` (and thus to the model).
 */
export const EN_INTENT_PACK: IntentPack = {
  id: "en",
  wakeWords: ["hey", "hi", "hello", "ok", "okay"],
  fillers: [/^(?:um+|uh+m?|er+|hmm+|ok(?:ay)?|alright|all\s+right|hey)[,\s]+/i],
  politeQuestions: [
    {
      before: /^(?:could|can|would)\s+you(?:\s+(?:please|quickly|real\s+quick))?[,\s]+/i,
      after: new RegExp(`(?:[,\\s]+${EN_POLITE_TAIL})*$`, "i"),
    },
    {
      before: /^(?:would|do)\s+you\s+mind[,\s]+/i,
      after: new RegExp(`(?:[,\\s]+${EN_POLITE_TAIL})*$`, "i"),
      rewriteLeadingGerund: EN_GERUND_TO_BASE,
    },
    {
      before: /^/,
      after: new RegExp(
        `(?:[,\\s]+${EN_POLITE_TAIL})*[,\\s]+(?:would|could|will)\\s+you(?:[,\\s]+${EN_POLITE_TAIL})*$`,
        "i",
      ),
    },
  ],
  politeBefore: [
    /^(?:please|kindly|thanks(?:\s+a\s+lot)?|thank\s+you|real\s+quick|quick(?:ly)?|for\s+me|for\s+a\s+(?:moment|sec(?:ond)?))[,\s]+/i,
    /^(?:help\s+me(?:\s+to)?|let'?s)[,\s]+/i,
  ],
  politeAfter: [new RegExp(`[,\\s]+(?:${EN_POLITE_TAIL}|(?:would|could|will)\\s+you)$`, "i")],
  politeInfixes: [/(?:,\s*|\s+)for\s+(?:me|a\s+(?:moment|sec(?:ond)?))(?:\s*,)?(?=[,\s]|$)/gi],
  appSuffixes: [/(?<![a-z])(?:app|application|window)$/i],
  appPrefixes: [/^(?:the|my)\s+/i],
  sentenceReject: [
    // Negation and refusal.
    /\b(?:not|no|never|don't|dont|do\s+not|doesn't|doesnt|does\s+not|didn't|didnt|did\s+not|won't|wont|will\s+not|wouldn't|wouldnt|would\s+not|can't|cant|cannot|can\s+not|shouldn't|shouldnt|should\s+not|stop|cancel|nope|nah)\b/i,
    // Self-correction and hesitation stops.
    /\b(?:actually|instead|rather\s+than|wait|hold\s+on|never\s+mind|nevermind|wrong|oops|scratch\s+that|forget\s+(?:it|that)|i\s+meant)\b/i,
    // Conditions and deferred time clauses (keeps "After Effects" intact).
    /\b(?:if|unless|when|whenever|while|until|till|before|because|since|although|though|whether|whereas|otherwise|later|tomorrow|tonight)\b|(?<!adobe\s)\bafter\b(?!\s+effects\b)/i,
    // Speech reports and meta-questions (keeps "What's App" intact).
    /\b(?:he|she|they|someone|somebody)\s+(?:said|says|told|asked|meant|means|thought|thinks)\b|\b(?:you|i)\s+(?:said|told|asked|meant|thought)\b|\b(?:meaning\s+of|stands\s+for|what\s+does|how\s+do\s+i|how\s+to)\b/i,
    // Interrogative words that never appear in polite requests (keeps "What's App" intact).
    /\b(?:why|how|where|whose|which)\b|\bwhat\b(?!'?s\s+app\b)/i,
    // Compound / second-order joiners and never-local sensitive verbs.
    /\b(?:and\s+then|then|afterwards|buy|pay|purchase|delete|remove|uninstall|submit|approve|grant|send)\b/i,
  ],
  scopeAffixes: [
    {
      pattern: /[,\s]+(?:in|on)\s+(?:the\s+)?browser$/i,
      kinds: ["scroll", "page"],
      browser: true,
    },
    {
      pattern: /^(?:in|on)\s+(?:the\s+)?browser[,\s]+/i,
      kinds: ["scroll", "page"],
      browser: true,
    },
    { pattern: /[,\s]+(?:on|in)\s+(?:this|the)\s+(?:current\s+)?page$/i, kinds: ["scroll"] },
  ],
  appSlotReject: [
    /\b(?:and|or|but|nor|so|yet|if|unless|when|whenever|while|until|till|before|after|because|since|although|though|whether|whereas|then|than|instead|otherwise|except|without|once|to|for|from|with|into|onto|about)\b/i,
    /\b(?:not|no|never|don't|dont|doesn't|doesnt|didn't|didnt|won't|wont|wouldn't|wouldnt|can't|cant|cannot|shouldn't|shouldnt|stop|cancel|wait|actually|nope|nah|wrong|forget|ignore)\b/i,
    /\b(?:i|i'm|im|i'll|ill|i've|ive|you|you're|we|they|he|she|it|that|this|these|those|who|what|which|where|why|how|said|says|say|told|tell|ask|asked|think|mean|meant|want|need|should|would|could|will|can|may|might|must|do|does|did|is|are|was|were|be|been|being|have|has|had|let|make|get|go|switch|close|quit|exit|delete|remove|send|buy|pay|submit|approve|grant|type|write|search|find|check|look|show|explain|help|please|thanks|thank|previous|last|other|same|current)\b/i,
  ],
  genericAppTargets: new Set([
    ...words(
      "it that this them one the my a an your first second third app application software program window browser active frontmost main open top bottom start work sleep tab page file folder document link url website site image photo video audio desktop downloads previous last other same current english chinese japanese korean french german spanish pinyin up down on off out in back front",
    ),
    "first one",
    "second one",
    "last one",
    "that window",
    "this window",
    "the window",
  ]),
  scrollPhrases: [
    {
      command: { kind: "scroll", direction: "down" },
      // Deliberately excludes "a bit"/"a little"/"slightly"/"a touch": small scrolls stay with the model.
      pattern:
        /^(?:scroll|page)\s+(?:(?:(?:the|this)\s+)?(?:current\s+)?(?:web\s*)?page\s+)?(?:back\s+)?down(?:wards?)?(?:\s+(?:(?:some\s+)?more|again))?$/,
    },
    {
      command: { kind: "scroll", direction: "up" },
      pattern:
        /^(?:scroll|page)\s+(?:(?:(?:the|this)\s+)?(?:current\s+)?(?:web\s*)?page\s+)?(?:back\s+)?up(?:wards?)?(?:\s+(?:(?:some\s+)?more|again))?$/,
    },
    {
      command: { kind: "scroll", direction: "top" },
      pattern: new RegExp(
        `^(?:(?:scroll|page|jump)\\s+(?:all\\s+the\\s+way\\s+(?:back\\s+)?up|(?:back\\s+)?up\\s+all\\s+the\\s+way)|(?:scroll|page|jump|go|back|(?:take|bring|get)\\s+me)(?:(?:\\s+${EN_TO_END})?(?:\\s+back)?(?:\\s+up)?|\\s+(?:back\\s+)?up\\s+${EN_TO_END})\\s+to\\s+(?:the\\s+)?(?:very\\s+)?top${EN_PAGE_OF}|${EN_TO_END}(?:\\s+back)?(?:\\s+up)?\\s+to\\s+(?:the\\s+)?(?:very\\s+)?top${EN_PAGE_OF})$`,
      ),
    },
    {
      command: { kind: "scroll", direction: "bottom" },
      pattern: new RegExp(
        `^(?:(?:scroll|page|jump)\\s+(?:all\\s+the\\s+way\\s+down|down\\s+all\\s+the\\s+way)|(?:scroll|page|jump|go|(?:take|bring|get)\\s+me)(?:(?:\\s+${EN_TO_END})?(?:\\s+down)?|\\s+down\\s+${EN_TO_END})\\s+to\\s+(?:the\\s+)?(?:very\\s+)?bottom${EN_PAGE_OF}|${EN_TO_END}(?:\\s+down)?\\s+to\\s+(?:the\\s+)?(?:very\\s+)?bottom${EN_PAGE_OF})$`,
      ),
    },
  ],
  pagePhrases: [
    {
      command: { kind: "page", action: "back" },
      pattern:
        /^(?:(?:go|navigate)\s+back(?:\s+(?:a|one)\s+page)?|(?:take|bring|get)\s+me\s+back\s+(?:a|one)\s+page|(?:(?:(?:go|navigate|(?:take|bring|get)\s+me)(?:\s+back)?|back)\s+to\s+)?(?:the\s+)?previous\s+page|(?:hit|press|click)\s+(?:the\s+)?back\s+button)$/,
    },
    {
      command: { kind: "page", action: "forward" },
      pattern:
        /^(?:(?:go|navigate)\s+forward(?:\s+(?:a|one)\s+page)?|(?:take|bring|get)\s+me\s+forward\s+(?:a|one)\s+page|(?:hit|press|click)\s+(?:the\s+)?forward\s+button)$/,
    },
    {
      command: { kind: "page", action: "reload" },
      pattern:
        /^(?:(?:reload|refresh)\s+(?:(?:the|this)\s+)?(?:current\s+)?(?:web\s*)?page|(?:hit|press|click)\s+(?:the\s+)?(?:reload|refresh)\s+button)$/,
    },
    {
      command: { kind: "page", action: "reload" },
      pattern: /^(?:reload|refresh)$/,
      requireBrowserScope: true,
    },
    {
      command: { kind: "page", action: "new_tab" },
      pattern:
        /^(?:(?:open(?:\s+up)?|create|start)\s+)?(?:(?:a\s+)?new|another(?:\s+new)?|one\s+more(?:\s+new)?)\s+tab$/,
    },
  ],
  volumePhrases: [
    {
      command: { kind: "volume", action: "up" },
      // Requires "volume", "sound", or explicit "computer"/"system"; bare "turn it up" stays with the model.
      pattern: new RegExp(
        `^(?:(?:(?:turn|bring|bump)\\s+(?:up\\s+${EN_VOL_OBJ}|${EN_VOL_OBJ}\\s+up)|(?:raise|increase)\\s+${EN_VOL_OBJ})(?:\\s+${EN_VOL_STEP})?|make\\s+(?:${EN_VOL_OBJ}|(?:the|my|this)\\s+(?:computer|system))\\s+(?:${EN_VOL_STEP}\\s+)?(?:louder|higher)|make\\s+it\\s+(?:${EN_VOL_STEP}\\s+)?(?:louder|higher)\\s+on\\s+(?:the|my|this)\\s+(?:computer|system)|(?:${EN_VOL_STEP}\\s+)?more\\s+(?:(?:system|computer)\\s+)?(?:volume|sound)|${EN_VOL_OBJ}\\s+up)$`,
      ),
    },
    {
      command: { kind: "volume", action: "down" },
      // Requires "volume", "sound", or explicit "computer"/"system"; bare "a little softer" stays with the model.
      pattern: new RegExp(
        `^(?:(?:(?:turn|bring|drop)\\s+(?:down\\s+${EN_VOL_OBJ}|${EN_VOL_OBJ}\\s+down)|(?:lower|decrease|reduce)\\s+${EN_VOL_OBJ})(?:\\s+${EN_VOL_STEP})?|make\\s+(?:${EN_VOL_OBJ}|(?:the|my|this)\\s+(?:computer|system))\\s+(?:${EN_VOL_STEP}\\s+)?(?:quieter|softer|lower)|make\\s+it\\s+(?:${EN_VOL_STEP}\\s+)?(?:quieter|softer|lower)\\s+on\\s+(?:the|my|this)\\s+(?:computer|system)|(?:${EN_VOL_STEP}\\s+)?less\\s+(?:(?:system|computer)\\s+)?(?:volume|sound)|${EN_VOL_OBJ}\\s+down)$`,
      ),
    },
    {
      command: { kind: "volume", action: "mute" },
      pattern: new RegExp(
        `^(?:mute(?:\\s+${EN_MUTE_OBJ})?|turn\\s+(?:off\\s+${EN_AUDIO_OBJ}|${EN_AUDIO_OBJ}\\s+off)|silence\\s+${EN_AUDIO_OBJ}|${EN_AUDIO_OBJ}\\s+off)$`,
      ),
    },
    {
      command: { kind: "volume", action: "unmute" },
      pattern: new RegExp(
        `^(?:unmute(?:\\s+${EN_MUTE_OBJ})?|turn\\s+(?:(?:back\\s+)?on\\s+${EN_AUDIO_OBJ}|${EN_AUDIO_OBJ}\\s+(?:back\\s+)?on)|(?:restore|bring\\s+back)\\s+${EN_AUDIO_OBJ}|bring\\s+${EN_AUDIO_OBJ}\\s+back(?:\\s+on)?|${EN_AUDIO_OBJ}\\s+(?:back\\s+)?on)$`,
      ),
    },
  ],
  volumeSetFrames: [
    {
      pattern: new RegExp(
        `^(?:(?:set|turn|change|adjust|put|bring|raise|lower|drop|bump)\\s+${EN_VOL_OBJ}(?:\\s+(?:up|down))?\\s+(?:to|at)|${EN_VOL_OBJ}\\s+(?:to|at))\\s+(?<level>.+)$`,
        "i",
      ),
    },
    // Bare "Volume two" without % can refer to a book volume and stays with the model.
    { pattern: /^(?:(?:system|computer)\s+)?volume\s+(?<level>.+)$/i, minBareLevel: 10 },
  ],
  openFrames: [
    { pattern: /^(?:switch|flip|jump)\s+(?:back\s+|over\s+)?to\s+(?<app>.+)$/i, front: true },
    { pattern: /^(?:(?:go|get\s+me|take\s+me|head)\s+)?back\s+to\s+(?<app>.+)$/i, front: true },
    { pattern: /^(?:bring|pull)\s+(?:back\s+)?up\s+(?<app>.+)$/i, front: true },
    {
      pattern: new RegExp(`^(?:bring|pull|put|move)\\s+(?<app>.+?)\\s+${EN_FRONT_DEST}$`, "i"),
      front: true,
    },
    { pattern: /^(?:focus|activate)\s+(?:on\s+)?(?<app>.+)$/i, front: true },
    { pattern: /^(?:open(?:\s+up)?|launch|start(?:\s+up)?|fire\s+up)\s+(?<app>.+?)(?:\s+up)?$/i },
    { pattern: /^fire\s+(?<app>.+?)\s+up$/i },
    {
      pattern:
        /^(?<app>.+?)[,\s]+(?:(?:open|launch|start)\s+(?:that|it)(?:\s+up)?|fire\s+(?:that|it)\s+up)$/i,
    },
    {
      pattern: new RegExp(
        `^(?<app>.+?)[,\\s]+(?:bring|pull)\\s+(?:that|it)\\s+${EN_FRONT_DEST}$`,
        "i",
      ),
      front: true,
    },
    {
      pattern: /^(?<app>.+?)[,\s]+(?:switch|go)\s+(?:back\s+)?to\s+(?:that|it)$/i,
      front: true,
    },
  ],
  numbers: { percentSuffix: ["percent"], exact: EN_EXACT, tens: EN_TENS, units: EN_UNITS },
  apps: [
    { canonical: "WeChat", names: ["WeChat", "微信"], aliases: ["we chat", "wee chat", "weechat"] },
    { canonical: "WeCom", names: ["WeCom", "企业微信"], aliases: ["we com", "wechat work"] },
    { canonical: "DingTalk", names: ["DingTalk", "钉钉"], aliases: ["ding talk"] },
    { canonical: "Feishu", names: ["Feishu", "Lark", "飞书"], aliases: ["fei shu"] },
    {
      canonical: "Google Chrome",
      names: ["Google Chrome", "Chrome"],
      aliases: ["google chrome browser", "chrome browser"],
    },
    { canonical: "Safari", names: ["Safari"], aliases: ["safari browser"] },
    {
      canonical: "Microsoft Edge",
      names: ["Microsoft Edge", "Edge"],
      aliases: ["ms edge", "edge browser"],
    },
    {
      canonical: "Firefox",
      names: ["Firefox"],
      aliases: ["fire fox", "mozilla firefox", "firefox browser"],
    },
    { canonical: "Brave", names: ["Brave", "Brave Browser"] },
    { canonical: "Arc", names: ["Arc"], aliases: ["arc browser"] },
    {
      canonical: "Visual Studio Code",
      names: ["Visual Studio Code", "VS Code"],
      aliases: ["vscode", "vsc", "v s code"],
    },
    { canonical: "Cursor", names: ["Cursor"] },
    { canonical: "Xcode", names: ["Xcode"], aliases: ["x code"] },
    { canonical: "IntelliJ IDEA", names: ["IntelliJ IDEA", "IntelliJ"] },
    { canonical: "PyCharm", names: ["PyCharm"], aliases: ["py charm"] },
    { canonical: "WebStorm", names: ["WebStorm"], aliases: ["web storm"] },
    { canonical: "Android Studio", names: ["Android Studio"] },
    { canonical: "Terminal", names: ["Terminal"], aliases: ["command prompt"] },
    { canonical: "iTerm", names: ["iTerm", "iTerm2"], aliases: ["i term", "i term 2"] },
    { canonical: "Finder", names: ["Finder", "访达"] },
    {
      canonical: "System Settings",
      names: ["System Settings", "系统设置"],
      aliases: ["system preferences"],
    },
    { canonical: "TextEdit", names: ["TextEdit", "文本编辑"], aliases: ["text edit"] },
    { canonical: "Notepad", names: ["Notepad", "记事本"], aliases: ["note pad"] },
    { canonical: "File Explorer", names: ["File Explorer", "文件资源管理器"] },
    { canonical: "Slack", names: ["Slack"] },
    { canonical: "Discord", names: ["Discord"] },
    { canonical: "Telegram", names: ["Telegram"] },
    { canonical: "WhatsApp", names: ["WhatsApp"], aliases: ["whats app", "what's app"] },
    { canonical: "Zoom", names: ["Zoom", "zoom.us"] },
    { canonical: "Microsoft Teams", names: ["Microsoft Teams", "Teams"] },
    { canonical: "Microsoft To Do", names: ["Microsoft To Do"] },
    { canonical: "Notion", names: ["Notion"] },
    { canonical: "Obsidian", names: ["Obsidian"] },
    { canonical: "Figma", names: ["Figma"] },
    { canonical: "Spotify", names: ["Spotify"] },
    { canonical: "Microsoft Word", names: ["Microsoft Word"] },
    { canonical: "Microsoft Excel", names: ["Microsoft Excel", "Excel"] },
    { canonical: "Microsoft PowerPoint", names: ["Microsoft PowerPoint", "PowerPoint"] },
    { canonical: "Outlook", names: ["Outlook", "Microsoft Outlook"] },
    { canonical: "Postman", names: ["Postman"] },
    { canonical: "Docker Desktop", names: ["Docker Desktop", "Docker"] },
    { canonical: "Linear", names: ["Linear"] },
    { canonical: "1Password", names: ["1Password"], aliases: ["one password"] },
    { canonical: "ChatGPT", names: ["ChatGPT"], aliases: ["chat gpt"] },
    { canonical: "Claude", names: ["Claude"] },
  ],
};

/** Default reviewed packs for 0.4.0. Other languages stay with the model until reviewed. */
export const INTENT_PACKS: readonly IntentPack[] = [ZH_INTENT_PACK, EN_INTENT_PACK];
