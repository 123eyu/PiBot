import { posix, win32 } from "node:path";
import type { LocalToolCall } from "@pibot/agent";
import {
  ACCOUNT_CLI_READ_REASON,
  ACCOUNT_CLI_WRITE_REASON,
  DOCKER_PROJECT_SAFE_REASON,
  describeProgram,
  describeWebsite,
  type PolicyResult,
  PUBLISH_COMMAND_REASON,
  USER_GLOBAL_REGISTRY_REASON,
  WINDOWS_ORDINARY_COMMAND,
  WINDOWS_REQUIRES_APPROVAL,
  windowsLiteralAnalysis,
} from "@pibot/policy";
import {
  type Approval,
  type ApprovalFact,
  type ApprovalPlainSummary,
  browserPrivateNetworkHost,
  ImageUnitPriceSchema,
} from "@pibot/protocol-base";
import { z } from "zod";
import { describeFileSummary, describePublishTarget } from "./approval-summary-target.ts";
import { auditLeaf } from "./audit-fields.ts";

const imageEstimate = ImageUnitPriceSchema.extend({ references: z.number().int().nonnegative() });

const warnings: Record<string, [string, string]> = {
  memory_scope_user: [
    "这条记忆由所有 Bot 和群聊共用",
    "This memory is shared with all Bots and group conversations",
  ],
  background_stdin: [
    "输入可能执行新的代码；只批准本次写入，不保存为以后允许",
    "Input may execute new code; approval covers this write only and cannot be remembered",
  ],
  docker_access: [
    "Docker 可挂载宿主目录、访问工作文件夹之外的文件和网络；撤销不停止已有容器或删除数据卷",
    "Docker can mount host folders and access files and networks outside the workspace; revocation does not stop containers or remove volumes",
  ],
  docker_project_confirmation: [
    "只在当前项目文件夹内运行容器，不挂载宿主系统目录，可按此项目记住",
    "Runs containers scoped to this project folder without host mounts or privileged mode; rememberable per project",
  ],
  publish_command_confirmation: [
    "这是一条对外发布、推送或上传命令，无法撤回，每次都需要你确认",
    "This command publishes, pushes, or uploads outward and cannot be undone; it asks every time",
  ],
  account_cli_read_confirmation: [
    "用你本机登录的命令行账号只读查看信息，可按此文件夹记住",
    "Uses your signed-in CLI account for read-only inspection; rememberable for this folder",
  ],
  account_cli_write_confirmation: [
    "用你本机登录的命令行账号执行修改或对外操作，每次都需要你确认",
    "Uses your signed-in CLI account to make changes or act outward; it asks every time",
  ],
  user_global_registry_confirmation: [
    "检测到你的全局配置使用了私有软件源，首次使用需要你确认",
    "Detected a private registry from your global package config; asks once before first use",
  ],
  after_untrusted_content: [
    "本次运行刚读取了外部网页或邮件内容，已暂停批量自动放行",
    "External web or email content was just read in this run; batch auto-allow is paused",
  ],
  docker_unisolated: [
    "本次 Docker 客户端未隔离（仅直接执行 Docker，不执行宿主 Shell）",
    "This Docker client is not isolated (direct Docker execution only, not a host shell)",
  ],
  // Same wording as facts.value.unknown_command_directory(_sandboxed) in @pibot/i18n: the cards
  // here render `localized` facts, so a code missing from this table showed up as raw text.
  unknown_command_directory: [
    "写入位置无法确定，且本次命令不在已确认的隔离沙箱内，需要逐次确认",
    "The write location is unknown and this command has no confirmed sandbox; approve this call individually",
  ],
  unknown_command_directory_sandboxed: [
    "写入位置无法确定，由安全隔离限制在工作文件夹内；本次确认不能记住或用于例行预授权",
    "The write location is unknown; safety isolation restricts writes to the working folders. This approval cannot be remembered or used for routine preauthorization",
  ],
  knowledge_move_to_trash: ["移到废纸篓，可恢复", "Moves to Trash and can be restored"],
  move_to_trash: ["移到回收站，可恢复", "Moves to Trash and can be restored"],
  readonly: ["只读操作", "Read-only operation"],
  incomplete_analysis: [
    "无法完全确定会做什么，不能记住授权",
    "The operation cannot be fully determined; permission cannot be remembered",
  ],
  windows_opaque_variables: [
    "命令用了变量，Pi Bot 无法确定它会操作哪里或做什么，需要本次确认",
    "The command uses variables, so Pi Bot cannot determine its target or effects; approve this call individually",
  ],
  windows_delete_variable: [
    "删除目标用了变量，Pi Bot 无法确定要删哪里，需要本次确认",
    "The delete target uses a variable, so Pi Bot cannot tell what will be removed; approve this call individually",
  ],
  windows_delete_wildcard: [
    "删除目标包含通配符（* 或 ?），无法确定具体会删哪些文件，需要本次确认",
    "The delete target uses wildcards (* or ?), so Pi Bot cannot tell exactly which files will be removed; approve this call individually",
  ],
  windows_delete_piped: [
    "删除目标来自管道传进来的对象，无法提前确定会删哪些文件，需要本次确认",
    "The delete target comes from pipeline input, so Pi Bot cannot tell in advance what will be removed; approve this call individually",
  ],
  windows_delete_outside: [
    "删除目标在这次命令的工作文件夹之外，需要本次确认",
    "The delete target is outside this command’s working folder; approve this call individually",
  ],
  windows_delete_protected: [
    "删除目标在受保护目录里（Pi Bot 数据目录、命令主目录、只读文件夹或系统目录），需要本次确认",
    "The delete target is inside a protected folder (Pi Bot data, command home, a read-only root, or a system folder); approve this call individually",
  ],
  windows_delete_workplace_root: [
    "整目录删除的目标是工作文件夹本身或它的上级，需要本次确认",
    "The recursive delete targets the working folder itself or one of its parents; approve this call individually",
  ],
  windows_delete_dynamic: [
    "删除藏在动态写法或子命令里（如 cmd /c、-Command、脚本块、Invoke-Expression 或别名），需要本次确认",
    "The delete is inside dynamic or nested syntax (such as cmd /c, -Command, a script block, Invoke-Expression, or an alias); approve this call individually",
  ],
  windows_delete_unparsed: [
    "无法解析删除命令的目标路径，需要本次确认",
    "The delete target path could not be resolved; approve this call individually",
  ],
  windows_unisolated: [
    "这条命令将在 Windows 中以你的账户直接运行，可以读写你有权访问的文件，也可以使用你的网络。",
    "This command runs directly in Windows under your account, outside isolation. It can use the files and network your account can access.",
  ],
  wsl_isolated: ["这条命令将在 WSL 安全隔离中运行。", "This command runs inside WSL isolation."],
  wsl_native_network: [
    "WSL 隔离里的网络代理暂时无法连通（可能是发行版缺少 socat 或连接被拦）。这条命令将改在 Windows 中直接运行，没有命令沙箱。",
    "The WSL sandbox network proxy could not be reached (the distribution may lack socat or the bridge was blocked). This command will run directly in Windows without a sandbox.",
  ],
  wsl_native_background: [
    "WSL 隔离暂不支持后台命令。这条命令将改在 Windows 中直接运行，没有命令沙箱。",
    "WSL isolation does not support background commands yet. This command will run directly in Windows without a sandbox.",
  ],
  command_network_confirmation: [
    "命令将访问常用软件源以外的网络或未知目标，需要本次确认",
    "This command accesses the network outside standard package registries or to an unknown host; approve this call",
  ],
  command_install_confirmation: [
    "命令将安装或更新软件依赖，需要本次确认",
    "This command installs or updates software dependencies; approve this call",
  ],
  command_background_confirmation: [
    "命令将在后台持续运行，需要本次确认",
    "This command runs continuously in the background; approve this call",
  ],
  background_command: [
    "将在后台持续运行，直到被手动停止或任务结束",
    "Runs in the background until stopped or the task finishes",
  ],
  outside_delete: [
    "将删除当前工作文件夹之外的文件，需要本次确认",
    "Deletes files outside the current working folder; approve this call",
  ],
  protected_command_path: [
    "涉及受保护的系统或应用目录，需要本次确认",
    "Touches a protected system or application folder; approve this call",
  ],
  outside_workplace_write: [
    "将写入当前工作文件夹之外的位置，需要本次确认",
    "Writes outside the current working folder; approve this call",
  ],
  outside_permissions: [
    "超出了当前已允许的权限范围，需要本次确认",
    "Exceeds currently allowed permissions; approve this call",
  ],
  topic_writable_scope: [
    "写入范围限定在当前话题的工作文件夹内",
    "Writes are limited to this topic’s working folder",
  ],
  host_ssh_static_identity: [
    "使用你本机配置好的 SSH 密钥连接这台主机",
    "Connects to this host using your configured SSH identity",
  ],
  git_configuration_project_setter: [
    "仅修改当前项目仓库的 Git 配置",
    "Changes Git configuration only for this project repository",
  ],
  git_configuration_global_setter: [
    "将修改全局 Git 配置，可能影响这台电脑上的其他仓库",
    "Changes global Git configuration and may affect other repositories on this computer",
  ],
  git_configuration_sensitive_project_setter: [
    "将修改敏感的 Git 配置项（如钩子、代理或凭据助手），需要本次确认",
    "Changes sensitive Git settings (such as hooks, proxies, or credential helpers); approve this call",
  ],
  git_entry_once: [
    "本次将执行项目仓库中配置的 Git 钩子或脚本，仅允许这一次",
    "Runs a Git hook or script configured in this repository for this call only",
  ],
  sandbox_outside_auto: [
    "此前已允许这条命令在沙箱外运行",
    "Previously allowed to run outside the sandbox",
  ],
  sandbox_contained: [
    "命令在安全隔离沙箱内运行，改动可撤回",
    "Runs inside the safety sandbox with reversible changes",
  ],
  outside_read_offline: [
    "命令里写明了工作文件夹外的文件，只允许读取，这条命令不能联网",
    "The command names a file outside the working folders; it may only be read, and this command has no network",
  ],
  outside_file_read: [
    "只读查看了工作文件夹外的文件，没有改动",
    "Reads a file outside the working folders without changing it",
  ],
  outside_read_network_confirmation: [
    "这条命令既要看你的个人文件夹，又要联网，可能把里面的内容发出去",
    "This command reads a personal folder and also uses the network, so its contents could be sent out",
  ],
  outside_share_confirmation: [
    "这段对话看过工作文件夹外的文件，也看过网页或别人写的内容。这一步要联网，可能把这些文件的内容带出去；同意后，这段对话里这几个文件夹不再问",
    "This conversation has read files outside the working folders and also content written by others. This step uses the network and could carry those files out; once allowed, it won't ask again for these folders in this conversation",
  ],
  use_private_temp: [
    "沙箱里不能写公用的临时文件夹，Bot 会改用自己的临时文件夹",
    "The shared temp folder is closed in the sandbox; the Bot will use its own temp folder",
  ],
  user_referenced: [
    "你点名的文件或文件夹，仅本次任务有效",
    "File or folder you named, for this task only",
  ],
  task_preflight_granted: [
    "已由本次任务开始前的一次确认覆盖",
    "Covered by the upfront confirmation for this task",
  ],
  conversation_command_allowed: [
    "你已允许这个对话里在沙箱外运行这类命令",
    "You allowed commands like this outside the sandbox in this conversation",
  ],
  outside_look_only: [
    "只查看，没有改动，在沙箱外运行",
    "Only looked, changed nothing; ran outside the sandbox",
  ],
  project_folder_trusted: ["已信任此项目文件夹的常规操作", "Covered by project folder trust"],
  workplace_artifact_open: [
    "打开当前工作文件夹内的产物文件",
    "Opens an output file in the current working folder",
  ],
  jev_review_recommended: ["辅助判断建议你先看一眼再决定", "Review is recommended before allowing"],
  jev_auto_allowed: ["辅助判断确认风险较低，已自动放行", "Allowed automatically as low risk"],
  jev_risk_review: ["辅助判断提示这项操作需要你确认", "Needs your review before running"],
  jev_risk_refuse: [
    "辅助判断提示这项操作风险较高，建议谨慎",
    "High risk — review carefully before allowing",
  ],
  jev_risk_delete: ["可能删除文件或数据", "May delete files or data"],
  jev_risk_overwrite: ["可能覆盖已有内容", "May overwrite existing content"],
  jev_risk_send: ["可能对外发送信息或内容", "May send information outward"],
  jev_risk_credentials: [
    "可能涉及账号、密码或访问密钥",
    "May involve accounts, passwords, or keys",
  ],
  jev_risk_money: ["可能产生费用或涉及交易", "May incur cost or affect billing"],
  jev_risk_system: ["可能修改系统设置或安装软件", "May change system settings or install software"],
  jev_risk_install: ["可能安装软件或依赖包", "May install software or packages"],
  outside_sandbox_login: [
    "这个程序需要读取你本机的登录凭据或配置（如 aws、gh、kubectl、ssh），在安全隔离里无法运行，因此请你批准直接运行（不受安全隔离限制）",
    "This program needs your own login or configuration (aws, gh, kubectl, ssh credentials and the like) and cannot work inside safety isolation, so it asks to run directly outside isolation",
  ],
  outside_sandbox_tls: [
    "这个工具在沙箱里联不上网（Windows 的限制），要在沙箱外运行这一条吗？",
    "This tool can’t connect to the internet inside the sandbox (a Windows limit). Run this one outside the sandbox?",
  ],
  system_service: ["只放行这一项系统服务。", "Only this system service is allowed."],
  local_service: [
    "本机服务：这次会额外开放卡片上列出的这一个本机服务地址；其他未授权的本机服务仍受安全隔离限制，已有网络与本机服务授权保持不变",
    "Local service: additionally opens the single local service address listed on the card; other unauthorized local services stay blocked by isolation, and existing network or local-service permissions remain unchanged",
  ],
  outside_sandbox: [
    "命令会以你的身份直接运行，可以读写你能访问的文件并联网。安全隔离不会限制文件和网络访问。",
    "The command runs directly with your permissions. It can read and write files you can access and use the network, without file or network isolation.",
  ],
  acp_editor_terminal_unisolated: [
    "命令将由编辑器终端直接执行；Pi Bot 无法证明编辑器提供了系统隔离",
    "The command runs directly in the editor terminal; Pi Bot cannot verify system isolation there",
  ],
  editor_session_rememberable: [
    "「本次会话都允许」只在这次编辑器连接期间有效，断开即失效。每次仍检查是否在会话的工作文件夹内。只读命令可用同一程序和选项读取不同文件或搜索不同内容，也可更改选项的值。切换目录可选会话内的其他文件夹。修改文件的命令必须使用完全相同的参数。",
    "“Allow for this session” ends when the editor disconnects. Each command is still checked against the session’s working folders. Read-only commands with the same program and options may use different files, search terms or option values. Folder changes can select a different folder within the session. Commands that change files must use the exact same arguments.",
  ],
  remove_workplace_root: ["将删除整个工作文件夹", "Deletes the entire working folder"],
  system_settings: ["可能修改系统设置", "May change system settings"],
  force_push: ["将强制推送 Git 历史", "Force-pushes Git history"],
  hard_remote_reset: [
    "将丢弃本地修改并重置 Git 历史",
    "Discards local changes and resets Git history",
  ],
  shutdown: ["将关闭或重启电脑", "Shuts down or restarts the computer"],
  kill_init: ["将终止系统关键进程", "Terminates a critical system process"],
  killall_without_target: ["将批量终止进程", "Terminates multiple processes"],
  download_and_execute: ["将下载并执行外部代码", "Downloads and executes external code"],
  browser_submit: [
    "提交会把页面里填写的内容发给这个网站",
    "Submitting sends what was filled in on the page to this website",
  ],
  paid_generation: [
    "这次生成会由图片服务商收费；拒绝则不会发出请求",
    "The image service bills this generation; denying sends no request",
  ],
};
/**
 * What a paid image request will cost, from the dispatch record only. The prompt is
 * never part of `call.input`, so it cannot reach the card, the audit or the notification.
 */
