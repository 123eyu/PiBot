import type { DatabaseSync } from "node:sqlite";
import { MESSAGE_COMMAND_CONFIRM } from "@pibot/policy";
import { ownRequest } from "../../core/person-words.ts";

/**
 * A message the person asked for may go out through a command, but only after a card of its own.
 * This reads the words of the command, so a send hidden in a script is not seen.
 */
const APP =
  /wechat|weixin|微信|wxwork|wecom|企业微信|\bqq\b|dingtalk|钉钉|feishu|飞书|\blark\b|mobilesms|\bmessages\b|信息|telegram|whatsapp|slack|\b(?:ms-?)?teams\b|discord|\bmail\b|邮件|outlook|thunderbird/i;
const DRIVES =
  /osascript|\btell\s+app|\bApplication\s*\(|AppActivate|UIAutomation|\bopen\s+-\w*[ab]\b|\bshortcuts\s+run|Start-Process|\bstart\s|New-Object|GetActiveObject|CreateObject|win32com|dbus-send|\bgdbus\b|\bbusctl\b|xdg-open|gtk-launch/i;
/** Keys pressed by a command land in whatever is in front. */
const KEYS =
  /\bkeystroke\b|\bkey\s+code\b|SendKeys|SendInput|keybd_event|CGEventPost|\bx?dotool\b|\bydotool\b|\bwtype\b|\bxte\b|\bcliclick\b|pyautogui|pynput|\brobotjs\b/i;
const SENDS_ALONE = /Send-MailMessage/i;
/**
 * Only where a command can stand. The program may be written with its folder, in quotes and with
 * its ending, as on Windows. "mail" is also an ordinary word, so it needs an option or an address.
 */
const STARTS =
  /(?:^|[|;&(\n`{]|:"|\\n|\b(?:sudo|env|nohup|xargs|time|then|do|else)\s|\s-exec\s|\s-l?c\s+(?=["'])|\b(?:powershell|pwsh)\b[^|;&\n]{0,200}\s-c(?:ommand)?\s|\bcmd(?:\.exe)?["']?\s[^|;&\n]{0,200}\/[ck]\s|\bStart-Process\s+(?:-FilePath\s+)?)\s*(?:["']\s*)?(?:&\s*)?(?:(?:call|exec)\s+)?(?:start\s+(?:"[^"\n]*"\s+)?(?:\/\w+\s+)*)?(?:\w+=\S*\s+)*/;
const FOLDER = /(?:["'](?:(?:[a-z]:|[.~$%\\/])[^"'|;&\n]*[\\/])?|(?:[\w.~:$%{}()-]*[\\/])*)/;
const PROGRAM =
  /(?:(?:sendmail|mailx|mutt|msmtp|swaks|blat)(?:\.(?:exe|cmd|bat|ps1|com))?|git(?:\.(?:exe|cmd|bat|com))?["']?\s+(?:-[Cc]\s+(?:"[^"]*"|\S+)\s+|-\S+\s+)*send-email)(?=[\s"'<>|;&)`]|$)|mail(?:\.(?:exe|cmd|bat|ps1|com))?["']?(?=\s+(?:-[a-z]|["']?[$%]|[^\s;&|]*@|[\w.-]+\s*<))/;
const SENDS = new RegExp(`${STARTS.source}${FOLDER.source}(?:${PROGRAM.source})`, "i");
/** Mail libraries and message services; naming one is not sending yet. */
const SERVICE =
  /smtplib|SmtpClient|\bsmtps?:\/\/|nodemailer|api\.telegram\.org|hooks\.slack\.com|api\.(?:resend|sendgrid|twilio|mailgun)\.com|api\.mailgun\.net/i;
/** These hold files and calendars too: only their message calls count. */
const MIXED_SERVICE =
  /slack\.com\/api|qyapi\.weixin|oapi\.dingtalk|open\.feishu|open\.larksuite|discord(?:app)?\.com\/api|gmail\.googleapis\.com|graph\.microsoft\.com/i;
const MESSAGE_CALL = /send|messages?\b|webhook|\/hook\b|repl(?:y|ies)|forward/i;
const CARRIES =
  /send|post|webhook|\s(?:-d|-F|-T|--data[\w-]*|--form[\w-]*|--json|--upload-file|--mail-\w+)\b|hooks\./i;

const COMMANDS = new Set(["run_command", "write_stdin"]);

/** Looks something up or handles files; the words in it are only words. */
const ONLY_NAMES =
  /^\s*(?:grep|rg|ag|cat|bat|head|tail|less|ls|find|fd|sed|awk|wc|git|pip3?|npm|pnpm|yarn|brew|echo|printf|which|man)\b[^|;&\n]*$/i;
const ASKS_HELP =
  /^\s*(?:git\s+send-email|mailx?|mutt|sendmail|msmtp|swaks)\s+(?:--help|--version|-h|-H|-v)\s*$/i;
const DEED = /\bsend\w*\b|发送|發送|傳送/i;

/** A command that sends through a chat or mail app or service, as far as its words tell. */
function sendsMessage(command: string): boolean {
  // cmd drops a caret and PowerShell a backtick inside a word; a backtick can also open a command.
  const joined = command.replace(/[\^`](?=[\w.\\/-])/g, "");
  return saysSend(command) || (joined !== command && saysSend(joined));
}

function saysSend(words: string): boolean {
  if (ASKS_HELP.test(words)) return false;
  if (ONLY_NAMES.test(words) && !SENDS.test(words)) return false;
  const app = APP.test(words);
  return (
    SENDS_ALONE.test(words) ||
    SENDS.test(words) ||
    (SERVICE.test(words) && CARRIES.test(words)) ||
    (MIXED_SERVICE.test(words) && MESSAGE_CALL.test(words) && CARRIES.test(words)) ||
    (app && KEYS.test(words)) ||
    (app && DRIVES.test(words) && DEED.test(words))
  );
}

/** Whether the person asked for this themselves; with an unreadable history a message waits for them. */
export function asksOwnMessage(db: DatabaseSync, runId: string): boolean {
  try {
    return ownRequest(db, runId);
  } catch {
    return true;
  }
}

/** Why this command needs its own answer every time: what was allowed before says nothing about it. */
export function asksEachTime(
  db: DatabaseSync,
  runId: string,
  call: { tool: string; input: unknown },
): typeof MESSAGE_COMMAND_CONFIRM | undefined {
  if (!COMMANDS.has(call.tool)) return undefined;
  const command = (call.input as { command?: unknown } | null)?.command;
  const words = typeof command === "string" ? command : (JSON.stringify(call.input) ?? "");
  return sendsMessage(words) && asksOwnMessage(db, runId) ? MESSAGE_COMMAND_CONFIRM : undefined;
}

const MESSAGE = /\b(?:messages?|e?mails?|gmail|drafts?|dms?|sms)\b|消息|訊息|邮件|郵件|草稿/i;
/** What else is sent or answered and reaches nobody as a message. */
const NO_MESSAGE =
  /\b(?:events?|calendars?|invites?|invitations?|files?|print|jobs?|requests?|commands?|signals?|keys?|codes?|feedback|metrics?|logs?|ports?)\b|日程/i;
/** A connector tool that sends a message or a mail to somebody. */
export function sendsMessageTool(tool: string): boolean {
  const name = tool.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_.\-/]+/g, " ");
  const message = MESSAGE.test(name);
  if (/\b(?:send|reply|forward|dm)\b|发送|發送|傳送|回复|回覆|转发|轉發/i.test(name))
    return message
      ? !/\b(?:events?|calendars?|invites?|invitations?)\b/i.test(name)
      : !NO_MESSAGE.test(name);
  // A label, a filter or a template for mail is no mail.
  return (
    message &&
    !/\bdrafts?\b/i.test(name) &&
    (/\b(?:post|publish)\b/i.test(name) || /\bcreate\b.*\b(?:message|e?mail|sms)$/i.test(name))
  );
}
