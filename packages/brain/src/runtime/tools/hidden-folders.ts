import type { Platform } from "@pibot/policy";

/**
 * On Linux and Windows a sandboxed command finds a personal folder missing, empty or refused, and
 * nothing reports that it was hidden, so the model told people that a file they keep is not there.
 * macOS reports the refused read itself (PERSONAL_READ_RULE).
 */
export function hiddenFolderRule(language: "zh" | "en", platform: Platform): string {
  if (platform === "darwin") return "";
  // Not on Windows until it is shown that the file tools can read there.
  const tools = platform === "linux";
  return language === "zh"
    ? `个人文件夹：沙箱里的命令看不到用户的个人文件夹（文稿、桌面、下载、图片、部分云盘等），除非那里已为这条命令打开。没有打开的地方，「没有这个文件」、False 或空结果可能只是因为看不到；不要据此告诉用户东西不在${tools ? "，先用可用的文件工具查看（read_file、find_files、search_text）" : ""}。`
    : `Personal folders: a command in the sandbox cannot see the user's personal folders (Documents, Desktop, Downloads, Pictures, some cloud drives) unless a place there was opened for it. For a place that was not, "no such file", False or an empty result may only mean that it is hidden; never tell the user on that ground that something is not there${tools ? ", look first with the file tools you have (read_file, find_files, search_text)" : ""}.`;
}

const NAMED =
  /~(?=[\\/\s"']|$)|\bHOME\b|USERPROFILE|Documents|Desktop|Downloads|Pictures|文档|桌面|下载|图片/im;

/**
 * Whether the rule goes with this result. It holds for every sandboxed command, so nothing here
 * finds out what was hidden or opened: one line too many does no harm.
 */
export function mayConcernHiddenFolder(input: {
  userHome: string;
  command: string;
  output: string;
  succeeded: boolean;
}): boolean {
  if (!input.succeeded || !input.output.trim()) return true;
  const plain = (text: string) => text.replace(/[\\/]+/g, "/").toLowerCase();
  const text = `${input.command}\n${input.output}`;
  return NAMED.test(text) || plain(text).includes(plain(input.userHome));
}