function imageFacts(call: LocalToolCall, zh: boolean, providerName?: string): ApprovalFact[] {
  const text = (value: unknown) =>
    typeof value === "string" && value ? value.slice(0, 200) : zh ? "未知" : "unknown";
  const provider = providerName || text(call.input.provider);
  const count = typeof call.input.count === "number" ? call.input.count : 1;
  const workflow = call.input.count === "workflow";
  const size =
    call.input.size === "auto" || call.input.size === undefined
      ? zh
        ? "自动（由服务商按画面决定）"
        : "auto (chosen by the service)"
      : text(call.input.size);
  const ratio = call.input.aspectRatio ? ` · ${text(call.input.aspectRatio)}` : "";
  const price = imageEstimate.safeParse(call.input.price);
  let cost = zh ? "预计费用 · 费用未知" : "Estimated cost unknown";
  if (price.success) {
    const { currency, perImage, perReference = 0, references = 0 } = price.data;
    const money = (amount: number) => `${currency} ${Number(amount.toFixed(6))}`;
    const unit = zh ? `${money(perImage)}/张` : `${money(perImage)}/image`;
    const estimate = money(perImage * count + perReference * references);
    cost = perReference
      ? zh
        ? `预计费用 ${estimate}（输出 ${unit}，参考图 ${money(perReference)}/张）`
        : `Estimated cost ${estimate} (${unit} output, ${money(perReference)}/reference)`
      : zh
        ? `预计费用 ${estimate}（${unit}）`
        : `Estimated cost ${estimate} (${unit})`;
  }
  return [
    {
      kind: "warning",
      value: zh
        ? `服务商 ${provider} · 模型 ${text(call.input.model)}`
        : `Provider ${provider} · model ${text(call.input.model)}`,
    },
    {
      kind: "warning",
      value: workflow
        ? zh
          ? "尺寸和数量由工作流决定"
          : "Size and count are set by the workflow"
        : zh
          ? `尺寸 ${size}${ratio} · 数量 ${count} 张`
          : `Size ${size}${ratio} · ${count} image(s)`,
    },
    { kind: "warning", value: cost },
  ];
}
/**
 * Whether text is written in the card's language: Chinese needs Han characters; English needs
 * mostly Latin letters. Text without letters (emoji, numbers) counts as readable.
 */
