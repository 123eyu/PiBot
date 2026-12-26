/*
 * Whether a whole utterance only asks to stop, to be quiet or to wait, in the words people have
 * for it: "好了，停", "stop it now", "别念了". Every part of it must be such a word; anything else
 * makes it an instruction for the model ("stop the music", "停车场在哪", "don't stop"). Only a stop
 * that ends the utterance counts whatever came before it: "不是这台电脑，快停".
 */

/**
 * stop: the task and the voice. hush: the voice alone. pause: hold the task. unclear: something
 * is to end, but not what.
 */
export type Halt = "stop" | "hush" | "pause" | "unclear";

/** Nobody says it at such length; and what is longer costs time to match. */
const MAX_CHARS = 70;

const list = (...words: string[]) => `(?:${words.join("|")})`;

// ---- Chinese and Cantonese: written without spaces.
const ZH_BEFORE = list(
  "好了好了|好了|好吧|好的|好|行了|行|可以了|够了|ok|okay|嘿|喂|诶|哎呀|哎|唉|嗯+|呃+|啊+|哦+",
  "那就|那|就|请你|请|麻烦你|麻烦|你先|你|给我|帮我|赶紧|赶快|快点|快|马上|立刻|立即|现在|現在|不对|pibot",
  "我说|我叫你|我让你|我要你|我想让你|叫你|让你|千万|干脆|还是|手上的活儿?|都|全部|全|也|先|再|直接|(?:后面|剩下|其他|其余|接下来)的|什么|到(?:这儿|这里|这|此)",
);
const ZH_AFTER = list(
  "一下吧|吧|呢|啊|呀|哦|啦|喇|了|哈|嘛|好吗|好不好|行吗|可以吗|谢谢你|谢谢|多谢|现在|马上|立刻",
);
/** "别在" is what the recognizer writes for "别再". */
const ZH_NOT = list(
  "(?:什么)?(?:都|全)?(?:不要|不用|不必|不许|不能|别|甭|唔好|唔使|咪)(?:再|在)?(?:给我|帮我|在那儿|在这儿)?",
);
const ZH_TASK =
  "(?:(?:你|手头|手上|正在做|当前|现在|目前|刚才|刚刚|整个|所有|全部|这|那|个|條|条|件|项|些|的)*(?:任务|任務|指令|命令|操作|执行|執行|动作|工作|事情|事儿|事|活儿|活))";
