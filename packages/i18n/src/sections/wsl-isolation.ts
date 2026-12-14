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
    "从 {origin} 下载 Alpine {version}（约 {size} MB），校验后放进 Pi Bot 专用的发行版，并安装 bubblewrap。",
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
  "permissions.wsl.checkAgain": "重新检测",
  "permissions.wsl.current": "当前发行版",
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
  "permissions.wsl.reason.wsl_arch_unsupported": "Pi Bot 没有适合此电脑的发行版。",
  "permissions.wsl.reason.wsl_busy": "另一项 WSL 操作正在进行，请稍后重试。",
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
  "permissions.wsl.reason.wsl_unregister_failed": "没能移除专用发行版，请重新检测。",
  "permissions.wsl.reason.wsl_path_unsupported": "数据目录或工作文件夹不在 WSL 可用的本地盘上。",
  "permissions.wsl.reason.wsl_install_denied": "Windows 管理员确认已取消。",
  "permissions.wsl.reason.wsl_install_failed": "Windows 没能完成 WSL 设置，请重新检测。",
  "permissions.wsl.reason.wsl_restart_required": "请先重启 Windows。",
  "permissions.wsl.reason.wsl_checks_failed": "这个发行版未通过隔离实测。",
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
    "Download Alpine {version} (about {size} MB) from {origin}. Pi Bot verifies it, imports a dedicated distribution, and installs bubblewrap.",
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
  "permissions.wsl.checkAgain": "Check again",
  "permissions.wsl.current": "Current distribution",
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
  "permissions.wsl.reason.wsl_unavailable":
    "Could not verify WSL status; it may not be installed or responding yet.",
  "permissions.wsl.reason.wsl_arch_unsupported":
    "Pi Bot has no managed distribution for this computer.",
  "permissions.wsl.reason.wsl_busy": "Another WSL operation is in progress. Try again shortly.",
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
  "permissions.wsl.reason.wsl_unregister_failed":
    "The managed distribution could not be removed. Check again.",
  "permissions.wsl.reason.wsl_path_unsupported":
    "The data or working folder is on a drive WSL cannot use.",
  "permissions.wsl.reason.wsl_install_denied": "Administrator approval was cancelled.",
  "permissions.wsl.reason.wsl_install_failed": "Windows could not finish WSL setup. Check again.",
  "permissions.wsl.reason.wsl_restart_required": "Restart Windows first.",
  "permissions.wsl.reason.wsl_checks_failed": "This distribution failed isolation checks.",
} as const;