function inLanguage(text: string, language: "zh" | "en") {
  const han = (text.match(/\p{Script=Han}/gu) ?? []).length;
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  if (!letters) return true;
  if (language === "zh") return han > 0;
  const latin = (text.match(/\p{Script=Latin}/gu) ?? []).length;
  return latin / letters >= 0.6;
}
// The verbs windows-command-scan.ts reports (delete, elevation); its other pieces are places.
const windowsRiskyAction =
  /^(?:(?:remove-item|ri|rm|rmdir|rd|del|erase|sudo|runas|foreach-object)(?:\.exe)?\b|%\s)|^[-\u2013-\u2015]verb\b|(?:\.|::)\s*delete\w*\s*\($/i;
/**
 * The card for listing or searching the home folder, a folder above it, a disk root, or a folder
 * inside home nobody named (`BROAD_LISTING_CONFIRM`): it names the folder and says the names
 * inside go to the model, because that is what the person is being asked to allow.
 */
export function broadListingText(
  tool: string,
  target: string,
  home: string,
  platform: string,
  bot: string,
  language: "zh" | "en",
): { title: string; note: string } {
  const path = platform === "win32" ? win32 : posix;
  const fold = (value: string) => (platform === "linux" ? value : value.toLowerCase());
  const resolved = fold(path.resolve(target));
  const ownHome = fold(path.resolve(home));
  const kind =
    path.dirname(target) === target
      ? "root"
      : resolved === ownHome
        ? "home"
        : resolved.startsWith(`${ownHome}${path.sep}`)
          ? "inside"
          : "above";
  const zh = language === "zh";
  const place = zh
    ? kind === "home"
      ? `整个主目录 ${target}`
      : kind === "root"
        ? `整个磁盘根目录 ${target}`
        : kind === "inside"
          ? `主目录里的文件夹 ${target}`
          : `${target}（里面有你的主目录）`
    : kind === "home"
      ? `your whole home folder ${target}`
      : kind === "root"
        ? `the whole disk root ${target}`
        : kind === "inside"
          ? `the folder ${target} in your home folder`
          : `${target} (it holds your home folder)`;
  // One file that nobody named: nothing is searched, and its name is no folder's.
  const file = tool === "read_file" && kind === "inside";
  // A path needs a space before the Chinese text that follows it.
  const spaced = kind === "above" ? place : `${place} `;
  const title = file
    ? zh
      ? `${bot} 想读取主目录里的文件 ${target}（内容会发给模型）`
      : `${bot} wants to read the file ${target} in your home folder (its content goes to the model)`
    : zh
      ? tool === "list_dir"
        ? `${bot} 想列出${place}（会把其中的文件名发给模型）`
        : tool === "find_files"
          ? `${bot} 想在${spaced}里找文件（会把其中的文件名发给模型）`
          : tool === "run_command"
            ? `${bot} 想运行一条会读取${spaced}的命令（读到的文件名和内容会发给模型）`
            : `${bot} 想在${spaced}里搜索内容（会把其中的文件名和内容发给模型）`
      : tool === "list_dir"
        ? `${bot} wants to list ${place} (its file names go to the model)`
        : tool === "find_files"
          ? `${bot} wants to find files in ${place} (its file names go to the model)`
          : tool === "run_command"
            ? `${bot} wants to run a command that reads ${place} (the names and contents it reads go to the model)`
            : `${bot} wants to search ${place} (its file names and contents go to the model)`;
  return {
    title,
    note: zh
      ? `这一项每次都会问，不能设为一直允许。不确定的话，选拒绝${file ? "" : "，再告诉它要找的东西在哪个文件夹"}。`
      : `This is asked every time and cannot be set to always allow. If unsure, deny it${file ? "" : " and tell it which folder to look in"}.`,
  };
}

/** What remembering a folder means when it is all of Documents, Desktop or Downloads. */
export function wholeFolderNote(folder: string, language: "zh" | "en") {
  return language === "zh"
    ? `注意：${folder} 是这个个人文件夹的最上层。记住它，就等于允许看整个文件夹，包括里面所有的子文件夹。`
    : `Note: ${folder} is the top of this personal folder. Remembering it allows reading all of it, including every folder inside.`;
}

/**
 * The card for files in a personal folder that nobody named (`PERSONAL_FILE_READ_CONFIRM`), or,
 * without files, for a command that goes to work in another folder in home: it
 * names the file and the one folder it offers to remember, and says what remembering covers.
 */
export function personalFileText(
  tool: string,
  files: readonly string[],
  folder: string,
  bot: string,
  language: "zh" | "en",
): { title: string; note: string } {
  const path = /^(?:[a-z]:|\\\\)/i.test(folder) ? win32 : posix;
  const zh = language === "zh";
  const name = path.basename(files[0] ?? "");
  const command = tool === "run_command";
  const what = zh
    ? files.length > 1
      ? `${name} 等 ${files.length} 个文件`
      : name
    : files.length > 1
      ? `${name} and ${files.length - 1} more`
      : name;
  return {
    title: !files.length
      ? zh
        ? `${bot} 想在 ${folder} 里运行一条命令（命令显示的内容会发给模型）`
        : `${bot} wants to run a command in ${folder} (what it shows goes to the model)`
      : zh
        ? `${bot} 想${command ? "运行一条命令，" : ""}读取 ${folder} 里的 ${what}（内容会发给模型）`
        : `${bot} wants to ${command ? "run a command that reads" : "read"} ${what} in ${folder} (the contents go to the model)`,
    note: zh
      ? `只允许这一次的话，下次还会问。选择记住这个文件夹后，这个 Bot 读取 ${folder} 和它的子文件夹不再问；只能看，不包括修改、删除、分享或发送。没开 YOLO 时，单独打开像密钥的文件仍会问，但搜索或读取整个文件夹时，结果里可能有它们的内容。`
      : `If you allow it once, it asks again next time. Once you choose to remember this folder, this Bot reads ${folder} and the folders inside it without asking. That covers reading only, never changing, deleting, sharing or sending. Unless YOLO is on, opening a file that looks like a key still asks, but searching or reading the whole folder can show what is in one.`,
  };
}

/** `bot` is the asking Bot's (already redacted) name; titles used to be hard-coded to "Pi". */
export function approvalDisplay(
  call: LocalToolCall,
  facts: ApprovalFact[],
  language: "zh" | "en",
  bot = "Pi",
  about: {
    secrets?: boolean;
    fileRead?: "list_dir" | "read_file";
    listing?: { path: string; home: string; platform: string };
    connector?: { name: string; tool: string };
    /** The image provider's display name; its id is a UUID for custom providers. */
    imageProvider?: string;
  } = {},
) {
  const index = language === "zh" ? 0 : 1;
  const acpTerminal =
    call.tool === "run_command" &&
    facts.some(
      (fact) => fact.kind === "warning" && fact.value === "acp_editor_terminal_unisolated",
    );
  const connector = about.connector;
  const listing = about.listing;
  const path = listing?.platform === "win32" ? win32 : posix;
  const place = listing ? path.relative(listing.home, listing.path).toLowerCase() : "";
  const listingTitle: [string, string] =
    place === "desktop"
      ? [`${bot} 想查看你桌面上的文件列表`, `${bot} wants to list the files on your Desktop`]
      : place === "documents"
        ? [
            `${bot} 想查看你「文档」文件夹里的文件列表`,
            `${bot} wants to list the files in your Documents folder`,
          ]
        : [`${bot} 想查看文件夹里的文件列表`, `${bot} wants to list the files in a folder`];
  const connectorTitle: [string, string] | undefined = connector && [
    `${bot}想用 ${connector.name} 读取：${connector.tool}`,
    `${bot} wants to use ${connector.name} to read: ${connector.tool}`,
  ];
  const titles: Record<string, [string, string]> = {
    memory_add: [`${bot} 想保存一条记忆`, `${bot} wants to save a memory`],
    memory_update: [`${bot} 想修改一条记忆`, `${bot} wants to update a memory`],
    memory_remove: [`${bot} 想删除一条记忆`, `${bot} wants to remove a memory`],
    connector_call: connectorTitle ?? [
      `${bot} 想使用连接的只读工具`,
      `${bot} wants to use a connected read-only tool`,
    ],
    read_messages: [`${bot} 想查询获准聊天历史`, `${bot} wants to query permitted chat history`],
    image_generation: [`${bot} 想生成图片`, `${bot} wants to generate an image`],
    // The agent's name is the card's first fact (the policy request names it).
    delegate_to_agent: [
      `${bot} 想把一项工作交给外部 Agent`,
      `${bot} wants to hand a piece of work to an external agent`,
    ],
    run_command: about.secrets
      ? [`${bot}想在命令里使用访问令牌`, `${bot} wants to use an access token in a command`]
      : [
          acpTerminal ? `${bot} 想让编辑器终端直接运行命令` : `${bot} 想在你的电脑上运行命令`,
          acpTerminal
            ? `${bot} wants the editor terminal to run a command directly`
            : `${bot} wants to run a command on your computer`,
        ],
    write_stdin: [`${bot} 想向后台进程写入`, `${bot} wants to write to a background process`],
    web_fetch: [`${bot} 想访问网站`, `${bot} wants to visit a website`],
    web_search: [
      "查询词会发给 DuckDuckGo（duckduckgo.com）",
      "Queries will be sent to DuckDuckGo (duckduckgo.com)",
    ],
    project_notes: [
      `${bot} 想更新项目背景（AGENTS.md）`,
      `${bot} wants to update project notes (AGENTS.md)`,
    ],
    knowledge_create: [`${bot} 想新建知识库笔记`, `${bot} wants to create a library note`],
    knowledge_update: [`${bot} 想修改知识库笔记`, `${bot} wants to edit a library note`],
    knowledge_delete: [
      `${bot} 想把知识库笔记移到废纸篓`,
      `${bot} wants to move a library note to Trash`,
    ],
    write_file: [`${bot} 想写入文件`, `${bot} wants to write a file`],
    edit_file: [`${bot} 想修改文件`, `${bot} wants to edit a file`],
    apply_patch: [`${bot} 想应用文件补丁`, `${bot} wants to apply a file patch`],
    trash_file: [`${bot} 想将文件移到回收站`, `${bot} wants to move a file to Trash`],
    read_file: [`${bot} 想读取文件`, `${bot} wants to read a file`],
    device_levels:
      call.input.action === "get"
        ? [`${bot} 想看这台电脑的音量`, `${bot} wants to read this computer's volume`]
        : [`${bot} 想调这台电脑的音量`, `${bot} wants to change this computer's volume`],
    reveal_in_folder: [`${bot} 想在文件夹中显示文件`, `${bot} wants to show a file in its folder`],
    list_dir: listingTitle,
    find_files: [`${bot} 想在文件夹里找文件`, `${bot} wants to find files in a folder`],
    search_text: [
      `${bot} 想在文件或文件夹里搜索内容`,
      `${bot} wants to search a file or folder's contents`,
    ],
    // Site visits, and form submissions confirmed per site and run. userBrowser opens the page in
    // the person's own browser through the extension, so "its own browser" would mislead there.
    // A local-network address always opens in the Bot browser, userBrowser or not.
    browser_open:
      call.input.userBrowser === true && !privateNetworkUrl(call.input.url)
        ? [`${bot} 想在你的浏览器里打开网站`, `${bot} wants to open a website in your browser`]
        : [`${bot} 想用自己的浏览器访问网站`, `${bot} wants to visit a website in its own browser`],
    browser_upload: [
      `${bot} 想把文件上传到这个网站`,
      `${bot} wants to upload a file to this website`,
    ],
    browser_submit: [
      `${bot} 想在这个网站上提交表单`,
      `${bot} wants to submit a form on this website`,
    ],
    browser_run: [
      `${bot} 想在浏览器里一次做完下面几步`,
      `${bot} wants to do these browser steps in one go`,
    ],
    declare_needs: [
      `${bot} 做这件事之前，想先向你确认几项准备`,
      `${bot} wants to confirm a few needs before starting`,
    ],
  };
  if (call.tool === "image_result") {
    const actions: Record<string, [string, string]> = {
      inspect: [`${bot} 想查看已生成图片`, `${bot} wants to inspect generated images`],
      resend: [`${bot} 想重发已生成图片附件`, `${bot} wants to resend generated image attachments`],
      save: [`${bot} 想读取已生成图片以保存`, `${bot} wants to read generated images for saving`],
    };
    return {
      title: actions[String(call.input.action)]?.[index] ?? titles.read_file?.[index] ?? "",
      facts: [
        ...facts,
        {
          kind: "warning" as const,
          value:
            language === "zh"
              ? "仅复用受管图片附件，不重新生成。保存另须写入权限。"
              : "Reuses managed image attachments without generation. Saving requires separate write permission.",
        },
      ],
    };
  }
  const service = facts.find(
    (fact) =>
      fact.kind === "warning" &&
      (fact.value === "local_service" || fact.value === "system_service"),
  )?.value;
  // A page step that publishes: the card says so first, then shows the final text.
  if (facts.some((fact) => fact.kind === "warning" && fact.value.startsWith("publish: "))) {
    const publish: [string, string] = [
      `${bot} 想在这个网站上发布内容`,
      `${bot} wants to publish on this website`,
    ];
    titles.browser_click = publish;
    titles.browser_type = publish;
    titles.browser_keys = publish;
  }
  if (service)
    titles.run_command =
      service === "local_service"
        ? [`${bot} 想连接本机服务`, `${bot} wants to connect to a local service`]
        : [`${bot} 想使用系统服务`, `${bot} wants to use a system service`];
  const extra =
    call.tool === "image_generation" ? imageFacts(call, index === 0, about.imageProvider) : [];
  // Only the Windows command scan puts raw command pieces among the danger rows.
  const windowsScan = facts.some(
    (fact) => fact.kind === "warning" && fact.value === "windows_unisolated",
  );
  // Text the person may not read is said to be untranslated, never silently shown as is.
  const untranslated = facts.some(
    (fact) => fact.labelKey === "publishText" && !inLanguage(fact.value, language),
  );
  if (untranslated)
    extra.push({
      kind: "warning",
      labelKey: "translation",
      value:
        language === "zh"
          ? "未翻译：这段内容不是中文。看不懂的话先拒绝，让 Bot 在聊天里翻译给你看"
          : "Not translated: this text is not in English. If unsure, deny and ask the Bot to translate it in the chat",
    });
  return {
    title:
      titles[about.fileRead ?? call.tool]?.[index] ??
      // A capability tool served by a connection is titled by that connection.
      connectorTitle?.[index] ??
      (language === "zh" ? `${bot} 请求你的允许` : `${bot} requests your permission`),
    facts: [
      ...extra,
      ...facts.map((fact) => {
        if (fact.kind !== "warning") return fact;
        if (
          call.tool === "image_generation" &&
          call.input.count === "workflow" &&
          fact.value === "paid_generation"
        )
          return {
            ...fact,
            value:
              language === "zh"
                ? "工作流可能调用收费服务。拒绝则不会提交任务"
                : "The workflow may use paid services. Denying skips submission",
          };
        if (fact.value.startsWith("command_home:"))
          return {
            ...fact,
            value:
              language === "zh"
                ? "命令里的 ~ / $HOME 指 Bot 自己的文件夹"
                : "~ / $HOME in the command refers to the Bot’s own folder",
          };
        const warning = warnings[fact.value];
        if (warning)
          return {
            ...fact,
            value: warning[index] ?? fact.value,
            ...(fact.value === "windows_unisolated" || fact.value === "wsl_isolated"
              ? { label: language === "zh" ? "运行方式" : "How it runs" }
              : {}),
          };
        // Never leak raw internal snake_case warning codes into approval cards.
        if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(fact.value))
          return {
            ...fact,
            value:
              language === "zh"
                ? "这项操作有额外风险提醒，请确认后再允许"
                : "This action carries an additional safety note; review before allowing",
          };
        // The Windows command scan lists the risky pieces of the command text itself; every row
        // was labelled "Note", so a delete verb and the path it deletes read the same.
        if (call.tool === "run_command" && fact.risk === "danger" && windowsScan)
          return {
            ...fact,
            label: windowsRiskyAction.test(fact.value.trim())
              ? language === "zh"
                ? "危险操作"
                : "Risky action"
              : language === "zh"
                ? "涉及位置"
                : "Location",
          };
        return fact;
      }),
    ],
  };
}