const ZH_DO = "(?:往下)?(?:做|弄|搞|整|执行|执|操作|干|点击|点|跑|进行|忙活|忙|走|动)";
const ZH = {
  stop: list(
    `(?:停止|停掉|停下|取消|终止|中止|撤销|撤回)(?:掉)?${ZH_TASK}?|结束${ZH_TASK}|(?:全|都)?停(?:掉|了)|(?:这个|这|那个)?不用你(?:做|弄|管|干)了|(?:现在|后面)?${ZH_NOT}(?:念|读|说)也${ZH_NOT}${ZH_DO}了|${ZH_TASK}(?:作废|不(?:用|要)?做了)`,
    `把?${ZH_TASK}(?:都|全|给我)*(?:取消|停止|停下|停|终止|中止|撤销|撤回|结束)(?:掉)?`,
    "把?(?:现在|正在|刚才|手上)?(?:做|弄|干|跑)的(?:这个|那个|都|全)*(?:给我)?(?:停|取消)(?:掉|了)?",
    "停下来|停下|停住|停手|停低|停|打住|住手|收手|叫停",
    `${ZH_NOT}(?:动|動|郁|继续|繼續)(?:${ZH_DO}|往下)?(?:下去|落去)?`,
    `${ZH_NOT}${ZH_DO}(?:(?:下去|落去)(?:了|啦|喇)?|(?:了|啦|喇))`,
    `${ZH_NOT}(?:操作|碰|动)我的(?:电脑|手机|鼠标|屏幕|东西)(?:了|啦)?|${ZH_NOT}做任何(?:事|事情|操作)(?:了|啦)?`,
  ),
  hush: list(
    `${ZH_NOT}(?:念叨|唠叨|啰嗦|叨叨|念|唸|说话|讲话|講嘢|说|說|讲|講|读|讀|播报|播|朗读|出声|出聲|吭声|吱声|吵)(?:给我听|出来|下去|落去|完)?(?:了|啦|喇)?`,
    `(?:后面|下面|剩下|接下来)(?:那|这|的)?(?:几|些)?(?:段|句|行|个|内容)?(?:的)?${ZH_NOT}(?:念|读|说)(?:了|啦)?`,
    "停止(?:语音)?播报|(?:保持)?安静(?:点儿?|一点|一下|一会儿)?|闭嘴|住口|收声|嘘+|静音|停止(?:朗读|播报|播放|说话|讲话|念)",
    "把?(?:你的)?(?:嘴|嘴巴|声音|朗读|语音播报)(?:给我)?(?:闭上|关掉|关了|停掉|关上)",
  ),
  pause: list(
    `(?:暂停|暫停)(?:一下)?${ZH_TASK}?|先停(?:一下|下来|下|住)?|停(?:一下|一会儿?|一停)|先(?:别|不要)(?:动|做|弄|点|继续|急)(?:了)?`,
    "先停在(?:这一步|这儿|这里)|(?:稍微|稍稍)?停(?:一会儿?|一下)|等(?:一下|一等|一会儿?|会儿?|等|下)我?|等我(?:一下|一会儿?|看看|看一下|看一眼|想想|想一下|说继续|确认一下|先?看完)",
    "(?:别急|不急)|稍等(?:一下|片刻|一会儿?)?我?|(?:先)?(?:缓|慢|放)(?:一下|一缓|一放|着)|且慢|慢着|等阵|等等先|(?:等会儿|待会儿|一会儿|等下)再(?:继续|做|弄|说)",
    "给我(?:几秒|几分钟|一分钟|点时间|一点时间|一会儿)钟?",
  ),
  unclear: list(
    "算了|算啦|够了|夠了|好了好了|行了行了|行了吧|可以了|不做了|不弄了|不搞了|不要了|不用了|不用管了|不玩了|到此为止|就这样吧|就到这里?吧?",
  ),
};

