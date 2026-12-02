/**
 * pibot-desktop: a pi extension that opens Pi Bot (https://pibot.space) from pi with `/pibot`.
 *
 * It only asks the operating system to open a `pibot://open` link, which brings Pi Bot's window to
 * the front. Pi Bot accepts no data through that link, so nothing about this pi session, its
 * folder or its files is passed on, and nothing is sent over the network.
 *
 * pi's own packages are deliberately not imported: the few members used are typed here, so the
 * package has no dependencies at all.
 */

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

interface CommandContext {
  hasUI: boolean;
  ui: { notify(message: string, type?: "info" | "warning" | "error"): void };
}

interface PiApi {
  registerCommand(
    name: string,
    command: { description: string; handler(args: string, ctx: CommandContext): Promise<void> },
  ): void;
  exec(
    command: string,
    args: string[],
    options?: { timeout?: number; signal?: AbortSignal },
  ): Promise<ExecResult>;
}

const LINK = "pibot://open";
const DOWNLOAD = "https://pibot.space";

/**
 * How to open Pi Bot on each system, or why it cannot be opened. Openers differ in how they fail
 * when nothing has registered `pibot://`: `open` and PowerShell (with -ErrorAction Stop) exit
 * non-zero, but some Linux desktops hand an unknown scheme to the browser and report success, so
 * Linux asks the MIME database for a handler first.
 */
async function openPiBot(pi: PiApi): Promise<"opened" | "missing" | "unsupported"> {
  const run = async (command: string, args: string[]) => {
    try {
      return await pi.exec(command, args, { timeout: 15_000 });
    } catch {
      // The opener itself is missing (e.g. no xdg-utils): treated like a missing Pi Bot.
      return undefined;
    }
  };
  if (process.platform === "darwin")
    return (await run("open", [LINK]))?.code === 0 ? "opened" : "missing";
  if (process.platform === "win32") {
    const result = await run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Start-Process '${LINK}' -ErrorAction Stop`,
    ]);
    return result?.code === 0 ? "opened" : "missing";
  }
  if (process.platform === "linux") {
    const handler = await run("xdg-mime", ["query", "default", "x-scheme-handler/pibot"]);
    if (handler?.code !== 0 || !handler.stdout.trim()) return "missing";
    return (await run("xdg-open", [LINK]))?.code === 0 ? "opened" : "missing";
  }
  return "unsupported";
}

function chinese(): boolean {
  const locale =
    process.env.LC_ALL ||
    process.env.LC_MESSAGES ||
    process.env.LANG ||
    Intl.DateTimeFormat().resolvedOptions().locale;
  return /^zh/i.test(locale ?? "");
}

const text = {
  opened: {
    en: "Opened Pi Bot. To bring your pi skills over, open Connections and choose Bring over from other AI tools.",
    zh: "已打开 Pi Bot。要把 pi 的技能带过去，在 Pi Bot 的「连接」里点「从其他 AI 工具带过来」。",
  },
  missing: {
    en: `Pi Bot is not installed (or has not been opened once yet). Download it for macOS, Windows or Linux from ${DOWNLOAD}, open it once, then run /pibot again.`,
    zh: `这台电脑上还没有 Pi Bot（或者装好后还没打开过）。从 ${DOWNLOAD} 下载 macOS、Windows 或 Linux 版，打开一次后再运行 /pibot。`,
  },
  unsupported: {
    en: `This system cannot open Pi Bot links. Pi Bot runs on macOS, Windows and Linux: ${DOWNLOAD}`,
    zh: `这个系统打不开 Pi Bot 的链接。Pi Bot 支持 macOS、Windows 和 Linux：${DOWNLOAD}`,
  },
} as const;

export default function pibot(pi: PiApi): void {
  pi.registerCommand("pibot", {
    description: "Open Pi Bot, the desktop app for teams of Bots built on pi",
    async handler(_args, ctx) {
      const say = (key: keyof typeof text, type: "info" | "warning") => {
        const message = text[key][chinese() ? "zh" : "en"];
        if (ctx.hasUI) ctx.ui.notify(message, type);
        else console.log(message);
      };
      const outcome = await openPiBot(pi);
      say(outcome, outcome === "opened" ? "info" : "warning");
    },
  });
}
