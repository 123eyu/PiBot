import type { DatabaseSync } from "node:sqlite";
import { laterWords, personWords, spokenTask } from "../../core/person-words.ts";

/**
 * A message somebody asked for by voice goes out through the computer steps, where a card shows
 * app, recipient and text. A command would send it with a card that shows only code, or with none
 * after an earlier "allow". This reads the words of the command, so it reduces that, no more.
 */
const APP =
  /wechat|weixin|微信|wxwork|wecom|企业微信|\bqq\b|dingtalk|钉钉|feishu|飞书|\blark\b|mobilesms|\bmessages\b|信息|telegram|whatsapp|slack|\b(?:ms-?)?teams\b|discord|\bmail\b|邮件|outlook|thunderbird/i;
const DRIVES =
  /osascript|\btell\s+app|\bApplication\s*\(|AppActivate|UIAutomation|\bopen\s+-\w*[ab]\b|\bshortcuts\s+run|Start-Process|\bstart\s|New-Object|GetActiveObject|CreateObject|win32com|dbus-send|\bgdbus\b|\bbusctl\b|xdg-open|gtk-launch/i;
/** Keys pressed by a command land in whatever is in front. */
const KEYS =
  /\bkeystroke\b|\bkey\s+code\b|SendKeys|SendInput|keybd_event|CGEventPost|\bx?dotool\b|\bydotool\b|\bwtype\b|\bxte\b|\bcliclick\b|pyautogui|pynput|\brobotjs\b/i;
const SENDS =
  /\b(?:mailto|sms|imessage|weixin|wechat|tg|whatsapp|slack|msteams|dingtalk|lark|feishu):|Send-MailMessage|\bsendmail\b|(?:^|[|;&(\s"'`])(?:mailx?|mutt|msmtp|swaks)\s|xdg-email|smtplib|SmtpClient|\bsmtps?:\/\/|nodemailer|api\.telegram\.org|hooks\.slack\.com|slack\.com\/api|qyapi\.weixin|oapi\.dingtalk|open\.feishu|open\.larksuite|discord(?:app)?\.com\/api|gmail\.googleapis\.com|graph\.microsoft\.com|api\.(?:resend|sendgrid|twilio|mailgun)\.com|api\.mailgun\.net/i;
/** What runs can't be read from the words: a script file, or code for an interpreter. */
const OPAQUE =
  /\b(?:osascript|cscript|wscript|mshta|powershell|pwsh|bash|zsh|sh|cmd|python[\d.]*|py|node|bun|deno|ruby|perl|php)(?:\.exe)?\b|\.(?:ps1|vbs|js|mjs|cjs|py|rb|pl|sh|bat|cmd|scpt|applescript)\b/i;
/** A program called by its path, and a web request that carries something out. */
const OWN_PROGRAM = /(?:^|[|;&(\n])\s*(?:\.{1,2}|~)?\/[^\s"']+/;
const UPLOADS =
  /\b(?:curl|wget|https?|xh)\b[^|;&\n]*\s(?:-d|-F|-T|--data[\w-]*|--form[\w-]*|--json|--upload-file|--post-(?:data|file)|(?:-X|--request|--method)[= ]?(?:POST|PUT|PATCH)|POST|PUT|PATCH)\b/i;

const REFUSED =
  "没有执行：语音任务里不能用命令操作或通过聊天、邮件应用发消息，也不能用命令模拟按键。要发消息，用操作电脑的步骤在应用里填好，发出前会请用户确认；没有这些工具就如实告诉用户，不要换别的命令 / Not run: in a task given by voice, a command can't drive a chat or mail app, send through one or press keys. To send a message, fill it in with the computer steps; the person is asked before it goes out. Without those tools, say so and don't try another command";

const COMMANDS = new Set(["run_command", "write_stdin"]);

export function isSpoken(db: DatabaseSync, runId: string) {
  try {
    return spokenTask(db, runId);
  } catch {
    // An unreadable history cannot rule out a spoken instruction.
    return true;
  }
}

function commandWords(input: unknown): string {
  const command = (input as { command?: unknown } | null)?.command;
  return typeof command === "string" ? command : (JSON.stringify(input) ?? "");
}

export function refusedInSpokenTask(
  db: DatabaseSync,
  runId: string,
  call: { tool: string; input: unknown },
): string | undefined {
  if (!COMMANDS.has(call.tool)) return undefined;
  const words = commandWords(call.input);
  // JXA and AppleScript files say nothing about what they drive.
  const unread = /\b(?:osascript|cscript|wscript)\b/i.test(words) && !/\s-\w*e\b/.test(words);
  const matches =
    KEYS.test(words) || SENDS.test(words) || unread || (DRIVES.test(words) && APP.test(words));
  return matches && isSpoken(db, runId) ? REFUSED : undefined;
}

/** An earlier "allow" for a program says nothing about what its next script sends. */
export function asksEachTime(
  db: DatabaseSync,
  runId: string,
  call: { tool: string; input: unknown },
): boolean {
  if (!COMMANDS.has(call.tool)) return false;
  const words = commandWords(call.input);
  // What is typed into a running program can be a program itself.
  const asks =
    call.tool === "write_stdin" ||
    OPAQUE.test(words) ||
    OWN_PROGRAM.test(words) ||
    UPLOADS.test(words);
  return asks && isSpoken(db, runId);
}

const TELLS =
  /发(?:送|给|条|个|封|一|微信|消息|信息|邮件|短信|私信)|给.{1,20}发|回复(?!我)|转发|群发|告诉(?!我)|通知(?!我)|联系|聯繫|(?:跟|和|对|對).{1,20}(?:说|說|讲|講)|私信|\bping\s+(?!me\b)|\bcontact\s|\bwrite\s+to\s|\blet\s+(?!me\b).{1,30}\bknow\b|\bsend\b|\bforward\b|\be-?mail\b|\breply\b|\bnotify\s+(?!me\b)|\btell\s+(?!me\b)|\b(?:message|text|dm)\s+(?!me\b|file\b|box\b|field\b)\p{L}/iu;

/**
 * An external agent without isolation runs commands by its own rules, and Pi Bot may only hear of
 * them afterwards: no card could come before a message goes out. So a message asked for by voice
 * is not handed to one. This too reads words.
 */
export function messageForAgentByVoice(db: DatabaseSync, runId: string, text: string): boolean {
  if (!isSpoken(db, runId)) return false;
  const words = [text, personWords(db, runId), ...laterWords(db, runId).map((said) => said.text)];
  return words.some((said) => APP.test(said) || TELLS.test(said));
}