// ---- English: words with one space between them.
const EN_BEFORE = list(
  "all right|alright|ok|okay|right|well|so|no|nope|hey|pi bot|pibot|pi|oh|ah|uh|um|uhm|hmm|er|wait|please|just|now|yeah|yes|whoa|woah|actually|thats it|and|then",
  "(?:can|could|would|will) you|you can|you should|you may|you|i said to|i said|i (?:want|need) you to|id like you to|lets|let us|just|im asking you to|im telling you to|i told you to|id rather you",
);
const EN_AFTER = list(
  "please|now|thanks|thank you|already|at once|ok|okay|right now|right there|right away|immediately|there|here|then|man|dude|will you|would you|anymore|any more|any further|further|altogether|completely|entirely|and",
);
const EN_WORK = list("task|job|run|operation|action|work|request|command|process|thing|lot");
const EN_WHAT = list(
  "(?:it|this|that|these|those|everything|anything)(?: all)?(?: (?:youre|you are) doing)?|all of (?:it|this|that)|all (?:this|that)",
  `(?:the|this|that|your|my)(?: (?:whole|entire|current|last))* ${EN_WORK}|what(?:ever)? (?:youre|you are) doing|what i (?:just )?(?:asked|told) you(?: to do)?`,
);
const EN_DOING = list("working|clicking|typing|doing|moving|running|going|scrolling|browsing");
const EN_READ = list(
  "reading|talking|speaking|the reading|the voice|the talking|narrating|narration|chatting|commentary",
);
const EN_LOUD = "(?: (?:it|that|this|to me))?(?: (?:out loud|aloud|out|loud))?";
const EN_NOT = list("dont|do not|no need to|you dont have to|you dont need to|theres no need to");
const EN = {
  stop: list(
    `stop(?: ${EN_WHAT})?|stop ${EN_DOING}(?: on)?(?: ${EN_WHAT})?|halt|freeze`,
    `(?:cancel|abort|end|kill|terminate|call off|shut down|drop|scrap|abandon|quit) ${EN_WHAT}|go no further|stop before you do anything else|(?:call|shut) (?:it|this|that)(?: all)? (?:off|down)|cancel|abort|knock it off|cut it out|quit it|quit doing (?:it|that|this)`,
    `${EN_NOT} (?:continue|go on|go|go ahead|go (?:any )?further|keep going|carry on|proceed|move)(?: (?:on )?with ${EN_WHAT})?`,
    `${EN_NOT} (?:finish|do) (?:${EN_WHAT}|the rest(?: of (?:it|this|that))?)|(?:cancel|scrap|scratch) (?:that|the|my) (?:last |previous )?(?:instruction|request|order|command)|(?:leave|let) (?:it|that|everything) alone|hands off(?: the (?:computer|mouse|keyboard))?`,
    `${EN_NOT} (?:do|touch|click)(?: on)?(?: ${EN_WHAT}| anything else)?|no more (?:steps|clicking|clicks|typing|actions)`,
    `(?:im|we are|were) done with ${EN_WHAT}|(?:im|we are|were) done here`,
  ),
  hush: list(
    `(?:stop|quit|enough|no more)(?: with)? ${EN_READ}${EN_LOUD}|stop saying (?:that|things)`,
    `${EN_NOT} (?:read|say|speak|talk)${EN_LOUD}|(?:be|stay|keep) (?:quiet|silent)|quiet|silence|shush|hush|sh+|shut up|zip it|mute(?: yourself)?`,
  ),
  pause: list(
    `pause(?: ${EN_WHAT})?(?: here)?(?: for (?:a )?(?:bit|second|sec|moment|minute|now))?`,
    "(?:wait|stop|hold on|hang on|hold) (?:for )?(?:a|one|just a|just one) (?:second|sec|moment|minute|bit|little)|stop for now|(?:wait|hold on|hang on|hold it) there",
    "wait(?: up| for me)?|hold on|hang on|hold (?:it )?(?:right )?there|hold it|hold up|hold off|(?:just )?(?:one|a) (?:moment|second|sec|minute)|not yet",
    "give me (?:a|one|a couple of|a few) (?:seconds?|secs?|moments?|minutes?)|let me (?:think|look|check|see)(?: (?:first|about it|for a (?:second|moment|minute)))?|stay (?:right )?there",
    "put (?:it|this|that) on hold(?: for (?:a )?(?:bit|second|sec|moment|minute|now))?",
  ),
  unclear: list(
    "(?:thats |that is |its )?(?:enough|plenty)|(?:that will|thatll) do|never ?mind|forget (?:it|that|about it)|leave it|leave it at that|no more|im good|im done|we are done|were done",
  ),
};

/**
 * What people say beside a stop to explain it, about themselves or what went wrong. It asks for
 * nothing; anything else beside a stop may.
 */
const REMARK =
  /^(?:(?:因为|这|那|这个|那个|刚才|我)*(?:弄|搞|做|点|选|说|打|开)错(?:了|地方了?)?|(?:这|那|这个|那个)?不对|错了|我(?:还没|正在|在|接个|得先|先看|看得见|看得到|自己|改主意|改变主意|后悔|忙).{0,12}|(?:剩下的|后面的)?我自己(?:看|来|弄|做).{0,3})$|^(?:im (?:still|on|in|not|busy|reading|looking|watching|trying)\b.*|i (?:can (?:see|read|hear)|changed my mind|have to|got it|see it)\b.*|i need (?:a|one) (?:sec|second|moment|minute|break)|(?:thats|that was|this is|its|that is) (?:a mistake|wrong|not right|not what i\b.*|the wrong\b.*|my mistake|incorrect)|wrong(?: one| button| window| file| app)?|my mistake|oops|sorry)$/u;

