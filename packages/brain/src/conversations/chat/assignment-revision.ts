// A standalone total replaces a batch size. "Each", ranges, quoted material,
// or a new subject are not a total. Never edit the stored assignment or steer.
export function revisionScope(change: string) {
  const total =
    /^(?:总共|一共|全部)?(?:只(?:写|要|留|保留|用|需(?:写)?|做)|改(?:成|为)|缩短(?:到|至)|减少到)\s*([一二两三四五六七八九十百千万零〇\d]+\s*(?:句话?|行|段落?|个字|字|页|个词|秒钟?|分钟))[。！!\s]*$/u.exec(
      change.trim(),
    )?.[1];
  if (!total) return;
  const format = /句(?:话)?$/u.test(total)
    ? "先单独写一行【正文】，下一行直接开始成品。每句独占一行，每行只含一个句末标点，不要给句子编号。"
    : "";
  return `交付规则已更新：仅提交一个成品，整份回复合计${total}。取消此前的批量份数和分篇长度。不要列多个版本，不要按每份${total}展开。沿用原主题、禁止事项和权限。只输出这一个成品的正文，不加标题、说明或思考过程。${format}全文总量：${total}。`;
}

// A single text-only correction for an explicit short sentence count. Do not
// reinterpret ranges, per-item counts or mixed requests as a global limit.
export function sentenceCorrection(change: string, answer: string) {
  if (!revisionScope(change)) return;
  const raw =
    /(?<![一二两三四五六七八九十百千万零〇\d])([一二两三四五六七八九十]|[1-9]|10)\s*句话?[。！!\s]*$/u.exec(
      change.trim(),
    )?.[1];
  if (!raw) return;
  const count = Number(raw) || "零一二三四五六七八九十".indexOf(raw.replace("两", "二"));
  if (count < 1 || count > 10) return;
  const clean = answer.replace(/^[\s\S]*?<\/think>/iu, "").trim();
  const body =
    clean
      .split(/(?:^|\n)\s*【正文】\s*/u)
      .at(-1)
      ?.trim() ?? "";
  if (/(?:无法|不能|需要你|请确认|请提供|请问|没有权限|无法完成|无权|权限不足|做不到)/u.test(body))
    return;
  if (
    /(?:^|\n)\s*【正文】\s*\n/u.test(clean) &&
    body.split(/\r?\n/u).filter((line) => line.trim()).length === count &&
    (body.match(/[。！？!?]+/gu)?.length ?? 0) === count &&
    !/^(?:the user\b|we need to|我需要|用户(?:要求|希望))/iu.test(body)
  )
    return;
  return `请仅修订刚才的正文，保留原主题及所有限制，不调用工具、不执行操作、不展示分析。只给一个版本，共 ${count} 句，每行恰好一句，每句用一个句末标点结束。请以独立一行【正文】开始，接着输出 ${count} 行正文，写完就停。`;
}

// Apply only to the receiver of a dispatch, never to a general conversation.
// The user's explicit text-only constraint lasts through steers and continuations.
export function replyInChatOnly(text: string) {
  return /(?:^|[\s，,。；;！!])(?:全部|都|均)?(?:只|仅)(?:需要?|要)?(?:在|用)(?:当前|本次|这个)?(?:对话|聊天|消息)(?:框|窗口)?(?:中|里|内)?(?:直接)?(?:回答|作答|回复|给出|输出|展示|返回|交付|写出|发给我)(?=$|[\s，,。；;！!])/u.test(
    text,
  );
}
