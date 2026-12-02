export const keychainZh = {
  "keychain.error.title.darwin": "需要重新授权系统钥匙串",
  "keychain.error.body.darwin":
    "更新 Pi Bot 后，macOS 会要求重新确认钥匙串权限，因此暂时无法读取或保存已加密的凭据。请点击「重试」；系统弹出钥匙串授权窗口时，请选择「始终允许」。如果未弹出窗口或重试仍失败，请完全退出 Pi Bot 后重新打开。",
  "keychain.error.short.darwin":
    "需要重新授权 macOS 钥匙串（更新应用后常见）。请点击重试，并在系统弹窗中选择「始终允许」；若未弹出，请完全退出 Pi Bot 后重新打开。",
  "keychain.error.title.win32": "系统凭据存储暂不可用",
  "keychain.error.body.win32":
    "Pi Bot 暂时无法访问 Windows 系统凭据加密服务，无法读取或保存已加密的凭据。请点击「重试」；如果仍失败，请确认当前 Windows 账户已解锁，或完全退出 Pi Bot 后重新打开。",
  "keychain.error.short.win32":
    "Windows 系统凭据存储暂不可用。请点击重试；若仍失败，请完全退出 Pi Bot 后重新打开。",
  "keychain.error.title.linux": "系统密钥环暂不可用",
  "keychain.error.body.linux":
    "Pi Bot 暂时无法访问系统密钥环（如 GNOME Keyring 或 KWallet），无法读取或保存已加密的凭据。请先解锁桌面密钥环，然后点击「重试」（如果系统弹出解锁窗口，请允许访问）。",
  "keychain.error.short.linux":
    "系统密钥环暂不可用。请解锁桌面密钥环（如 GNOME Keyring 或 KWallet）后重试。",
  "keychain.error.title.other": "系统安全凭据存储暂不可用",
  "keychain.error.body.other":
    "Pi Bot 暂时无法访问系统安全凭据存储（更新应用或锁屏后可能需要重新授权）。请点击「重试」，若系统弹出授权窗口请选择允许；若仍失败，请完全退出 Pi Bot 后重新打开。",
  "keychain.error.short.other":
    "系统安全凭据存储暂不可用。请点击重试并允许系统授权提示，或完全退出 Pi Bot 后重新打开。",
} as const;

export const keychainEn = {
  "keychain.error.title.darwin": "System Keychain permission needed",
  "keychain.error.body.darwin":
    "After updating Pi Bot, macOS asks you to re-approve Keychain access, so encrypted credentials cannot be read or saved right now. Click Retry—when the system Keychain prompt appears, choose “Always Allow”. If no prompt appears or retrying still fails, quit Pi Bot completely and reopen it.",
  "keychain.error.short.darwin":
    "macOS Keychain permission needs to be re-granted (common after updating). Click Retry and choose “Always Allow” in the system prompt; if none appears, quit Pi Bot completely and reopen it.",
  "keychain.error.title.win32": "Windows credential storage is unavailable",
  "keychain.error.body.win32":
    "Pi Bot cannot access Windows protected credential storage right now, so encrypted credentials cannot be read or saved. Click Retry. If it still fails, make sure your Windows session is unlocked, or quit Pi Bot completely and reopen it.",
  "keychain.error.short.win32":
    "Windows credential storage is unavailable. Click Retry; if it still fails, quit Pi Bot completely and reopen it.",
  "keychain.error.title.linux": "System keyring is unavailable",
  "keychain.error.body.linux":
    "Pi Bot cannot access the system keyring (such as GNOME Keyring or KWallet) right now, so encrypted credentials cannot be read or saved. Unlock your desktop keyring and click Retry (approve the system unlock prompt if one appears).",
  "keychain.error.short.linux":
    "System keyring is unavailable. Unlock your desktop keyring (such as GNOME Keyring or KWallet) and retry.",
  "keychain.error.title.other": "Protected credential storage is unavailable",
  "keychain.error.body.other":
    "Pi Bot cannot access the system’s protected credential storage right now (re-approval may be needed after an app update or screen lock). Click Retry and approve any system prompt that appears; if it still fails, quit Pi Bot completely and reopen it.",
  "keychain.error.short.other":
    "Protected credential storage is unavailable. Click Retry and approve any system prompt, or quit Pi Bot completely and reopen it.",
} as const;
