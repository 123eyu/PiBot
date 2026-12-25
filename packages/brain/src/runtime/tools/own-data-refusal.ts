import { realpath } from "node:fs/promises";
import { containsPath, type Platform } from "@pibot/policy";

/** One line for a refused path in Pi Bot's data folder: where the Bot's own files are instead. */
export async function ownDataRefusal(input: {
  dataDir: string;
  path: string;
  write: boolean;
  home: string;
  workFolder: string;
  platform: Platform;
}) {
  const real = (path: string) => realpath(path).catch(() => path);
  const [data, home, work] = await Promise.all([
    real(input.dataDir),
    real(input.home),
    real(input.workFolder),
  ]);
  const within = (root: string, path: string) => containsPath(root, path, input.platform);
  if (!within(data, input.path)) return undefined;
  // In a folder this run may use, something else was refused (.git, a credential name): calling
  // the whole folder closed would stop the Bot from working there.
  const open = [
    ...(within(data, work) ? [work] : []),
    // The own folder can always be read; it can be written when the work folder holds it as well.
    ...(!input.write || within(work, home) ? [home] : []),
  ];
  if (open.some((root) => within(root, input.path))) return undefined;
  // The person is not shut out, only the file tools are: Settings has a button for it.
  const [zhOpen, enOpen] =
    input.platform === "darwin"
      ? ["在访达中打开", "Open in Finder"]
      : input.platform === "win32"
        ? ["在资源管理器中打开", "Open in Explorer"]
        : ["打开数据文件夹", "Open data folder"];
  const zhWhy = "里面有所有对话、保存的密钥和其他 Bot 的文件，所以 Bot 的文件工具";
  const enWhy = "It holds every chat, saved keys and other Bots' files, so a Bot's file tools";
  const zhWay = `请告诉用户原因；用户想自己看，可以在这台电脑的 Pi Bot 里打开 设置 › 数据与网络，点「${zhOpen}」。`;
  const enWay = `Tell the user why; to look for themselves they can open Settings › Data & network in Pi Bot on this computer and click "${enOpen}".`;
  return input.write
    ? `这个位置在 Pi Bot 自己的数据文件夹里，不能写入、修改或删除：${zhWhy}不能改动它，换路径或审批也不行。请把文件存到工作文件夹：${input.workFolder} 。${zhWay} / This is inside Pi Bot's own data folder and cannot be written, changed or deleted. ${enWhy} cannot change it, by another path or with approval either. Save files in the work folder: ${input.workFolder} . ${enWay}`
    : `这个位置在 Pi Bot 自己的数据文件夹里，不能读取或列出：${zhWhy}不能打开它，换路径或审批也不行。你自己的文件在：${input.home} 。${zhWay} / This is inside Pi Bot's own data folder and cannot be read or listed. ${enWhy} cannot open it, by another path or with approval either. Your own files are in: ${input.home} . ${enWay}`;
}
