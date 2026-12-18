export const wslIsolationZh = {
  "permissions.wsl.title": "Windows 命令隔离",
  "permissions.wsl.active": "已启用 WSL 隔离",
  "permissions.wsl.unsupported": "不支持",
  "permissions.wsl.restartChip": "等待重启",
  "permissions.wsl.inactive": "这台电脑上的命令没有隔离",
  "permissions.wsl.fewerConfirmations": "开启后，沙箱里的命令不再逐条弹窗，少很多确认",
  "permissions.wsl.summary":
    "支持的命令在 WSL 里运行，只能访问工作文件夹和明确允许的位置，默认断网。",
  "permissions.wsl.native": "Windows 专属命令（如 PowerShell 和 .exe）仍走原生审批。",
  "permissions.wsl.nativeContinue": "继续用原生审批",
  "permissions.wsl.settings": "打开权限设置",
  "permissions.wsl.setup": "设置隔离",
  "permissions.wsl.dismissNotice": "暂时关闭提示",
  "permissions.wsl.helpLink": "查看 WSL 说明",
  "permissions.wsl.virtualizationHelp":
    "如需使用命令隔离，请在电脑的 BIOS/UEFI 中开启硬件虚拟化（Intel VT-x / AMD-V），或在虚拟机设置中开启嵌套虚拟化，重启电脑后重新检测。",
  "permissions.wsl.unavailableObserved":
    "未能确认 WSL 状态：系统中的 WSL 可能尚未安装、未启动，或暂时没有响应。你可以尝试开启 WSL，或查看帮助后重新检测。",
  "permissions.wsl.firstTitle": "给 Bot 的命令开启隔离？",
  "permissions.wsl.managedTitle": "使用 Pi Bot 自己的发行版",
  "permissions.wsl.download":
    "从 {origin} 下载 Alpine {version}、隔离组件和常用工具（Python、Node、npm、Git、curl），共约 {size} MB，校验后放进 Pi Bot 专用的发行版。装好后约占 130 MB。",
  "permissions.wsl.turnOffWhere": "可以随时在「设置 → 权限」关闭隔离或更换发行版。",
  "permissions.wsl.consent": "启用隔离",
  "permissions.wsl.enableTitle": "开启 WSL，让命令可以隔离运行",
  "permissions.wsl.enableNote":
    "Windows 会要求管理员确认。系统安装可能需要联网，完成后可能要重启。",
  "permissions.wsl.enable": "开启 WSL",
  "permissions.wsl.restart": "重启 Windows 以完成 WSL 设置",
  "permissions.wsl.restartNote": "重启后回到这里，再选择要用于隔离的发行版。",
  "permissions.wsl.checking": "正在检测 WSL…",
  "permissions.wsl.working": "正在设置或检测隔离…",
  "permissions.wsl.progress.enabling": "正在开启 Windows 的 WSL 功能（可能需要管理员确认）…",
  "permissions.wsl.progress.downloading": "正在下载隔离环境（{percent}%）…",
  "permissions.wsl.progress.downloadingMirror": "正在从 {mirror} 下载隔离环境（{percent}%）…",
  "permissions.wsl.progress.importing": "正在导入专用发行版到 WSL…",
  "permissions.wsl.progress.configuring": "正在安装隔离组件和常用工具，网络慢时要几分钟…",
  "permissions.wsl.progress.verifying": "正在进行隔离实测…",
  "permissions.wsl.progress.installing_native": "正在安装 Windows 原生沙箱（需要一次管理员确认）…",
  "permissions.wsl.progress.uninstalling_native":
    "正在卸载 Windows 原生沙箱（需要一次管理员确认）…",
  "permissions.wsl.cancelJob": "取消",
  "permissions.wsl.checkAgain": "重新检测",
  "permissions.wsl.current": "当前发行版",
  "permissions.wsl.chooseFirst": "选择发行版",
  "permissions.wsl.choose": "换发行版",
  "permissions.wsl.choosePlaceholder": "选一个发行版…",
  "permissions.wsl.nativeCommandSummary": "运行命令（PowerShell / .exe）",
  "permissions.wsl.disable": "关闭隔离",
  "permissions.wsl.managed": "Pi Bot 自己的发行版",
  "permissions.wsl.none": "未选择",
  "permissions.wsl.wsl1": "{name} · WSL1 不支持",
  "permissions.wsl.existingTitle": "用 {name} 做隔离？",
  "permissions.wsl.existingNote":
    "需要时，Pi Bot 会用这个发行版的包管理器以 root 身份安装 bubblewrap。它的 wsl.conf 保持原样。",
  "permissions.wsl.verifyNote": "所有实测通过后才启用隔离。",
  "permissions.wsl.confirmChoice": "确认并实测",
  "permissions.wsl.useManaged": "换回 Pi Bot 自己的",
  "permissions.wsl.loadFailed": "暂时读不到 WSL 设置，请重新检测。",
  "permissions.wsl.requestFailed": "操作未完成，请重新检测。",
  "permissions.wsl.failedChecks": "未通过的检查",
  "permissions.wsl.checks.windowsExecutablesBlocked": "挡住 Windows 程序",
  "permissions.wsl.checks.otherMountsHidden": "隐藏其他盘和文件夹",
  "permissions.wsl.checks.networkIsolated": "隔断网络",
  "permissions.wsl.checks.filesystemPermissions": "限制文件读写范围",
  "permissions.wsl.reason.wsl_platform_unsupported": "此设备不支持 WSL 命令隔离。",
  "permissions.wsl.reason.wsl_feature_disabled": "这台电脑还没有开启 WSL。",
  "permissions.wsl.reason.wsl_kernel_missing": "这台电脑还缺少 WSL2 内核。",
  "permissions.wsl.reason.wsl_virtualization_unavailable":
    "这台电脑的虚拟化没有打开或不可用，或被系统策略禁用。",
  "permissions.wsl.reason.wsl_unavailable": "未能确认 WSL 状态，可能尚未安装或暂时无响应。",
  "permissions.wsl.reason.wsl_unresponsive":
    "WSL 太久没有响应，可能电脑正忙。请稍后重试，已经装好的部分会保留。",
  "permissions.wsl.reason.wsl_arch_unsupported": "Pi Bot 没有适合此电脑的发行版。",
  "permissions.wsl.reason.wsl_busy": "另一项 WSL 操作正在进行，请稍后重试。",
  "permissions.wsl.reason.wsl_cancelled": "已取消这次隔离设置。",
  "permissions.wsl.reason.wsl_confirmation_required": "请先确认此操作。",
  "permissions.wsl.reason.wsl_state_invalid": "读不到有效的隔离设置，请重新检测。",
  "permissions.wsl.reason.wsl_distribution_not_found": "这个发行版已找不到，请重新选择。",
  "permissions.wsl.reason.wsl_distribution_v1": "隔离需要 WSL2 发行版。",
  "permissions.wsl.reason.wsl_distribution_conflict": "专用发行版的名称已被占用。",
  "permissions.wsl.reason.wsl_distribution_not_initialized":
    "这个发行版还没有准备好，请重新选择并实测。",
  "permissions.wsl.reason.wsl_distribution_unsupported":
    "Pi Bot 不支持为这个发行版安装 bubblewrap。",
  "permissions.wsl.reason.wsl_download_failed": "下载失败，请检查网络后重试。",
  "permissions.wsl.reason.wsl_checksum_mismatch": "下载的文件校验失败，请重试。",
  "permissions.wsl.reason.wsl_import_failed": "导入发行版失败，请重新检测。",
  "permissions.wsl.reason.wsl_initialize_failed": "准备发行版失败，请重新选择。",
  "permissions.wsl.reason.wsl_tools_failed":
    "需要的组件没下载完，隔离还没开启。请检查网络后重试，已下载的部分会保留。",
  "permissions.wsl.reason.wsl_unregister_failed": "没能移除专用发行版，请重新检测。",
  "permissions.wsl.reason.wsl_path_unsupported": "数据目录或工作文件夹不在 WSL 可用的本地盘上。",
  "permissions.wsl.reason.wsl_install_denied": "Windows 管理员确认已取消。",
  "permissions.wsl.reason.wsl_install_failed": "Windows 没能完成 WSL 设置，请重新检测。",
  "permissions.wsl.reason.wsl_restart_required": "请先重启 Windows。",
  "permissions.wsl.reason.wsl_checks_failed": "这个发行版未通过隔离实测。",
  "permissions.wsl.nativeActive": "已启用 Windows 沙箱",
  "permissions.wsl.nativeSummary":
    "命令在受限的 Windows 沙箱里运行，只能写入工作文件夹，联网只走安全代理。",
  "permissions.wsl.nativeDisable": "关掉 Windows 沙箱",
  "permissions.wsl.nativeDisableNote":
    "关掉后会卸载沙箱账号和网络规则（需一次管理员确认），之后恢复为每次运行命令先问你。",
  "permissions.wsl.nativeOfferTitle": "这台电脑开不了 WSL，改用 Windows 原生沙箱？",
  "permissions.wsl.nativeOfferBody":
    "会在本机建一个受限账号（srt-sandbox）把命令关在里面，联网只走安全代理；需要一次管理员确认（UAC），可随时在设置里卸载。开启后沙箱里的命令不再逐条弹窗，少很多确认。",
  "permissions.wsl.nativeOfferAdvancedTitle": "查看技术细节",
  "permissions.wsl.nativeOfferAdvancedBody":
    "安装会创建隐藏的受限本地账号 srt-sandbox 与仅针对该账号生效的 Windows 防火墙（WFP）出站规则，不影响你日常上网；不会放开整个用户目录，每次只临时授权当前工作文件夹。",
  "permissions.wsl.nativeEnable": "开启 Windows 沙箱",
  "permissions.wsl.nativeReinstall": "重新安装 Windows 沙箱",
  "permissions.wsl.nativeReinstallNote":
    "本机的 Windows 沙箱版本或配置已过期，需要重新安装一次（需一次管理员确认）。",
  "permissions.wsl.nativeSkip": "先不用",
  "permissions.wsl.nativeWorking": "正在配置 Windows 沙箱…",
  "permissions.wsl.nativeCardPrompt":
    "这台电脑开不了 WSL。开启 Windows 原生沙箱后，沙箱里的命令可自动放行，不再逐条弹窗。",
  "permissions.wsl.nativeCardAction": "开启 Windows 沙箱",
  "permissions.wsl.noSandboxChip": "未隔离",
  "permissions.wsl.noSandboxTitle": "这台电脑不能隔离命令",
  "permissions.wsl.noSandboxLead":
    "这台电脑不能隔离命令。Pi Bot 照样能用，只是运行命令前会多问几次。",
  "permissions.wsl.noSandboxWaysTitle": "少问几次的三种方式",
  "permissions.wsl.noSandboxWayTrust":
    "信任项目文件夹：在 Bot 权限或弹窗里信任工作文件夹后，文件夹内常规命令不再逐条问你。",
  "permissions.wsl.noSandboxWayPreflight":
    "任务前一次确认：多步骤任务开始前集中列出需要的权限，点一次覆盖整个任务。",
  "permissions.wsl.noSandboxWayRepeat":
    "连续弹窗一键放宽：同一任务弹到第 3 张相似卡片时，卡片上会直接给出放宽建议。",
  "permissions.wsl.whyTitle": "了解原因",
  "permissions.wsl.tryNativeAgain": "尝试开启 Windows 沙箱",
  "permissions.wsl.nativeReason.win_sandbox_platform_unsupported":
    "此系统不支持 Windows 原生沙箱。",
  "permissions.wsl.nativeReason.win_sandbox_binary_missing":
    "未找到 Windows 沙箱组件，请重新安装 Pi Bot。",
  "permissions.wsl.nativeReason.win_sandbox_runtime_missing":
    "系统缺少 Visual C++ 运行库，暂时无法启动 Windows 原生沙箱。安装 Microsoft Visual C++ Redistributable 后重新检测，或直接按下方方式继续使用。",
  "permissions.wsl.nativeReason.win_sandbox_not_installed": "尚未安装 Windows 原生沙箱。",
  "permissions.wsl.nativeReason.win_sandbox_reinstall_required":
    "Windows 沙箱版本不一致，需要重新安装一次。",
  "permissions.wsl.nativeReason.win_sandbox_seclogon_disabled":
    "Windows 的「Secondary Logon」服务被禁用了，无法启动原生沙箱。",
  "permissions.wsl.nativeReason.win_sandbox_wfp_inactive":
    "网络隔离规则未生效，请重新安装或稍后重试。",
  "permissions.wsl.nativeReason.win_sandbox_uac_cancelled":
    "管理员确认已取消。你可以重试，或先跳过不装沙箱。",
  "permissions.wsl.nativeReason.win_sandbox_uac_timeout":
    "等待管理员确认超时。你可以重试，或先跳过。",
  "permissions.wsl.nativeReason.win_sandbox_no_admin":
    "当前 Windows 账号没有管理员权限，无法安装沙箱。",
  "permissions.wsl.nativeReason.win_sandbox_install_failed":
    "Windows 沙箱没能完成安装。你可以重试，或继续不装沙箱使用。",
  "permissions.wsl.nativeReason.win_sandbox_uninstall_failed": "没能完成卸载，请重试。",
  "permissions.wsl.nativeReason.win_sandbox_in_use": "仍有沙箱命令在运行，请等它结束后再重试。",
  "permissions.wsl.nativeReason.win_sandbox_probe_failed":
    "Windows 沙箱自检未通过，已回退为运行命令前先问你。",
  "permissions.wsl.nativeReason.win_sandbox_stage_failed":
    "Windows 沙箱运行文件校验未通过（可能被其他程序改动或权限受限），已拒绝使用并回退为运行命令前先问你。",
  "permissions.wsl.nativeReason.win_sandbox_busy": "另一项沙箱操作正在进行，请稍候。",
  "permissions.wsl.nativeReason.win_sandbox_confirmation_required": "请先确认此操作。",
} as const;