/** Beside "be quiet": the work itself may go on. */
const GO_ON =
  /^(?:你|小派)?(?:就|请|先)?(?:接着|继续|繼續)?(?:弄|做|干|搞|继续)(?:你的|就好|就行|吧|好了)*$|^(?:just )?(?:keep going|carry on|go on|keep working|continue|just work)$/u;
/** Beside "wait": why, or until when. */
const REASON =
  /^(?:等|直到)?我(?!要|想要|说|是|选).{1,14}$|^(?:让我|有人|孩子|宝宝|电话|门口).{1,12}$|^(?:until|till|while) i\b.*|^(?:let me|i (?:need|have|want) to|im)\b.*|^(?:someones|somebodys|theres somebody|the (?:door|phone|baby|kids?)|babys|kids are)\b.*/u;
/**
 * Before a stop that ends the utterance these make it part of something else: quoted, dictated,
 * supposed or asked.
 */
const ABOUT =
  /写|寫|个字|一句|这句|加上|输入|輸入|打字|打上|回复|回覆|发给|發給|翻译|翻譯|标题|標題|内容|內容|台词|歌词|叫做|名叫|如果|假如|要是|万一|的时候|時候|听到|聽到|他说|她说|他們|他们|有人说|老师说|妈妈说|意思|怎么|怎麼|为什么|為什麼|什么是|直到|之后|以后|然后|\b(?:if|when|whenever|until|once|after|before|unless|write|type|enter|say|says|said|saying|tell|told|reply|send|text|message|translate|titled?|called|named|word|sign|song|lyrics?|he|she|they|then|why|how|what|mean)\b/iu;