function privateNetworkUrl(url: unknown) {
  try {
    return typeof url === "string" && !!browserPrivateNetworkHost(new URL(url).hostname);
  } catch {
    // A malformed address is refused before it opens anywhere; the title is only wording.
    return false;
  }
}

type Concern = ApprovalPlainSummary["concerns"][number];

const DIRECTORY_BUILTINS = new Set([
  "cd",
  "chdir",
  "sl",
  "set-location",
  "pushd",
  "push-location",
  "popd",
  "pop-location",
]);
const AUXILIARY_COMMANDS = new Set(["echo", "printf", "pwd", "ls", "dir", "get-childitem", "true"]);

function commandLeaf(program: string) {
  return (program.replaceAll("\\", "/").split("/").at(-1) ?? program)
    .replace(/\.(?:exe|cmd|bat)$/i, "")
    .toLowerCase();
}

/**
 * Picks the most meaningful program label(s) from a compound command:
 * - Never hides an unrecognized program behind a leading `cd` or `mkdir`.
 * - Skips leading directory changes (`cd ... && mv ...`) and trailing display helpers (`echo`, `ls`)
 *   when substantive commands are present.
 */
function describeCommandSequence(
  commands: readonly { program: string; args?: readonly string[] }[],
): ApprovalPlainSummary["targetLabel"] {
  const nonEmpty = commands.filter((entry) => entry.program.trim().length > 0);
  if (!nonEmpty.length) return undefined;
  const nonDir = nonEmpty.filter((entry) => !DIRECTORY_BUILTINS.has(commandLeaf(entry.program)));
  const pool = nonDir.length ? nonDir : nonEmpty;
  const described = pool.map((entry) => ({
    leaf: commandLeaf(entry.program),
    label: describeProgram(entry.program, entry.args),
  }));
  const unknown = described.find((entry) => !entry.label.known);
  if (unknown) {
    return {
      zh: unknown.label.zh.slice(0, 300),
      en: unknown.label.en.slice(0, 300),
    };
  }
  const substantive = described.filter((entry) => !AUXILIARY_COMMANDS.has(entry.leaf));
  const chosen = substantive.length ? substantive : described;
  const uniqueZh: string[] = [];
  const uniqueEn: string[] = [];
  for (const entry of chosen) {
    if (!uniqueZh.includes(entry.label.zh)) {
      uniqueZh.push(entry.label.zh);
      uniqueEn.push(entry.label.en);
    }
    if (uniqueZh.length >= 2) break;
  }
  return {
    zh: uniqueZh.join(" · ").slice(0, 300),
    en: uniqueEn.join(" · ").slice(0, 300),
  };
}