export const wslIsolationEn: Record<keyof typeof wslIsolationZh, string> = {
  "permissions.wsl.title": "Windows command isolation",
  "permissions.wsl.active": "WSL isolation is on",
  "permissions.wsl.unsupported": "Unsupported",
  "permissions.wsl.restartChip": "Restart needed",
  "permissions.wsl.inactive": "Commands on this computer run without isolation",
  "permissions.wsl.fewerConfirmations":
    "Turning this on lets sandboxed commands run with far fewer confirmations",
  "permissions.wsl.summary":
    "Supported commands run in WSL with access to the working folder and explicitly allowed locations. Network access is off by default.",
  "permissions.wsl.native":
    "Windows-specific commands such as PowerShell and .exe programs still use native approvals.",
  "permissions.wsl.nativeContinue": "Continue with native approvals",
  "permissions.wsl.settings": "Open Permissions",
  "permissions.wsl.setup": "Set up isolation",
  "permissions.wsl.dismissNotice": "Dismiss notice",
  "permissions.wsl.helpLink": "View WSL help",
  "permissions.wsl.virtualizationHelp":
    "To use command isolation, turn on hardware virtualization (Intel VT-x / AMD-V) in BIOS/UEFI or enable nested virtualization in your VM settings, then restart and check again.",
  "permissions.wsl.unavailableObserved":
    "WSL did not respond normally. It may not be installed, started, or ready yet. You can try enabling WSL, or check the help guide and test again.",
  "permissions.wsl.firstTitle": "Isolate the Bot’s commands?",
  "permissions.wsl.managedTitle": "Use Pi Bot’s distribution",
  "permissions.wsl.download":
    "Download Alpine {version}, the isolation packages and common tools (Python, Node, npm, Git, curl) from {origin}, about {size} MB in total. Pi Bot verifies them and keeps them in its own distribution, which takes about 130 MB.",
  "permissions.wsl.turnOffWhere":
    "You can turn isolation off or change distributions in Settings → Permissions.",
  "permissions.wsl.consent": "Turn on isolation",
  "permissions.wsl.enableTitle": "Enable WSL to isolate commands",
  "permissions.wsl.enableNote":
    "Windows will ask for administrator approval. Setup may need internet access, and Windows may need to restart.",
  "permissions.wsl.enable": "Enable WSL",
  "permissions.wsl.restart": "Restart Windows to finish setting up WSL",
  "permissions.wsl.restartNote":
    "After restarting, return here to choose a distribution for isolation.",
  "permissions.wsl.checking": "Checking WSL…",
  "permissions.wsl.working": "Setting up or checking isolation…",
  "permissions.wsl.progress.enabling":
    "Enabling WSL in Windows (administrator confirmation may appear)…",
  "permissions.wsl.progress.downloading": "Downloading isolation environment ({percent}%)…",
  "permissions.wsl.progress.downloadingMirror":
    "Downloading isolation environment from {mirror} ({percent}%)…",
  "permissions.wsl.progress.importing": "Importing dedicated distribution into WSL…",
  "permissions.wsl.progress.configuring":
    "Installing isolation packages and common tools. This can take a few minutes on a slow connection…",
  "permissions.wsl.progress.verifying": "Running isolation self-tests…",
  "permissions.wsl.progress.installing_native":
    "Installing Windows native sandbox (one administrator confirmation)…",
  "permissions.wsl.progress.uninstalling_native":
    "Uninstalling Windows native sandbox (one administrator confirmation)…",
  "permissions.wsl.cancelJob": "Cancel",
  "permissions.wsl.checkAgain": "Check again",
  "permissions.wsl.current": "Current distribution",
  "permissions.wsl.chooseFirst": "Choose distribution",
  "permissions.wsl.choose": "Change distribution",
  "permissions.wsl.choosePlaceholder": "Choose a distribution…",
  "permissions.wsl.nativeCommandSummary": "Run commands (PowerShell / .exe)",
  "permissions.wsl.disable": "Turn off isolation",
  "permissions.wsl.managed": "Pi Bot’s distribution",
  "permissions.wsl.none": "None selected",
  "permissions.wsl.wsl1": "{name} · WSL1 unsupported",
  "permissions.wsl.existingTitle": "Use {name} for isolation?",
  "permissions.wsl.existingNote":
    "Pi Bot installs bubblewrap as root using this distribution’s package manager if needed. Its wsl.conf stays as it is.",
  "permissions.wsl.verifyNote": "Isolation turns on after all checks pass.",
  "permissions.wsl.confirmChoice": "Confirm and verify",
  "permissions.wsl.useManaged": "Use Pi Bot’s distribution",
  "permissions.wsl.loadFailed": "WSL settings could not be read. Check again.",
  "permissions.wsl.requestFailed": "The operation did not complete. Check again.",
  "permissions.wsl.failedChecks": "Checks that failed",
  "permissions.wsl.checks.windowsExecutablesBlocked": "Block Windows programs",
  "permissions.wsl.checks.otherMountsHidden": "Hide other drives and folders",
  "permissions.wsl.checks.networkIsolated": "Isolate network access",
  "permissions.wsl.checks.filesystemPermissions": "Restrict file access",
  "permissions.wsl.reason.wsl_platform_unsupported":
    "WSL command isolation is unavailable on this device.",
  "permissions.wsl.reason.wsl_feature_disabled": "WSL is off on this computer.",
  "permissions.wsl.reason.wsl_kernel_missing": "This computer needs the WSL2 kernel.",
  "permissions.wsl.reason.wsl_virtualization_unavailable":
    "Virtualization is turned off or unavailable on this computer, or blocked by system policy.",
  "permissions.wsl.reason.wsl_unresponsive":
    "WSL took too long to respond; the computer may be busy. Try again in a moment. What is already installed is kept.",
  "permissions.wsl.reason.wsl_unavailable":
    "Could not verify WSL status; it may not be installed or responding yet.",
  "permissions.wsl.reason.wsl_arch_unsupported":
    "Pi Bot has no managed distribution for this computer.",
  "permissions.wsl.reason.wsl_busy": "Another WSL operation is in progress. Try again shortly.",
  "permissions.wsl.reason.wsl_cancelled": "Isolation setup was cancelled.",
  "permissions.wsl.reason.wsl_confirmation_required": "Confirm this action first.",
  "permissions.wsl.reason.wsl_state_invalid":
    "Isolation settings could not be verified. Check again.",
  "permissions.wsl.reason.wsl_distribution_not_found":
    "This distribution could not be found. Choose another one.",
  "permissions.wsl.reason.wsl_distribution_v1": "Isolation requires a WSL2 distribution.",
  "permissions.wsl.reason.wsl_distribution_conflict":
    "The managed distribution’s name is already in use.",
  "permissions.wsl.reason.wsl_distribution_not_initialized":
    "This distribution needs setup. Select it again to verify it.",
  "permissions.wsl.reason.wsl_distribution_unsupported":
    "Pi Bot cannot install bubblewrap for this distribution.",
  "permissions.wsl.reason.wsl_download_failed":
    "The download failed. Check the connection and try again.",
  "permissions.wsl.reason.wsl_checksum_mismatch":
    "The downloaded file failed verification. Try again.",
  "permissions.wsl.reason.wsl_import_failed":
    "The distribution could not be imported. Check again.",
  "permissions.wsl.reason.wsl_initialize_failed":
    "Setup failed for this distribution. Select it again.",
  "permissions.wsl.reason.wsl_tools_failed":
    "The components it needs did not finish downloading, so isolation is still off. Check your connection and try again. What was already downloaded is kept.",
  "permissions.wsl.reason.wsl_unregister_failed":
    "The managed distribution could not be removed. Check again.",
  "permissions.wsl.reason.wsl_path_unsupported":
    "The data or working folder is on a drive WSL cannot use.",
  "permissions.wsl.reason.wsl_install_denied": "Administrator approval was cancelled.",
  "permissions.wsl.reason.wsl_install_failed": "Windows could not finish WSL setup. Check again.",
  "permissions.wsl.reason.wsl_restart_required": "Restart Windows first.",
  "permissions.wsl.reason.wsl_checks_failed": "This distribution failed isolation checks.",
  "permissions.wsl.nativeActive": "Windows sandbox is on",
  "permissions.wsl.nativeSummary":
    "Commands run inside a restricted Windows sandbox with writes limited to the working folder and network routed through the safety proxy.",
  "permissions.wsl.nativeDisable": "Turn off Windows sandbox",
  "permissions.wsl.nativeDisableNote":
    "Turning this off removes the sandbox account and network rules (one administrator confirmation) and returns to asking before each command.",
  "permissions.wsl.nativeOfferTitle": "WSL isn’t available here — use Windows native sandbox?",
  "permissions.wsl.nativeOfferBody":
    "Sets up a restricted local account (srt-sandbox) to contain commands and route network through the safety proxy. Takes one administrator confirmation (UAC), can be uninstalled anytime in Settings, and cuts down command prompts.",
  "permissions.wsl.nativeOfferAdvancedTitle": "Technical details",
  "permissions.wsl.nativeOfferAdvancedBody":
    "Setup creates a hidden restricted local account (srt-sandbox) and Windows Filtering Platform (WFP) egress rules scoped only to that account, leaving your normal browsing untouched. Your user profile stays closed; only the active working folder is granted.",
  "permissions.wsl.nativeEnable": "Turn on Windows sandbox",
  "permissions.wsl.nativeReinstall": "Reinstall Windows sandbox",
  "permissions.wsl.nativeReinstallNote":
    "The Windows sandbox setup on this computer is outdated and needs a one-time reinstall (one administrator confirmation).",
  "permissions.wsl.nativeSkip": "Not now",
  "permissions.wsl.nativeWorking": "Setting up Windows sandbox…",
  "permissions.wsl.nativeCardPrompt":
    "WSL isn’t available here. Turn on Windows native sandbox so sandboxed commands run automatically with fewer prompts.",
  "permissions.wsl.nativeCardAction": "Turn on Windows sandbox",
  "permissions.wsl.noSandboxChip": "Not isolated",
  "permissions.wsl.noSandboxTitle": "This computer can’t isolate commands",
  "permissions.wsl.noSandboxLead":
    "This computer can’t isolate commands. Pi Bot still works normally — it will just ask before running commands.",
  "permissions.wsl.noSandboxWaysTitle": "Three ways to get fewer prompts",
  "permissions.wsl.noSandboxWayTrust":
    "Trust a project folder: trust a Bot’s working folder in its permissions or on a prompt so routine commands inside it stop asking.",
  "permissions.wsl.noSandboxWayPreflight":
    "Approve once before a task: multi-step tasks list what they need up front so one click covers the task.",
  "permissions.wsl.noSandboxWayRepeat":
    "One-click relax on repeated prompts: when a task hits a third similar card, the card offers to relax prompts right there.",
  "permissions.wsl.whyTitle": "Why",
  "permissions.wsl.tryNativeAgain": "Try Windows native sandbox",
  "permissions.wsl.nativeReason.win_sandbox_platform_unsupported":
    "Windows native sandbox is not supported on this system.",
  "permissions.wsl.nativeReason.win_sandbox_binary_missing":
    "The Windows sandbox helper is missing. Reinstall Pi Bot.",
  "permissions.wsl.nativeReason.win_sandbox_runtime_missing":
    "The Microsoft Visual C++ Runtime is missing on this computer, so the Windows native sandbox cannot start yet. Install the Visual C++ Redistributable and check again, or continue with the options below.",
  "permissions.wsl.nativeReason.win_sandbox_not_installed":
    "Windows native sandbox is not installed yet.",
  "permissions.wsl.nativeReason.win_sandbox_reinstall_required":
    "The Windows sandbox version does not match and needs to be reinstalled.",
  "permissions.wsl.nativeReason.win_sandbox_seclogon_disabled":
    "The Windows Secondary Logon service is disabled, so the native sandbox cannot start.",
  "permissions.wsl.nativeReason.win_sandbox_wfp_inactive":
    "Network isolation rules are not active. Reinstall or try again.",
  "permissions.wsl.nativeReason.win_sandbox_uac_cancelled":
    "Administrator confirmation was cancelled. You can retry or skip for now.",
  "permissions.wsl.nativeReason.win_sandbox_uac_timeout":
    "Timed out waiting for administrator confirmation. You can retry or skip.",
  "permissions.wsl.nativeReason.win_sandbox_no_admin":
    "This Windows account does not have administrator rights to install the sandbox.",
  "permissions.wsl.nativeReason.win_sandbox_install_failed":
    "Windows sandbox setup did not finish. You can retry or continue without a sandbox.",
  "permissions.wsl.nativeReason.win_sandbox_uninstall_failed":
    "Could not finish uninstalling the sandbox. Try again.",
  "permissions.wsl.nativeReason.win_sandbox_in_use":
    "A sandboxed command is still running. Wait for it to finish and try again.",
  "permissions.wsl.nativeReason.win_sandbox_probe_failed":
    "Windows sandbox self-test failed; commands will ask before running.",
  "permissions.wsl.nativeReason.win_sandbox_stage_failed":
    "Windows sandbox helper verification failed (files may have been altered or locked); commands will ask before running.",
  "permissions.wsl.nativeReason.win_sandbox_busy":
    "Another sandbox change is already running. Please wait.",
  "permissions.wsl.nativeReason.win_sandbox_confirmation_required": "Confirm this action first.",
} as const;