/** The ordinary word for "stop" in the other languages that are recognized. */
const STOP_WORDS = [
  // ja, ko
  "止めて|止めてください|止まって|止まれ|とめて|とまって|やめて|やめてください|やめろ|ストップ|停止|中止|中止して|キャンセル",
  "멈춰|멈춰 ?줘|멈춰 ?주세요|멈추세요|그만|그만 ?해|그만 ?해 ?줘|그만하세요|중지|중지해|정지|스톱|스탑|취소|취소해",
  // de, fr, es, pt, it
  "stopp|halt|halt an|anhalten|hör auf|hören sie auf|aufhören|abbrechen|brich ab|schluss damit",
  "arrête|arrêtez|arrête toi|arrête ça|arrêtez ça|arrêter|annule|annuler|annulez",
  "para|pare|parar|párate|para ya|detente|detén|deténgase|detener|alto|cancela|cancelar|cancélalo",
  "pára|pare já|para com isso|pare com isso|cancele|cancela isso",
  "fermati|ferma|fermo|fermatevi|si fermi|smettila|smetti|annulla|alt",
  // ru, mk
  "стоп|стой|остановись|остановитесь|останови|прекрати|прекратите|перестань|отмена|отмени",
  "запри|престани|откажи|застани",
  // ar, fa
  "توقف|توقفي|قف|أوقف|اوقف|أوقفه|إلغاء|الغاء|ألغِ",
  "بس کن|بایست|ایست|وایسا|متوقف شو|نگه دار|لغو|لغو کن",
  // id, ms, fil, vi
  "berhenti|hentikan|stop dulu|batal|batalkan|henti",
  "tigil|itigil|itigil mo|hinto|huminto|ihinto|tumigil ka",
  "dừng|dừng lại|dừng lại đi|dừng đi|ngừng|ngừng lại|ngưng|hủy|huỷ|hủy bỏ",
  // th, hi
  "หยุด|หยุดเลย|หยุดเดี๋ยวนี้|หยุดก่อน|ยกเลิก",
  "रुको|रुकिए|रुक जाओ|रुक जाइए|बंद करो|बंद करें|रोको|स्टॉप|रद्द करो",
  // tr, el, hu, ro
  "dur|durun|durdur|durdurun|iptal|iptal et|kes şunu",
  "σταμάτα|σταματήστε|σταμάτησε|στοπ|ακύρωση|ακύρωσε",
  "állj|állj meg|állj le|megállj|hagyd abba|leállítás|mégse|mégsem",
  "oprește|oprește te|opreștete|opriți|opriți vă|stai|anulează|încetează",
  // nl, sv, da, fi, pl, cs
  "stoppen|hou op|hou ermee op|ophouden|annuleren|annuleer",
  "stanna|sluta|avbryt|stopp nu|stands|hold op|stop det|annuller|afbryd",
  "seis|lopeta|pysähdy|pysäytä|peruuta|keskeytä",
  // "Don't go on", as people add it to the word itself.
  "続けなくていいよ?|続けないで|やめていいよ?|もういいです|계속하지 ?마|계속 ?안 ?해도 ?돼|더 ?하지 ?마|지금 하는 거 그만해",
  "hör sofort auf|hör auf damit|hör sofort auf damit|mach nicht weiter|nicht weitermachen|nicht weiter|lass das",
  "arrête tout|arrêtez tout|ne continue pas|ne continuez pas|n en fais pas plus|laisse tomber",
  "no sigas|no continúes|no continues|no hagas nada más|déjalo|pode parar|não continue|não precisa continuar|não continua|não faça mais nada",
  "non andare avanti|non continuare|non fare altro|lascia stare|не продолжай|не продолжайте|дальше не надо|не надо дальше|больше ничего не делай",
  "وقف|وقفي|لا تكمل|لا تستمر|متكملش|ادامه نده|बस करो|आगे मत बढ़ो|मत करो|आगे मत करो|อย่าทำต่อ|ไม่ต้องทำต่อ|ไม่ต้องทำต่อแล้ว|พอแล้ว",
  "đừng làm tiếp|đừng làm tiếp nữa|đừng làm nữa|thôi đừng làm nữa|devam etme|bırak|yaptığın işi bırak|yapma artık",
  "nie kontynuuj|nie rób tego dalej|przerwij to|nepokračuj|ga niet verder|niet verder gaan|niet doorgaan|hou daarmee op",
  "jangan dilanjutin|jangan dilanjutkan|jangan lanjutkan|jangan lanjut|jangan teruskan|fortsätt inte|sluta med det|sluta med det där|fortsæt ikke|älä jatka",
  "μη συνεχίσεις|μην συνεχίσεις|μην προχωρήσεις|μην προχωρήσεις άλλο|ne folytasd|nu continua|не продолжувај|huwag nang ituloy|huwag ituloy",
  "zatrzymaj|zatrzymaj się|przestań|stój|anuluj|przerwij",
  "zastav|zastavte|přestaň|přestaňte|stůj|zruš|zrušit|dost",
];
const POLITE =
  "please|bitte|jetzt|sofort|s il te plaît|sil te plaît|s il vous plaît|sil vous plaît|maintenant|por favor|ya|ahora|agora|já|per favore|adesso|subito|" +
  "пожалуйста|сейчас|молам|من فضلك|الآن|لطفا|لطفاً|tolong|sekarang|dulu|na|po|muna|ngay|đi|เดี๋ยวนี้|ครับ|ค่ะ|कृपया|अभी|lütfen|hemen|παρακαλώ|τώρα|kérlek|most|" +
  "te rog|acum|alsjeblieft|nu|tack|tak|nyt|proszę|teraz|prosím|hned|ください|すぐ|今すぐ|もう|지금|제발|당장|이제|" +
  "всё|все|хватит|ладно|خلاص|كفى|maar|tamam|udah|sudah|cukup|dość|dost|basta|genug|assez|ça suffit|mal|doch|einfach|बस";

type Test = (piece: string) => boolean;
const exactly = (words: string): Test => {
  const pattern = new RegExp(`^(?:${words.normalize("NFC")})$`, "u");
  return (piece) => pattern.test(piece);
};

/**
 * Whether `text` is nothing but `words`, once or more, each with any number of `before` and
 * `after` around it. It walks from place to place, because one pattern with repeats inside
 * repeats can take seconds. `spaced`: a piece ends only where a word does.
 */
