// "come help for a moment" card (chat, inbox) and the step it waits on.
// Sentences are per platform: macOS names System Settings / the Dock / desktops, Windows
// Settings / the taskbar / virtual desktops, Linux only "open / restore the window".
export const computerHandoffZh = {
  "computerHandoff.title": "需要你来一下",
  "computerHandoff.titleBot": "{name} 需要你来一下",
  "computerHandoff.waiting": "{name} 在等你",
  "computerHandoff.waitingTimer": "等你 · {time}",
  "computerHandoff.continue": "好了，继续",
  "computerHandoff.bringContinue": "拉到前面并继续",
  "computerHandoff.decline": "不用了",
  "computerHandoff.openSettings": "打开设置",
  "computerHandoff.openChat": "打开对话",
  "computerHandoff.more": "更多",
  "computerHandoff.expiresMinutes": "{minutes} 分钟内没处理，这一步先跳过。",
  "computerHandoff.expiresHours": "{hours} 小时内没处理，这一步先跳过。",
  "computerHandoff.subtitle.accessibility.darwin": "macOS 没给 Pi Bot 辅助功能权限",
  "computerHandoff.subtitle.accessibility.win32": "Windows 没让 Pi Bot 操作电脑",
  "computerHandoff.subtitle.accessibility.linux": "系统没让 Pi Bot 使用辅助功能",
  "computerHandoff.subtitle.screen_recording.darwin": "macOS 没给 Pi Bot 屏幕录制权限",
  "computerHandoff.subtitle.screen_recording.win32": "Windows 没让 Pi Bot 截取屏幕",
  "computerHandoff.subtitle.screen_recording.linux": "系统没让 Pi Bot 截取屏幕",
  "computerHandoff.subtitle.screen_recording_not_effective.darwin": "macOS 屏幕录制权限未生效",
  "computerHandoff.step.open": "点「打开设置」，会直接打开对应页面",
  "computerHandoff.step.enable": "把「Pi Bot」打开",
  "computerHandoff.step.continue": "回来点「好了，继续」",
  "computerHandoff.islandTitle.window_minimized": "「{app}」被最小化了，{name} 看不到它",
  "computerHandoff.islandBody.window_minimized":
    "拉到前面就能继续；不想让它用「{app}」，就点「不用了」。",
  "computerHandoff.islandTitle.window_other_space": "「{app}」在另一个桌面，{name} 看不到它",
  "computerHandoff.islandBody.window_other_space":
    "拉到前面就能继续；不想让它用「{app}」，就点「不用了」。",
  "computerHandoff.islandTitle.window_covered": "「{app}」被挡住了，{name} 看不到它",
  "computerHandoff.islandBody.window_covered":
    "拉到前面就能继续；不想让它用「{app}」，就点「不用了」。",
  "computerHandoff.islandTitle.open_window": "「{app}」没有打开的窗口",
  "computerHandoff.islandBody.open_window": "打开一个窗口后点「好了，继续」。",
  "computerHandoff.islandTitle.window_other": "{name} 找不到「{app}」的窗口",
  "computerHandoff.islandBody.window_other":
    "拉到前面或打开窗口后点「好了，继续」；不想继续就点「不用了」。",
  "computerHandoff.islandTitle.retry_limit": "{name} 在「{app}」里卡住了",
  "computerHandoff.islandBody.retry_limit": "帮忙看一下屏幕，处理好后点「好了，继续」。",
  "computerHandoff.islandTitle.user_step": "「{app}」需要你处理一下",
  "computerHandoff.islandBody.user_step": "处理好后，{name} 会自动继续。",
  "computerHandoff.userStep.titleReason": "「{app}」需要你：{reason}",
  "computerHandoff.userStep.do.phone": "请在手机上确认",
  "computerHandoff.userStep.do.login": "请在「{app}」里登录",
  "computerHandoff.userStep.do.code": "请在「{app}」里输入验证码",
  "computerHandoff.userStep.do.captcha": "请在「{app}」里完成验证",
  "computerHandoff.userStep.do.permission": "请在弹出的窗口里处理",
  "computerHandoff.userStep.do.other": "请在「{app}」里处理好",
  "computerHandoff.userStep.next": "处理好后，{name} 会接着{next}",
  "computerHandoff.userStep.nextAuto": "处理好后，{name} 会自动继续",
  "computerHandoff.say.user_step": "{name} 在等你处理「{app}」里的一步，处理好后会自动继续。",
  "computerHandoff.notifyTitle": "{name} 需要你来一下",
  "computerHandoff.runWaiting": "等你操作",
  "computerHandoff.inboxTab": "需要你操作",
  "computerHandoff.closed": "这张卡片已经处理过或已失效。",
  "computerHandoff.failed": "没有发出去，请再试一次。",
  "computerHandoff.settingsFailed": "没能打开系统设置，请手动打开。",
  "computerHandoff.result.continued": "你处理好了 · 已继续",
  "computerHandoff.result.declined": "你选择不处理",
  "computerHandoff.result.timeout": "超时，没有处理",
  "computerHandoff.result.cancelled": "运行已停止，这张卡片已取消",
  "computerHandoff.say.accessibility.darwin":
    "请在系统设置 › 隐私与安全性 › 辅助功能里打开 Pi Bot。如果它已经是打开的（更新后系统可能还记着旧版的授权），请选中 Pi Bot 点「−」移除，再点「+」加回来。",
  "computerHandoff.say.accessibility.win32": "请在设置 › 隐私和安全性里允许 Pi Bot 操作电脑。",
  "computerHandoff.say.accessibility.linux": "请在系统设置里允许 Pi Bot 使用辅助功能。",
  "computerHandoff.say.screen_recording.darwin":
    "请在系统设置 › 隐私与安全性 › 屏幕录制里打开 Pi Bot。如果它已经是打开的（更新后系统可能还记着旧版的授权），请选中 Pi Bot 点「−」移除，再点「+」加回来，然后重新打开 Pi Bot。",
  "computerHandoff.say.screen_recording.win32": "请在设置 › 隐私和安全性里允许 Pi Bot 截取屏幕。",
  "computerHandoff.say.screen_recording.linux": "请在系统设置里允许 Pi Bot 截取屏幕。",
  "computerHandoff.say.screen_recording_not_effective.darwin":
    "屏幕录制权限看起来没生效（更新后系统可能还记着旧版的授权）：请在系统设置 › 隐私与安全性 › 屏幕录制里选中 Pi Bot，点「−」移除，再点「+」加回来，然后完全退出并重新打开 Pi Bot。",
  "computerHandoff.say.open_window": "请打开「{app}」的一个窗口。",
  "computerHandoff.say.window_minimized.darwin": "请把「{app}」的窗口从程序坞里恢复出来。",
  "computerHandoff.say.window_minimized.win32": "请把「{app}」的窗口从任务栏里恢复出来。",
  "computerHandoff.say.window_minimized.linux": "请恢复「{app}」的窗口。",
  "computerHandoff.say.window_other_space.darwin":
    "「{app}」的窗口在另一个桌面，或被全屏应用挡住了。请切换到那个桌面，或先退出全屏。",
  "computerHandoff.say.window_other_space.win32": "请把「{app}」的窗口移到你现在用的这个虚拟桌面。",
  "computerHandoff.say.window_other_space.linux": "请恢复「{app}」的窗口。",
  "computerHandoff.say.window_covered": "「{app}」的窗口被其他窗口挡住了，请把它露出来一部分。",
  "computerHandoff.say.window_other.darwin":
    "请确认「{app}」的窗口开着、在这个桌面上、没有最小化。",
  "computerHandoff.say.window_other.win32":
    "请确认「{app}」的窗口开着、在这个虚拟桌面上、没有最小化。",
  "computerHandoff.say.window_other.linux": "请打开或恢复「{app}」的窗口。",
  "computerHandoff.say.retry_limit":
    "{name} 在「{app}」上的「{step}」一直没成功，请看一下屏幕，处理好后点继续。",
  "computerUse.stepHandoff.waiting": "等你操作",
  "computerUse.stepHandoff.continuedDone": "你处理后继续 · 成功",
  "computerUse.stepHandoff.continuedError": "你处理后继续 · 失败",
  "computerUse.stepHandoff.notHandled": "你没有处理",
  "audit.computerHandoff.shown": "请你来处理操作电脑的一步",
  "audit.computerHandoff.continued": "你处理后让 Bot 继续了操作电脑的一步",
  "audit.computerHandoff.declined": "你选择不处理操作电脑的一步",
  "audit.computerHandoff.timeout": "操作电脑的一步等你处理超时",
  "audit.computerHandoff.cancelled": "等你处理的操作电脑步骤已取消",
} as const;

