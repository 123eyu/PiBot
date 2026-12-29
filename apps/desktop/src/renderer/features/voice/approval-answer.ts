/*
 * What an utterance means to an open approval card. Only a no answers one. A yes is a click: words
 * that sound like one are told so, instead of being sent to the Bot as if they were an order.
 */
import { bare, bareAnswer, calledWith } from "./conversation-text.ts";

const YES = "允许|同意|可以|确认|批准|yes|ok|okay|allow|approve|confirm|goahead";
const DEED =
  "操作|发送|发出去|发出|发|提交|付款|支付|付钱|购买|买|下单|删除|删掉|删|丢弃|运行|" +
  "sending|send|submit|payment|pay|buy|deletion|delete|discard|run|approval";
const REFUSES = "不要|不|别|先别|先不要|先不|我不|我不要|dont|donot|idont|idonot|no|nodont|nodonot";
const TAIL = "(?:吧|了|它|it|this|that)?";
const YES_ONLY = new RegExp(
  `^(?:我|好|好的|嗯|就|请)?(?:${YES}|yes(?:${YES})|同意继续)(?:${DEED})?${TAIL}$`,
);
const DEED_ONLY = new RegExp(`^(?:${DEED})${TAIL}$`);
const NO = new Set(
  "不 不行 不可以 不要 不同意 不允许 不确认 不批准 我不同意 我不允许 我拒绝 拒绝 别 no nope deny dont donot nothanks nothankyou".split(
    " ",
  ),
);
const NO_DEED = new RegExp(`^(?:${REFUSES})(?:(?:${YES})(?:${DEED})?|(?:${DEED}))${TAIL}$`);

/** "unclear": about the card, but no answer to it. Undefined: it is about something else. */
export type ApprovalReply = "no" | "unclear";

export function approvalReply(text: string, botName = ""): ApprovalReply | undefined {
  const all = bare(text);
  const said = calledWith(text, botName) ?? all;
  if ([said, all].some((words) => NO.has(words) || NO_DEED.test(words)))
    return /[?？"“”‘「」『』]|^\s*'|['’][\s。.!！]*$/.test(text) ? "unclear" : "no";
  return bareAnswer(said) || YES_ONLY.test(said) || DEED_ONLY.test(said) ? "unclear" : undefined;
}
