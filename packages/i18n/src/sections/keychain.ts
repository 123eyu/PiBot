export const keychainZh = {
  "keychain.error.title.darwin": "需要重新授权系统钥匙串",
  "keychain.error.body.darwin":
    "Pi Bot 现在读不到系统钥匙串，所以已保存的密钥暂时用不了（密钥本身还在，没有丢）。常见原因是系统弹窗里点了「拒绝」，或者刚更新完需要重新授权。点「重启 Pi Bot」，系统会再问一次，请选「始终允许」。",
  "keychain.error.short.darwin":
    "读不到 macOS 钥匙串（可能在系统弹窗里点了「拒绝」，或更新后要重新授权），密钥还在。重启 Pi Bot，系统会再问一次，请选「始终允许」。",
  "keychain.error.title.win32": "系统凭据存储暂不可用",
  "keychain.error.body.win32":
    "Pi Bot 暂时无法访问 Windows 系统凭据加密服务，无法读取或保存已加密的凭据。请点击「再试一次」；如果仍失败，请确认当前 Windows 账户已解锁，或完全退出 Pi Bot 后重新打开。",
  "keychain.error.short.win32":
    "Windows 系统凭据存储暂不可用。请点击重试；若仍失败，请完全退出 Pi Bot 后重新打开。",
  "keychain.error.title.linux": "系统密钥环暂不可用",
  "keychain.error.body.linux":
    "Pi Bot 暂时无法访问系统密钥环（如 GNOME Keyring 或 KWallet），无法读取或保存已加密的凭据。如果系统正在请你给新密钥环设密码或解锁，请先完成系统弹窗，然后点击「再试一次」。",
  "keychain.error.short.linux":
    "系统密钥环暂不可用。若系统正在请你设密码或解锁密钥环，完成后点「再试一次」即可。",
  "keychain.error.title.other": "系统安全凭据存储暂不可用",
  "keychain.error.body.other":
    "Pi Bot 暂时无法访问系统安全凭据存储（更新应用或锁屏后可能需要重新授权）。请点击「再试一次」，若系统弹出授权窗口请选择允许；若仍失败，请完全退出 Pi Bot 后重新打开。",
  "keychain.error.short.other":
    "系统安全凭据存储暂不可用。请点击重试并允许系统授权提示，或完全退出 Pi Bot 后重新打开。",
  "keychain.error.timeout.title.darwin": "等待系统钥匙串响应",
  "keychain.error.timeout.body.darwin":
    "系统可能正在弹出钥匙串授权窗口，请确认后选择「始终允许」，然后点击「再试一次」。",
  "keychain.error.timeout.short.darwin":
    "系统可能正在弹出钥匙串授权窗口，允许后点「再试一次」即可。",
  "keychain.error.timeout.title.win32": "等待系统凭据存储响应",
  "keychain.error.timeout.body.win32":
    "系统可能正在等待你确认凭据访问或解锁当前账户，完成后点击「再试一次」。",
  "keychain.error.timeout.short.win32": "系统凭据存储响应较慢，请确认系统提示后点「再试一次」。",
  "keychain.error.timeout.title.linux": "等待系统密钥环响应",
  "keychain.error.timeout.body.linux":
    "系统可能正在请你给密钥环设密码或解锁（请留意桌面弹出的系统窗口）。设好后点击「再试一次」即可，无需重启 Pi Bot。",
  "keychain.error.timeout.short.linux":
    "系统可能正在请你给密钥环设密码或解锁，设好后点「再试一次」即可。",
  "keychain.error.timeout.title.other": "等待系统凭据存储响应",
  "keychain.error.timeout.body.other":
    "系统可能正在请你为密钥环设密码或确认授权，完成后点击「再试一次」。",
  "keychain.error.timeout.short.other":
    "系统可能正在请你确认密钥环弹窗，完成后点「再试一次」即可。",
} as const;

export const keychainEn = {
  "keychain.error.title.darwin": "System Keychain permission needed",
  "keychain.error.body.darwin":
    "Pi Bot can't read the system Keychain right now, so your saved keys can't be used for the moment (they are still there, nothing is lost). Usually “Deny” was clicked in the system prompt, or the app was just updated and needs approval again. Click Restart Pi Bot—macOS will ask again; choose “Always Allow”.",
  "keychain.error.short.darwin":
    "Pi Bot can't read the macOS Keychain (“Deny” may have been clicked, or the app was just updated); your keys are still there. Restart Pi Bot and choose “Always Allow” when macOS asks again.",
  "keychain.error.title.win32": "Windows credential storage is unavailable",
  "keychain.error.body.win32":
    "Pi Bot cannot access Windows protected credential storage right now, so encrypted credentials cannot be read or saved. Click Try again. If it still fails, make sure your Windows session is unlocked, or quit Pi Bot completely and reopen it.",
  "keychain.error.short.win32":
    "Windows credential storage is unavailable. Click Try again; if it still fails, quit Pi Bot completely and reopen it.",
  "keychain.error.title.linux": "System keyring is unavailable",
  "keychain.error.body.linux":
    "Pi Bot cannot access the system keyring (such as GNOME Keyring or KWallet) right now, so encrypted credentials cannot be read or saved. If your system is asking you to set a password for a new keyring or unlock it, finish that prompt and click Try again.",
  "keychain.error.short.linux":
    "System keyring is unavailable. Finish any system prompt to set a keyring password or unlock it, then click Try again.",
  "keychain.error.title.other": "Protected credential storage is unavailable",
  "keychain.error.body.other":
    "Pi Bot cannot access the system’s protected credential storage right now (re-approval may be needed after an app update or screen lock). Click Try again and approve any system prompt that appears; if it still fails, quit Pi Bot completely and reopen it.",
  "keychain.error.short.other":
    "Protected credential storage is unavailable. Click Try again and approve any system prompt, or quit Pi Bot completely and reopen it.",
  "keychain.error.timeout.title.darwin": "Waiting for System Keychain",
  "keychain.error.timeout.body.darwin":
    "macOS may be showing a Keychain approval prompt. Choose “Always Allow” there, then click Try again.",
  "keychain.error.timeout.short.darwin":
    "macOS may be showing a Keychain prompt. Approve it, then click Try again.",
  "keychain.error.timeout.title.win32": "Waiting for Windows credential storage",
  "keychain.error.timeout.body.win32":
    "Windows may be waiting for a credential confirmation or an unlocked session. Finish that, then click Try again.",
  "keychain.error.timeout.short.win32":
    "Windows credential storage is taking a moment. Finish any prompt, then click Try again.",
  "keychain.error.timeout.title.linux": "Waiting for the system keyring",
  "keychain.error.timeout.body.linux":
    "Your system may be asking you to set a password for a new keyring or unlock it (check for a system prompt). Once done, click Retry—no need to restart Pi Bot.",
  "keychain.error.timeout.short.linux":
    "Your system may be asking you to set a keyring password or unlock it. Once done, click Try again.",
  "keychain.error.timeout.title.other": "Waiting for protected credential storage",
  "keychain.error.timeout.body.other":
    "Your system may be asking you to set a keyring password or approve access. Finish that prompt, then click Try again.",
  "keychain.error.timeout.short.other":
    "Your system may be showing a keyring prompt. Finish it, then click Try again.",
} as const;