/** Runs on Windows itself, without a sandbox; the analysis then carries no program list. */
function windowsDirect(result: PolicyResult) {
  return (
    result.reason === "windows_unisolated" ||
    result.reason === WINDOWS_ORDINARY_COMMAND ||
    result.reason === WINDOWS_REQUIRES_APPROVAL
  );
}

/** Names what a direct Windows command does, or shows its own words where no name is known. */
function describeWindowsCommand(
  command: unknown,
  redactor: { redact(text: string): string },
): ApprovalPlainSummary["targetLabel"] {
  if (typeof command !== "string") return undefined;
  const commands = windowsLiteralAnalysis(command)?.commands;
  if (
    commands?.length &&
    commands.every((entry) => describeProgram(entry.program, entry.args).known)
  )
    return describeCommandSequence(commands);
  const line = redactor.redact(command).replace(/\s+/g, " ").trim();
  if (!line) return undefined;
  const shown = line.length > 160 ? `${line.slice(0, 160)}…` : line;
  return { zh: shown, en: shown };
}

/** Builds a plain-language 4-concern summary shown above collapsible technical details. */
export function buildApprovalPlainSummary(
  call: LocalToolCall,
  result: PolicyResult,
  category: Approval["category"],
  redactor: { redact(text: string): string },
  options: {
    preflightItems?: Approval["preflightItems"];
    hasLogin?: boolean;
    hasComputer?: boolean;
    /** A capability card's own words for this step, and why the Bot wants it. */
    step?: { zh: string; en: string };
    why?: { zh: string; en: string };
  } = {},
): ApprovalPlainSummary {
  // A task's upfront card lists its own items; it is not about the files of one call.
  const files = options.preflightItems?.length
    ? undefined
    : describeFileSummary(result, category, redactor);
  const concerns = new Set<Concern>(files?.concerns);
  const add = (concern: Concern) => {
    if (concerns.size < 4) concerns.add(concern);
  };
  if (
    category === "read_file" ||
    category === "list_dir" ||
    category === "write_file" ||
    result.outsideWrites?.length ||
    result.analysis?.writes.length ||
    options.preflightItems?.some((item) => item.kind === "folder")
  )
    add("files");
  if (
    category === "send_out" ||
    category === "connector" ||
    options.hasLogin ||
    result.secretUses?.length ||
    result.videoModel ||
    call.tool === "image_generation" ||
    // Uploading a named file is about that file; a push or a package release uses an account.
    (result.reason === PUBLISH_COMMAND_REASON && !files) ||
    result.reason === ACCOUNT_CLI_READ_REASON ||
    result.reason === ACCOUNT_CLI_WRITE_REASON ||
    result.reason === "browser_publish_confirmation" ||
    result.reason === "paid_generation_confirmation" ||
    result.reason === "video_generation_confirmation"
  )
    add("account_money");
  if (
    category === "computer" ||
    category === "settings_change" ||
    options.hasComputer ||
    options.preflightItems?.some((item) => item.kind === "outside_program") ||
    (category === "run_command" &&
      (result.reason === "outside_sandbox_once" ||
        result.reason === "outside_sandbox_tls" ||
        result.reason === "sandbox_outside_command" ||
        result.reason === "docker_access" ||
        result.reason === DOCKER_PROJECT_SAFE_REASON ||
        result.reason === "windows_unisolated" ||
        result.reason === "local_service_once" ||
        result.reason === "system_service_once"))
  )
    add("computer");
  if (
    category === "web" ||
    category === "read_messages" ||
    category === "read_ai_config" ||
    category === "memory" ||
    category === "bot_contact" ||
    result.afterUntrustedSource ||
    result.analysis?.network ||
    result.domain ||
    options.preflightItems?.some((item) => item.kind === "domain")
  )
    add("privacy");
  // A phone step is not about this computer or its files; the card's title names the phone.
  if (!concerns.size && category !== "phone_control") {
    if (category === "run_command") add("computer");
    else add("files");
  }

  const undoable =
    files?.undoable !== false &&
    result.risk !== "danger" &&
    category !== "send_out" &&
    category !== "computer" &&
    category !== "phone_control" &&
    result.reason !== PUBLISH_COMMAND_REASON &&
    result.reason !== ACCOUNT_CLI_WRITE_REASON &&
    result.reason !== "browser_publish_confirmation" &&
    result.reason !== "paid_generation_confirmation" &&
    result.reason !== "video_generation_confirmation" &&
    result.reason !== "outside_sandbox_once" &&
    result.reason !== "outside_sandbox_tls" &&
    result.reason !== "sandbox_outside_command" &&
    result.reason !== "docker_access" &&
    // No snapshot covers what a program does elsewhere on this computer.
    !(category === "run_command" && windowsDirect(result));

  const recommended: ApprovalPlainSummary["recommended"] =
    result.afterUntrustedSource && result.risk === "danger"
      ? "deny"
      : result.risk === "danger" ||
          result.afterUntrustedSource ||
          !result.canRemember ||
          result.reason === PUBLISH_COMMAND_REASON ||
          result.reason === ACCOUNT_CLI_WRITE_REASON
        ? "allow_once"
        : "allow";

  let targetLabel = files?.target ?? options.step ?? describePublishTarget(result, redactor);
  if (targetLabel) {
    // The headline already says what happens.
  } else if (result.domain) {
    const site = describeWebsite(result.domain);
    const domain = redactor.redact(result.domain);
    targetLabel = {
      zh: `${domain} — ${site.zh}`.slice(0, 300),
      en: `${domain} — ${site.en}`.slice(0, 300),
    };
  } else if (result.analysis?.commands.length) {
    targetLabel = describeCommandSequence(result.analysis.commands);
  } else if (category === "run_command" && windowsDirect(result)) {
    targetLabel = describeWindowsCommand(call.input.command, redactor);
  } else if (result.path?.path) {
    const leaf = auditLeaf(result.path.path, redactor).slice(0, 300);
    if (leaf) targetLabel = { zh: leaf, en: leaf };
  }

  let dataExposure: ApprovalPlainSummary["dataExposure"];
  if (result.afterUntrustedSource) {
    const source = redactor.redact(result.afterUntrustedSource).slice(0, 120);
    dataExposure = {
      zh: `此请求紧接在读取外部内容（${source}）之后，请确认它确实来自你的意图。`,
      en: `Requested right after reading external content (${source}); verify this matches what you asked for.`,
    };
  } else if (result.reason === USER_GLOBAL_REGISTRY_REASON && result.userGlobalRegistry) {
    const host = redactor.redact(result.userGlobalRegistry.host).slice(0, 120);
    dataExposure = {
      zh: `将连接你本机全局配置中的私有软件源 ${host} 下载依赖。`,
      en: `Connects to your globally configured private registry ${host} to download packages.`,
    };
  } else if (
    result.facts.some((fact) => fact.kind === "warning" && fact.value === "wsl_native_network")
  ) {
    dataExposure = {
      zh: "WSL 隔离里的网络代理暂时无法连通，这条命令将改在 Windows 中直接运行，没有命令沙箱。",
      en: "The WSL sandbox network proxy could not be reached, so this command will run directly in Windows without a sandbox.",
    };
  } else if (
    result.facts.some((fact) => fact.kind === "warning" && fact.value === "wsl_native_background")
  ) {
    dataExposure = {
      zh: "WSL 隔离暂不支持后台命令，这条命令将改在 Windows 中直接运行，没有命令沙箱。",
      en: "WSL isolation does not support background commands yet, so this command will run directly in Windows without a sandbox.",
    };
  } else if (files?.exposure) {
    dataExposure = files.exposure;
  } else if (result.reason === "outside_sandbox_tls") {
    dataExposure = {
      zh: "这个工具在沙箱里联不上网（Windows 的限制），要在沙箱外运行这一条吗？",
      en: "This tool can’t connect to the internet inside the sandbox (a Windows limit). Run this one outside the sandbox?",
    };
  } else if (result.reason === PUBLISH_COMMAND_REASON) {
    dataExposure = {
      zh: "会将本地改动推送、发布或上传到外部服务，操作不可撤回。",
      en: "Pushes, publishes, or uploads local changes to an external service; this cannot be undone.",
    };
  } else if (result.reason === ACCOUNT_CLI_READ_REASON) {
    dataExposure = {
      zh: "使用你本机已登录的命令行账号只读查看信息，不会修改远端数据。",
      en: "Uses your signed-in CLI account for read-only inspection without modifying remote data.",
    };
  } else if (result.reason === ACCOUNT_CLI_WRITE_REASON) {
    dataExposure = {
      zh: "使用你本机已登录的命令行账号执行修改或对外操作。",
      en: "Uses your signed-in CLI account to make changes or perform outward actions.",
    };
  } else if (result.reason === DOCKER_PROJECT_SAFE_REASON) {
    dataExposure = {
      zh: "容器仅访问当前项目文件夹，不挂载宿主系统目录或特权设备。",
      en: "Container access is confined to this project folder without host mounts or privileged mode.",
    };
  } else if (category === "send_out") {
    dataExposure = {
      zh: "会将内容发送到外部对象，发出后无法撤回。",
      en: "Sends content to an external recipient and cannot be undone once sent.",
    };
  } else if (result.domain) {
    const host = redactor.redact(result.domain).slice(0, 120);
    dataExposure = {
      zh: `将向网站 ${host} 发起网络请求。`,
      en: `Makes a network request to ${host}.`,
    };
  } else if (options.why) dataExposure = options.why;

  // An ordinary phone step's card is about what each answer covers; "denied means not done" is noise.
  const ordinaryPhone = category === "phone_control" && result.risk !== "danger";
  const denyImpact: ApprovalPlainSummary["denyImpact"] = options.preflightItems?.length
    ? {
        zh: "拒绝后不会提前开放这些权限；需要时每一步仍会单独向你确认。",
        en: "Denying skips upfront approval; each step will still ask individually when needed.",
      }
    : {
        zh: "拒绝后不会执行这一步，Bot 会停下来或尝试其他办法。",
        en: "Denying skips this step; the Bot will pause or try another approach.",
      };

  return {
    concerns: [...concerns],
    undoable,
    recommended,
    ...(targetLabel ? { targetLabel } : {}),
    ...(dataExposure ? { dataExposure } : {}),
    ...(ordinaryPhone ? {} : { denyImpact }),
  };
}