export const computerHandoffEn: Record<keyof typeof computerHandoffZh, string> = {
  "computerHandoff.title": "I need you for a moment",
  "computerHandoff.titleBot": "{name} needs you for a moment",
  "computerHandoff.waiting": "{name} is waiting for you",
  "computerHandoff.waitingTimer": "Waiting · {time}",
  "computerHandoff.continue": "Done, continue",
  "computerHandoff.bringContinue": "Bring to front and continue",
  "computerHandoff.decline": "No thanks",
  "computerHandoff.openSettings": "Open settings",
  "computerHandoff.openChat": "Open chat",
  "computerHandoff.more": "More",
  "computerHandoff.expiresMinutes":
    "If unhandled within {minutes} minutes, this step will be skipped.",
  "computerHandoff.expiresHours": "If unhandled within {hours} hours, this step will be skipped.",
  "computerHandoff.subtitle.accessibility.darwin":
    "macOS hasn't granted Pi Bot Accessibility access",
  "computerHandoff.subtitle.accessibility.win32": "Windows hasn't allowed Pi Bot computer access",
  "computerHandoff.subtitle.accessibility.linux": "Your system hasn't allowed Accessibility access",
  "computerHandoff.subtitle.screen_recording.darwin":
    "macOS hasn't granted Pi Bot Screen Recording access",
  "computerHandoff.subtitle.screen_recording.win32": "Windows hasn't allowed Pi Bot screen capture",
  "computerHandoff.subtitle.screen_recording.linux": "Your system hasn't allowed screen capture",
  "computerHandoff.subtitle.screen_recording_not_effective.darwin":
    "macOS Screen Recording permission isn't taking effect",
  "computerHandoff.step.open": "Click “Open settings” to jump to the right page",
  "computerHandoff.step.enable": "Turn on “Pi Bot”",
  "computerHandoff.step.continue": "Come back and click “Done, continue”",
  "computerHandoff.islandTitle.window_minimized": "“{app}” is minimized, so {name} can't see it",
  "computerHandoff.islandBody.window_minimized":
    "Bring it to the front to continue, or choose No thanks to skip “{app}”.",
  "computerHandoff.islandTitle.window_other_space":
    "“{app}” is on another desktop, so {name} can't see it",
  "computerHandoff.islandBody.window_other_space":
    "Bring it to the front to continue, or choose No thanks to skip “{app}”.",
  "computerHandoff.islandTitle.window_covered": "“{app}” is covered, so {name} can't see it",
  "computerHandoff.islandBody.window_covered":
    "Bring it to the front to continue, or choose No thanks to skip “{app}”.",
  "computerHandoff.islandTitle.open_window": "“{app}” has no open window",
  "computerHandoff.islandBody.open_window": "Open a window, then choose Done, continue.",
  "computerHandoff.islandTitle.window_other": "{name} can't find the “{app}” window",
  "computerHandoff.islandBody.window_other":
    "Bring it forward or open a window, then choose Done, continue.",
  "computerHandoff.islandTitle.retry_limit": "{name} is stuck in “{app}”",
  "computerHandoff.islandBody.retry_limit":
    "Take a quick look on screen, then choose Done, continue.",
  "computerHandoff.islandTitle.user_step": "“{app}” needs you for a moment",
  "computerHandoff.islandBody.user_step": "{name} continues by itself once it’s done.",
  "computerHandoff.userStep.titleReason": "“{app}” needs you: {reason}",
  "computerHandoff.userStep.do.phone": "Confirm it on your phone",
  "computerHandoff.userStep.do.login": "Sign in to “{app}”",
  "computerHandoff.userStep.do.code": "Enter the verification code in “{app}”",
  "computerHandoff.userStep.do.captcha": "Complete the check in “{app}”",
  "computerHandoff.userStep.do.permission": "Answer the window that popped up",
  "computerHandoff.userStep.do.other": "Take care of it in “{app}”",
  "computerHandoff.userStep.next": "Then {name} will {next}",
  "computerHandoff.userStep.nextAuto": "Then {name} continues by itself",
  "computerHandoff.say.user_step":
    "{name} is waiting for you to finish a step in “{app}”, and continues by itself once it’s done.",
  "computerHandoff.notifyTitle": "{name} needs you for a moment",
  "computerHandoff.runWaiting": "Waiting for you",
  "computerHandoff.inboxTab": "Action needed",
  "computerHandoff.closed": "This card was already answered or is no longer valid.",
  "computerHandoff.failed": "That didn't go through. Please try again.",
  "computerHandoff.settingsFailed": "Couldn't open System Settings. Please open it yourself.",
  "computerHandoff.result.continued": "You handled it · continued",
  "computerHandoff.result.declined": "You chose not to handle it",
  "computerHandoff.result.timeout": "Timed out, not handled",
  "computerHandoff.result.cancelled": "The run stopped, so this card was cancelled",
  "computerHandoff.say.accessibility.darwin":
    "Please turn on Pi Bot in System Settings › Privacy & Security › Accessibility. If it's already on (after an update, macOS may still remember the old version's permission), select Pi Bot, click − to remove it, then click + to add it back.",
  "computerHandoff.say.accessibility.win32":
    "Please allow Pi Bot to operate the computer in Settings › Privacy & security.",
  "computerHandoff.say.accessibility.linux":
    "Please allow Pi Bot to use accessibility in your system settings.",
  "computerHandoff.say.screen_recording.darwin":
    "Please turn on Pi Bot in System Settings › Privacy & Security › Screen Recording. If it's already on (after an update, macOS may still remember the old version's permission), select Pi Bot, click − to remove it, click + to add it back, then reopen Pi Bot.",
  "computerHandoff.say.screen_recording.win32":
    "Please allow Pi Bot to capture the screen in Settings › Privacy & security.",
  "computerHandoff.say.screen_recording.linux":
    "Please allow Pi Bot to capture the screen in your system settings.",
  "computerHandoff.say.screen_recording_not_effective.darwin":
    "Screen Recording doesn't seem to be in effect (after an update, macOS may still remember the old version's permission): in System Settings › Privacy & Security › Screen Recording, select Pi Bot, click − to remove it, click + to add it back, then quit Pi Bot completely and reopen it.",
  "computerHandoff.say.open_window": "Please open a window of “{app}”.",
  "computerHandoff.say.window_minimized.darwin": "Please restore the “{app}” window from the Dock.",
  "computerHandoff.say.window_minimized.win32":
    "Please restore the “{app}” window from the taskbar.",
  "computerHandoff.say.window_minimized.linux": "Please restore the “{app}” window.",
  "computerHandoff.say.window_other_space.darwin":
    "The “{app}” window is on another desktop or behind a full-screen app. Please switch to that desktop, or exit full screen.",
  "computerHandoff.say.window_other_space.win32":
    "Please move the “{app}” window to the virtual desktop you're using now.",
  "computerHandoff.say.window_other_space.linux": "Please restore the “{app}” window.",
  "computerHandoff.say.window_covered":
    "The “{app}” window is covered by other windows. Please uncover part of it.",
  "computerHandoff.say.window_other.darwin":
    "Please make sure the “{app}” window is open, on this desktop and not minimized.",
  "computerHandoff.say.window_other.win32":
    "Please make sure the “{app}” window is open, on this virtual desktop and not minimized.",
  "computerHandoff.say.window_other.linux": "Please open or restore the “{app}” window.",
  "computerHandoff.say.retry_limit":
    "{name} keeps failing at “{step}” in “{app}”. Please take a look at the screen and continue once it's sorted.",
  "computerUse.stepHandoff.waiting": "Waiting for you",
  "computerUse.stepHandoff.continuedDone": "Continued after you · done",
  "computerUse.stepHandoff.continuedError": "Continued after you · failed",
  "computerUse.stepHandoff.notHandled": "Not handled",
  "audit.computerHandoff.shown": "Asked you to help with a computer step",
  "audit.computerHandoff.continued": "You handled a computer step and let the Bot continue",
  "audit.computerHandoff.declined": "You chose not to handle a computer step",
  "audit.computerHandoff.timeout": "A computer step waiting for you timed out",
  "audit.computerHandoff.cancelled": "A computer step waiting for you was cancelled",
};