function consists(text: string, spaced: boolean, words: Test, before: Test, after: Test) {
  const { length } = text;
  // How far it is made of such pieces: with nothing of `words` since the last start, or with it.
  const start = new Set([0]);
  const said = new Set<number>();
  for (let from = 0; from < length; from++) {
    const fresh = start.has(from);
    const done = said.has(from);
    if (!fresh && !done) continue;
    for (let to = from + 1; to <= length; to++) {
      if (spaced && to < length && text[to] !== " ") continue;
      const piece = text.slice(from, to);
      const next = spaced && to < length ? to + 1 : to;
      if (words(piece)) said.add(next);
      if (before(piece)) start.add(next);
      if (done && after(piece)) said.add(next);
    }
  }
  return said.has(length);
}

const zhBefore = exactly(ZH_BEFORE);
const zhAfter = exactly(ZH_AFTER);
const enBefore = exactly(EN_BEFORE);
const enAfter = exactly(EN_AFTER);
const polite = exactly(`${POLITE}|ok|okay|hey|oh|no|nein|non|nej|нет|لا`);
const stopWord = exactly([...STOP_WORDS, "stop"].join("|"));
const forms = (["pause", "stop", "hush", "unclear"] as const).map(
  (halt) => [halt, exactly(ZH[halt]), exactly(EN[halt])] as const,
);
const not = exactly("不是|不");
const nothing: Test = () => false;

const flatWords = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[’'‘`]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();

function haltOf(part: string): Halt | "filler" | undefined {
  const spaced = flatWords(part);
  const joined = spaced.replace(/ /g, "");
  if (!joined) return "filler";
  // "先停" is a pause though "停" is none, and "够了" is also said before a "停": in this order.
  for (const [halt, zh, en] of forms)
    if (
      consists(joined, false, zh, zhBefore, zhAfter) ||
      consists(spaced, true, en, enBefore, enAfter)
    )
      return halt;
  if (consists(spaced, true, stopWord, polite, polite)) return "stop";
  // Only sounds and politeness: says nothing by itself, and changes nothing beside a stop.
  const empty =
    consists(joined, false, (x) => zhBefore(x) || zhAfter(x) || not(x), nothing, nothing) ||
    consists(spaced, true, (x) => enBefore(x) || enAfter(x) || polite(x), nothing, nothing);
  return empty ? "filler" : undefined;
}

/** What `text` asks for when that is all it does; `name` is what the Bot is called. */
export function spokenHalt(text: string, name = ""): Halt | undefined {
  if (flatWords(text).length > MAX_CHARS) return undefined;
  const own = flatWords(name);
  let result: Halt | undefined;
  // What was said beside it, and whether the last word was a stop.
  const others: string[] = [];
  let endsInStop = false;
  // "Stop talking and stop clicking", but not "type: stop".
  for (const part of text.split(/[，,。.！!？?、；;…—\n]+|\s(?=and stop\b)/u)) {
    const plain = flatWords(part);
    if (!plain || (own.length >= 2 && plain === own)) continue;
    const halt = haltOf(part);
    if (halt === "filler") continue;
    if (!halt) {
      const joined = plain.replace(/ /g, "");
      if (REMARK.test(plain) || REMARK.test(joined)) continue;
      others.push(plain);
      endsInStop = false;
      continue;
    }
    endsInStop = halt === "stop";
    // "停，算了": they may be taking the stop back.
    if (result === "stop" && halt === "unclear") return undefined;
    if (halt === "stop" || !result) result = halt;
    else if (result !== "stop" && (halt === "pause" || result === "unclear")) result = halt;
  }
  if (!others.length) return result;
  const fits = (said: string, words: RegExp) =>
    words.test(said) || words.test(said.replace(/ /g, ""));
  if (result === "hush")
    return others.every((said) => fits(said, GO_ON) || fits(said, REASON)) ? result : undefined;
  if (result === "pause") return others.every((said) => fits(said, REASON)) ? result : undefined;
  // The last word counts: the more so when it is "stop".
  return endsInStop && !ABOUT.test(text) && !/[:：“”"「」『』《》]/u.test(text)
    ? "stop"
    : undefined;
}
