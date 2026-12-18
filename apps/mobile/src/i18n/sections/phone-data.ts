// Phone data the computer's Bots can read, and sharing into Pi Bot.
export const phoneDataZh = {
  phoneDataTitle: "电脑可读取的手机数据",
  phoneDataNotificationsGranted: "已获系统授权。Bot 只能读到当前显示在通知栏里的通知。",
  phoneDataNotificationsAsk:
    "打开时会请求安卓「通知使用权」；开关本身不等于已授权。只读当前显示在通知栏里的通知。",
  phoneDataCallsGranted: "已获系统授权。Bot 能读到通话的时间、时长和类型，不含号码或联系人。",
  phoneDataCallsAsk:
    "打开时会请求安卓「通话记录」权限；开关本身不等于已授权。只读时间、时长和类型，不含号码或联系人。",
  phoneDataContractPending:
    "可执行的操作范围尚未确定，暂不开放；系统授权或控制端开关都不会启用它。",
  phoneDataNotifications: "通知监听",
  phoneDataCalls: "通话记录",
  phoneDataAccessibility: "让 Bot 操作这台手机",
  phoneDataShizuku: "Shizuku",
  phoneDataAdapterMissing: "此设备或此版本不支持；系统授权或控制端开关不会启用它。",
  phoneDataEntryHint: "照片和视频、短信验证码；默认都关闭",
  phoneDataLead:
    "这里只设置电脑「{name}」对应的手机本地开关。读取还需控制端开启该能力并完成本次连接确认，以及手机系统授权。Pi Bot 退到后台后最多 30 秒就断开；每次读取都记在下面。",
  phoneDataMedia: "照片和视频",
  phoneDataMediaHint: "Bot 可列出拍摄时间、尺寸，查看缩小后的照片或视频封面；不含位置坐标。",
  phoneDataLimited: "只开放了你选的照片，Bot 只能看到这些。可以随时选择更多。",
  phoneDataDenied: "系统没有允许 Pi Bot 访问照片，请到系统设置中允许。",
  phoneDataSms: "短信验证码",
  phoneDataSmsHint:
    "收到验证码短信时，系统会先问你是否允许交出这一条；Bot 只拿到验证码和发件号码后四位。",
  phoneDataFallback: "读取最近验证码短信",
  phoneDataFallbackHint:
    "给没有 Google 服务的安卓手机用：需要读取短信权限，只看最近 10 分钟、只取验证码。默认关闭。",
  phoneDataFallbackUnavailable: "这个安装包不含读取短信权限（Google Play 版本）。",
  phoneDataFallbackDenied: "系统没有允许读取短信。",
  phoneDataRecent: "最近被读取",
  phoneDataRecentEmpty: "还没有被读取过",
  phoneDataLogMedia: "照片列表 · {count} 项",
  phoneDataLogMediaGet: "查看照片",
  phoneDataLogSms: "短信验证码",
  phoneDataLogCalls: "通话记录 · {count} 项",
  phoneDataLogNotifications: "通知 · {count} 项",
  phoneControlLog: "操作手机 · {count} 步",
  phoneControlOperatingBanner: "Bot 正在操作手机",
  phoneControlStopButton: "停止",
  phoneControlStoppedBanner: "已停止 Bot 操作手机",
  phoneControlPausedBanner: "已暂停，你可以先用手机",
  phoneControlContinue: "继续",
  phoneControlSwitchFirst: "先在 Pi Bot 里打开「让 Bot 操作这台手机」，再来开这个开关",
  phoneControlCaptureTitle: "Pi Bot 截屏授权已开启",
  phoneControlCaptureBody: "用于 Bot 操作手机时在审批卡上附截图。点「停止」可立即收回。",
  phoneControlIosUnsupported:
    "iPhone 不允许 App 操作其他 App，因此暂不支持经 Pi Bot 手机 App 操作；电脑上装有手机连接工具时，可以通过电脑操作 iPhone。",
  phoneControlAccessibilityHint:
    "打开后允许已配对电脑上的 Bot 查看屏幕并点按、输入、滑动或打开 App（仍需在电脑端允许）。银行、钱包和密码类 App 会在手机端拦截，触摸屏幕会先暂停，点「停止」就结束。",
  phoneControlAccessibilityGranted:
    "已开启安卓无障碍服务；Bot 不操作时它不做任何事。Bot 操作时会显示顶部浮条，你碰屏幕它就暂停，点「继续」再接着做，点「停止」就结束。所有电脑的这个开关都关闭后，无障碍服务也会一并停用。",
  phoneControlAccessibilityNeeded:
    "本地开关已打开，但安卓「无障碍」里尚未开启 Pi Bot。请点击下方按钮前往系统无障碍设置开启。",
  phoneControlOpenAccessibility: "前往无障碍设置",
  phoneDataSettingsFailed: "没能打开系统设置，请自己到手机的「设置」里找",
  phoneControlRestrictedLink: "打不开、被系统拦住了？查看解除步骤 ›",
  phoneControlRestrictedTitle: "无障碍打不开？两步解除",
  phoneControlRestrictedLead:
    "安卓 13+ 会先锁住安装包应用的无障碍开关，提示「受限制的设置」或「系统已拒绝」，只需放行一次。菜单里没有下面这一项时，先去「无障碍」点一次 Pi Bot，再回来。",
  phoneControlRestrictedStep1:
    "点下方打开「应用信息」，再点右上角 ⋮（或页面底部）→「允许受限制的设置」，三星上叫「允许限制性设置」",
  phoneControlRestrictedStep2:
    "回到「无障碍」重新打开 Pi Bot；三星在「辅助功能」→「已安装的应用程序」里",
  phoneControlRestrictedAppInfo: "打开应用信息",
  phoneControlRestrictedAccessibility: "再去无障碍",
  phoneControlRestrictedLastTitle: "还差最后一步：打开无障碍",
  phoneControlRestrictedStep1Done: "已去过「应用信息」",
  phoneControlRestrictedLastStep:
    "在「无障碍」里找到 Pi Bot 并打开；三星在「辅助功能」→「已安装的应用程序」里",
  phoneControlRestrictedOpenPiBot: "去无障碍打开 Pi Bot",
  phoneControlRestrictedAppInfoAgain: "再看应用信息",
  phoneControlRestrictedDone: "已完成",
  phoneControlScreenshotLater: "开启无障碍后会自动支持截屏，不用再单独允许录屏。",
  phoneControlScreenshotHint:
    "截屏授权（可选）：默认关闭，不附截图时 Bot 仍可读取无障碍元素树。开启后会弹出系统截屏确认，用于审批卡显示当前屏幕。",
  phoneControlScreenshotAuto:
    "审批卡和读屏会自动通过无障碍截屏（无需再弹系统录屏确认）；银行、密码等安全窗口仍保持空白。",
  phoneControlScreenshotGranted: "已开启截屏授权（仅用于审批卡和读屏）；可随时收回。",
  phoneControlScreenshotAllow: "授权截屏",
  phoneControlScreenshotRevoke: "停止截屏",
  phoneDataLogRefused: "未提供",
  phoneDataSaveFailed: "没有保存，请重试",
  phoneDataNoComputer: "先配对一台电脑",
  pushNeedsAppleAccount:
    "iPhone 后台推送需要付费的 Apple 开发者账号（这个版本未开启）；打开 App 时照常提醒",
  shareTitle: "分享到 Pi Bot",
  shareTo: "发送到",
  shareNote: "加一句话（可选）",
  shareSend: "发送",
  shareFiles: "{count} 个文件",
  shareSkipped:
    "{count} 个文件不支持或超过大小上限，已跳过（支持图片、PDF、Office 和文本，单个不超过 20 MB）",
  shareQueued: "已放进发件箱，电脑上线后发出",
  shareSent: "已发送",
  shareNoTopic: "先在联网时打开一次这个对话",
  shareEmpty: "没有可以发送的内容",
  sharePreparing: "正在准备…",
  shareFailed: "没有发出，请重试",
  shareNoChats: "还没有对话",
};
export const phoneDataEn: Record<keyof typeof phoneDataZh, string> = {
  phoneDataTitle: "Phone data this computer can read",
  phoneDataNotificationsGranted:
    "Android access granted. Bots can read only the notifications currently shown.",
  phoneDataNotificationsAsk:
    "Turning this on asks Android for notification access; the switch alone is not a grant. Only notifications currently shown are read.",
  phoneDataCallsGranted:
    "Android access granted. Bots can read the time, length and type of calls, without numbers or contacts.",
  phoneDataCallsAsk:
    "Turning this on asks Android for call log access; the switch alone is not a grant. Only time, length and type are read, without numbers or contacts.",
  phoneDataContractPending:
    "Not available yet: the allowed operations are still being defined. Neither an OS permission nor a control endpoint switch enables it.",
  phoneDataNotifications: "Notifications",
  phoneDataCalls: "Call history",
  phoneDataAccessibility: "Let Bots operate this phone",
  phoneDataShizuku: "Shizuku",
  phoneDataAdapterMissing:
    "Not supported on this device or build; an OS permission or a control endpoint switch will not enable it.",
  phoneDataEntryHint: "Photos and videos, SMS codes; all off by default",
  phoneDataLead:
    "These are local phone switches for “{name}”. Reading also requires the capability to be enabled on the control endpoint, confirmed for this connection, and permitted by the phone system. The link ends within 30 seconds of the app leaving the screen. Every read is listed below.",
  phoneDataMedia: "Photos and videos",
  phoneDataMediaHint:
    "Bots can list when and how large items are, and view a downscaled photo or video cover. Never location coordinates.",
  phoneDataLimited:
    "Only the photos you picked are shared; Bots see just those. You can add more any time.",
  phoneDataDenied: "Pi Bot is not allowed to access photos. Allow it in system Settings.",
  phoneDataSms: "SMS verification codes",
  phoneDataSmsHint:
    "When a code message arrives, the system asks whether to hand over that one message; Bots get only the code and the sender's last four digits.",
  phoneDataFallback: "Read recent code messages",
  phoneDataFallbackHint:
    "For Android phones without Google services: needs the SMS permission, reads only the last 10 minutes and only the code. Off by default.",
  phoneDataFallbackUnavailable: "This build has no SMS permission (Google Play version).",
  phoneDataFallbackDenied: "The system did not allow reading SMS.",
  phoneDataRecent: "Recently read",
  phoneDataRecentEmpty: "Nothing read yet",
  phoneDataLogMedia: "Photo list · {count} items",
  phoneDataLogMediaGet: "Viewed a photo",
  phoneDataLogSms: "SMS code",
  phoneDataLogCalls: "Call history · {count} items",
  phoneDataLogNotifications: "Notifications · {count} items",
  phoneControlLog: "Phone control · {count} steps",
  phoneControlOperatingBanner: "Bot is operating this phone",
  phoneControlStopButton: "Stop",
  phoneControlStoppedBanner: "Bots stopped on this phone",
  phoneControlPausedBanner: "Paused while you use the phone",
  phoneControlContinue: "Continue",
  phoneControlSwitchFirst:
    "First turn on “Let Bots operate this phone” in Pi Bot, then come back to this switch",
  phoneControlCaptureTitle: "Pi Bot screen capture active",
  phoneControlCaptureBody: "Optional screenshots for approval cards. Tap Stop to revoke.",
  phoneControlIosUnsupported:
    "iPhone does not let apps control other apps, so operating this phone through the Pi Bot app is unsupported. A phone connection tool on your computer can operate the iPhone screen when installed.",
  phoneControlAccessibilityHint:
    "When on (and also enabled on your computer), Bots can read the screen and tap, type, swipe and open apps. Banking, wallet and password apps are blocked on the phone; touching the screen pauses a Bot, and Stop ends it.",
  phoneControlAccessibilityGranted:
    "Android Accessibility is active; it does nothing while no Bot is operating. A banner with Stop stays visible while a Bot operates this phone, touching the screen pauses it until you tap Continue, and Stop ends it. Once this switch is off for every computer, the Accessibility service is turned off too.",
  phoneControlAccessibilityNeeded:
    "This switch is on, but Pi Bot is not enabled in Android Accessibility settings yet. Open Accessibility settings below to turn it on.",
  phoneControlOpenAccessibility: "Open Accessibility settings",
  phoneDataSettingsFailed: "Couldn't open the system page. Find it in your phone's Settings",
  phoneControlRestrictedLink: "Blocked by the system? See how to unlock ›",
  phoneControlRestrictedTitle: "Can't turn on Accessibility?",
  phoneControlRestrictedLead:
    "Android 13+ blocks Accessibility for apps installed from a file until you allow it once. The phone may say “Restricted setting” or that access was denied. If the menu item below isn't there, tap Pi Bot in Accessibility once, then come back.",
  phoneControlRestrictedStep1:
    "Open App info below, then tap ⋮ (top right, or bottom) → “Allow restricted settings”",
  phoneControlRestrictedStep2:
    "Return to Accessibility and enable Pi Bot (on Samsung: under Installed apps)",
  phoneControlRestrictedAppInfo: "Open App info",
  phoneControlRestrictedAccessibility: "Accessibility",
  phoneControlRestrictedLastTitle: "One last step: enable Accessibility",
  phoneControlRestrictedStep1Done: "Visited App info",
  phoneControlRestrictedLastStep:
    "Turn Pi Bot on in Accessibility (on Samsung: under Installed apps)",
  phoneControlRestrictedOpenPiBot: "Open Accessibility settings",
  phoneControlRestrictedAppInfoAgain: "App info",
  phoneControlRestrictedDone: "Done",
  phoneControlScreenshotLater:
    "Screenshots work automatically once Accessibility is on. No screen-recording prompt is needed.",
  phoneControlScreenshotHint:
    "Optional screen capture: off by default (Bots still read the accessibility tree without screenshots). Allowing it opens Android's screen capture prompt so approval cards can show the screen.",
  phoneControlScreenshotAuto:
    "Screenshots for approval cards and screen reads work automatically through Accessibility without screen-recording prompts. Banking, password and secure windows stay blank.",
  phoneControlScreenshotGranted:
    "Screen capture consent is active for screenshots and approval cards. You can revoke it any time.",
  phoneControlScreenshotAllow: "Allow screenshots",
  phoneControlScreenshotRevoke: "Stop screen capture",
  phoneDataLogRefused: "Not provided",
  phoneDataSaveFailed: "Not saved. Try again",
  phoneDataNoComputer: "Pair a computer first",
  pushNeedsAppleAccount:
    "iPhone background push needs a paid Apple developer account (off in this build). Alerts still show while the app is open",
  shareTitle: "Share to Pi Bot",
  shareTo: "Send to",
  shareNote: "Add a note (optional)",
  shareSend: "Send",
  shareFiles: "{count} files",
  shareSkipped:
    "Skipped {count} files that are unsupported or too large (images, PDF, Office and text up to 20 MB each)",
  shareQueued: "In the outbox; sent when the computer is online",
  shareSent: "Sent",
  shareNoTopic: "Open this chat once while online first",
  shareEmpty: "Nothing to send",
  sharePreparing: "Preparing…",
  shareFailed: "Not sent. Try again",
  shareNoChats: "No chats yet",
};
