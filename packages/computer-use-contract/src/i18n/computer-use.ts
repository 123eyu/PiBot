// Operating the computer (grant card, steps, records, settings, profile, routine preauth).
export const computerUseZh = {
  "activity.kind.computer": "操作电脑",
  "computerUse.listSeparator": "、",
  "computerUse.error.notReady": "操作电脑的服务还没准备好，请稍后再试一次。",
  "computerUse.error.failed": "没能完成，请再试一次。",

  "computerUse.card.label": "操作电脑授权",
  "computerUse.card.title": "让 {bot} 操作这些应用？",
  "computerUse.card.subtitle": "为了这次任务，它要看屏幕、点和打字",
  "computerUse.card.reason.first": "为了这次任务，它要看屏幕、点和打字",
  "computerUse.card.reason.new_app": "要操作的应用不在这次授权里，需要你再确认一次。",
  "computerUse.card.reason.expired": "上次的授权已经过期，需要你再确认一次。",
  "computerUse.card.reason.coordinates": "这一步要按截图里的位置点击，需要你单独允许。",
  "computerUse.card.suggested": "建议",
  "computerUse.card.blocked": "不能选",
  "computerUse.card.inAlways": "已一直允许",
  "computerUse.card.duration": "多久",
  "computerUse.duration.task": "这次任务",
  "computerUse.duration.today": "今天",
  "computerUse.duration.always": "一直",
  "computerUse.card.moreDetails": "更多说明",
  "computerUse.card.hideDetails": "收起说明",
  "computerUse.card.foregroundAsk": "要用一下我的鼠标和键盘前先问我",
  "computerUse.card.coordinates": "允许截图点击",
  "computerUse.card.coordinatesNote":
    "界面读不到的地方，按截图里的位置点击和拖动，会移动你的鼠标，只在你空闲时做。整屏截图也算截图点击。只对这次任务有效。",
  "computerUse.card.coordinatesRequested": "这次请求里包含截图点击。",
  "computerUse.card.alwaysNote":
    "「一直」：在勾选的应用里以后不再询问（截图点击除外），可在这个 Bot 资料面板的「权限」里撤销。",
  "computerUse.card.noticeProvider": "屏幕截图会发给 {provider}，只截勾选的应用",
  "computerUse.card.noticeLocal": "屏幕截图只交给这台电脑上的本机模型，只截勾选的应用",
  "computerUse.card.noticeNoImages": "当前模型不接收截图，截图点击不可用",
  "computerUse.card.noticeScope": "清单外的应用不截图、不能操作",
  "computerUse.card.noticePassword": "密码框不会输入；每一步都记在「记录」里",
  "computerUse.card.noticeRecord": "每一步都记入「记录」",
  "computerUse.card.countdownPause": "{minutes} 分钟内没选就先暂停",
  "computerUse.card.countdownExpire": "{minutes} 分钟内没选就过期",
  "computerUse.card.noneSelected": "至少勾选一个应用才能允许。",
  "computerUse.result.task": "这次任务 30 分钟内",
  "computerUse.result.today": "今天",
  "computerUse.result.always": "一直",
  "computerUse.result.denied": "你拒绝了 · 不会操作你的电脑",
  "computerUse.system.cardNote":
    "还缺系统授权。macOS 要你在系统设置里手动打开，打开后回到这里再允许。如果那里 Pi Bot 已经是打开的（更新后系统可能还记着旧版的授权），请在列表里选中 Pi Bot 点「−」移除，再点「+」加回来。",

  "computerUse.permission.accessibility": "辅助功能",
  "computerUse.permission.screen": "屏幕录制",
  "computerUse.permission.automation": "自动化",
  "computerUse.permission.input": "输入监控",
  "computerUse.permission.inputNote": "可选：你动鼠标或键盘时，Pi Bot 可以停下正在前台做的步骤",
  "computerUse.permission.accessibilityRenamed": "较新的 macOS 上，这一项叫「系统与App保护覆盖」",
  "computerUse.permission.accessibilityNote": "按界面点按钮、填内容；截图点击时移动鼠标",
  "computerUse.permission.screenNote": "截图（只裁到你允许的应用窗口）",
  "computerUse.permission.automationNote":
    "让 Bot 用脚本控制「系统事件」和「访达」；点「去开启」后在系统弹窗里选「好」",
  "computerUse.permission.open": "去开启",
  "computerUse.permission.openError": "没能打开系统设置，请手动打开「隐私与安全性」。",
  "computerUse.permission.staleHint":
    "如果系统设置里 Pi Bot 已经是打开的，这里却仍显示未开启（更新后系统可能还记着旧版的授权）：请在系统设置的那个列表里选中 Pi Bot，点「−」移除，再点「+」把它加回来，然后回到这里看看。屏幕录制改好后可能还要重新打开 Pi Bot。",
  "computerUse.permission.reset": "重置授权",
  "computerUse.permission.resetConfirmTitle": "重置 Pi Bot 的系统授权？",
  "computerUse.permission.resetConfirmBody":
    "这会清除 macOS 里 Pi Bot 自己的「辅助功能」和「屏幕录制」授权记录，并打开系统设置，让系统重新向你询问权限。不影响其他应用。",
  "computerUse.permission.resetConfirm": "确认重置",
  "computerUse.permission.resetting": "正在重置…",
  "computerUse.permission.resetDone":
    "已重置 Pi Bot 的「辅助功能」和「屏幕录制」授权，并已打开系统设置。macOS 会重新向你询问权限；重新勾选后，可能需要重新打开 Pi Bot 才能生效。",
  "computerUse.permission.resetDoneManualSettings":
    "已重置 Pi Bot 的「辅助功能」和「屏幕录制」授权，但没能自动打开系统设置。请手动打开「系统设置 › 隐私与安全性」，macOS 会重新向你询问权限；重新勾选后，可能需要重新打开 Pi Bot。",
  "computerUse.permission.resetPartial":
    "已重置「{reset}」，但另一项没能重置。请在「系统设置 › 隐私与安全性」里选中 Pi Bot 点「−」移除再点「+」加回来，然后重新打开 Pi Bot。",
  "computerUse.permission.resetRestart": "重新打开 Pi Bot",
  "computerUse.permission.resetRestartFailed": "没能自动重启，请手动退出并重新打开 Pi Bot。",
  "computerUse.permission.resetNotNeeded":
    "这个系统不需要重置系统授权；按上面的说明在系统设置里检查权限即可。",
  "computerUse.permission.resetError.dev_bundle_unsupported":
    "当前是开发模式运行，没有打包好的 Pi Bot 应用标识，无法自动重置。请手动在系统设置里移除再添加，或在安装版应用里操作。",
  "computerUse.permission.resetError.bundle_id_unavailable":
    "没能读到当前 Pi Bot 应用的标识，无法自动重置。请打开「系统设置 › 隐私与安全性」，选中 Pi Bot 点「−」移除，再点「+」加回来。",
  "computerUse.permission.resetError.timed_out":
    "等待 macOS 响应超时，授权没有重置。你可以重试，或手动打开「系统设置 › 隐私与安全性」移除再添加 Pi Bot。",
  "computerUse.permission.resetError.tccutil_failed":
    "macOS 没能完成重置。请打开「系统设置 › 隐私与安全性」，在辅助功能和屏幕录制列表里选中 Pi Bot 点「−」移除，再点「+」加回来。",
  "computerUse.permission.resetError.unsupported_platform": "这个系统不支持重置 macOS 系统授权。",
  "computerUse.permission.resetError.generic":
    "没能重置系统授权，请重试，或手动在「系统设置 › 隐私与安全性」里移除再添加 Pi Bot。",
  "audit.computerPermissions.reset": "已重置操作电脑的系统授权",
  "audit.computerPermissions.resetFailed": "重置操作电脑的系统授权失败",
  "computerUse.permissionStatus.granted": "已开启",
  "computerUse.permissionStatus.denied": "未开启",
  "computerUse.permissionStatus.not_determined": "未开启",
  "computerUse.permissionStatus.unknown": "用到时询问",
  "computerUse.permissionStatus.not_required": "不需要",
  "computerUse.permissions.title": "系统授权",
  "computerUse.permissions.noteWin32": "Windows 不需要额外授权；以管理员身份运行的窗口不能操作。",
  "computerUse.permissions.noteLinux": "X11 会话不需要额外授权；Wayland 会话暂不支持操作电脑。",
  "computerUse.permissions.none": "这台电脑不需要额外的系统授权。",
  "computerUse.permissions.inputPath.engine":
    "接管与输入：原生引擎。你动鼠标或键盘时，它可以停下正在前台做的步骤；后台步骤可能会继续。要完全停下，请点「停止」。",
  "computerUse.permissions.inputPath.fallback":
    "接管与输入：内置方式。打开「输入监控」和「辅助功能」后会改用原生引擎，接管更快。",
  "computerUse.permissions.inputPath.fallbackOther":
    "接管与输入：内置方式。这个版本的原生引擎没有加载，或当前会话不支持（例如 Wayland）。",
  "computerUse.unavailable.unsupported_platform": "这台电脑的系统暂不支持操作电脑。",
  "computerUse.unavailable.non_interactive_session": "当前会话没有桌面，不能操作电脑。",
  "computerUse.unavailable.wayland_limited":
    "当前桌面会话是 Wayland，Bot 在这里还看不到也操作不了其他应用。登录界面如果有 X11（Xorg）会话，注销后选它登录就可以使用。较新的 Ubuntu（25.10 起）和 Fedora（43 起）的 GNOME 桌面已经没有这种会话，在那里暂时不能操作电脑；聊天、文件、命令和用 Pi Bot 浏览器插件操作网页不受影响。",
  "computerUse.unavailable.driver_missing": "操作电脑的组件没有装好，请重新安装 Pi Bot。",
  "computerUse.unavailable.helper_unavailable": "读取应用列表所需的系统组件暂时无法启动。",
  "computerUse.unavailable.permission_missing": "请在系统设置中开启辅助功能和屏幕录制权限。",
  "computerUse.unavailable.permission_missing_desktop":
    "系统没有提供操作电脑需要的显示或输入权限。请确认这个会话有桌面、Pi Bot 可以截屏和模拟输入，然后重新打开 Pi Bot。",
  "computerUse.unavailable.runner": "这个工作位置不支持操作电脑，或需要升级。",

  "computerUse.tool.screenshot": "截图",
  "computerUse.tool.ui_tree": "读取界面",
  "computerUse.tool.ui_action": "按界面操作",
  "computerUse.tool.pointer": "截图点击",
  "computerUse.tool.keys": "按键输入",
  "computerUse.tool.open_app": "打开应用",
  "computerUse.tool.open_file": "用应用打开文件",
  "computerUse.tool.browser": "使用浏览器",
  "computerUse.method.ui": "按界面操作",
  "computerUse.method.browser": "Bot 浏览器",
  "computerUse.method.coordinates": "截图点击",
  "computerUse.method.keys": "按键输入",
  "computerUse.stage.background": "后台",
  "computerUse.stage.foreground": "前台",
  "computerUse.step.tag": "{app} · {stage} · {method}",
  "computerUse.step.click": "点击截图上的 ({x}, {y})",
  "computerUse.step.view": "查看「{step}」的截图",
  "computerUse.stepResult.done": "完成",
  "computerUse.stepResult.error": "出错",
  "computerUse.stepResult.denied": "被拒绝",
  "computerUse.stepResult.skipped": "跳过",
  "computerUse.steps.loadError": "操作步骤读取失败。",
  "computerUse.viewer.title": "步骤截图",
  "computerUse.viewer.click": "点击位置 ({x}, {y})，按截图换算到屏幕坐标",
  "computerUse.viewer.note":
    "截图只裁到授权的应用窗口，发给了当前模型的厂商，保存在这个 Bot 的文件夹里，过期自动删除。",

  "computerUse.state.working": "操作 {app} 中",
  "computerUse.state.workingNoApp": "操作电脑中",
  "computerUse.state.taskHeld": "任务已暂停",
  "computerUse.state.paused": "操作电脑已暂停",
  "computerUse.state.queued": "等使用鼠标",
  "computerUse.state.waiting": "等你同意用一下鼠标",
  "computerUse.foreground.label": "使用鼠标和键盘确认",
  "computerUse.foreground.title": "要用一下你的鼠标和键盘",
  "computerUse.foreground.ask": "在「{app}」里{action}，大约 10 秒。期间你一动鼠标，它就停下等你。",
  "computerUse.foreground.allow": "允许",
  "computerUse.foreground.bringAsk": "「{app}」的窗口现在不在屏幕上。让 Pi Bot 把它拉到前面吗？",
  "computerUse.foreground.bringAsk.window_minimized":
    "「{app}」的窗口已最小化。让 Pi Bot 把它拉到前面吗？",
  "computerUse.foreground.bringAsk.window_hidden":
    "「{app}」的窗口现在没有显示。让 Pi Bot 把它拉到前面吗？",
  "computerUse.foreground.bringAsk.window_on_other_space.darwin":
    "「{app}」的窗口现在不在屏幕上（可能在台前调度侧边、另一个桌面或全屏应用里）。让 Pi Bot 把它拉到前面吗？",
  "computerUse.foreground.bringAsk.window_on_other_space.win32":
    "「{app}」的窗口现在不在屏幕上（可能在另一个虚拟桌面，或被全屏应用挡住）。让 Pi Bot 把它拉到前面吗？",
  "computerUse.foreground.bringAsk.window_on_other_space.linux":
    "「{app}」的窗口现在不在屏幕上（可能在另一个工作区，或被全屏应用挡住）。让 Pi Bot 把它拉到前面吗？",
  "computerUse.foreground.bringAllow": "拉到前面并继续",
  "computerUse.stepReason.window_on_other_space": "窗口不在当前屏幕上（另一个桌面 / 全屏）",
  "computerUse.stepReason.window_minimized": "窗口已最小化",
  "computerUse.stepReason.window_hidden": "窗口当前未显示",
  "computerUse.stepReason.window_covered": "窗口被其他窗口挡住",
  "computerUse.stepReason.window_not_capturable": "系统未能提供窗口截图",
  "computerUse.stepReason.brought_to_front": "已拉到前面后完成",
  "computerUse.stepReason.app_still_starting": "应用还在启动",
  "computerUse.stepReason.app_not_running": "应用没有在运行",
  "computerUse.stepReason.window_not_found": "找不到这个窗口",
  "computerUse.stepReason.screenshot_expired": "截图已过期，需要重新截图",
  "computerUse.stepReason.ui_changed": "界面已变化，需要重新读取",
  "computerUse.stepReason.timed_out": "操作超时",
  "computerUse.stepReason.driver_error": "电脑操作组件出错",
  "computerUse.stepReason.input_unverified": "没能确认输入框不是密码框，没有输入",
  "computerUse.stepReason.still_failing_in_front": "窗口已拉到前面，这一步仍然做不了",
  "computerUse.stepReason.not_frontmost": "目标窗口没能切到最前面，这一步没有发出去",
  "computerUse.stepReason.screenshot_stale": "截图是旧的或空的",
  "computerUse.stepReason.words_unread": "刚才那句没听清，这一步没做",
  "computerUse.foreground.skip": "跳过这步",
  "computerUse.foreground.skipApp": "这次任务里，在「{app}」里不用再问",
  "computerUse.foreground.asking": "等你同意在「{app}」里用一下鼠标",
  "computerUse.foreground.queued": "另一个 Bot 正在用鼠标，排第 {position} 个",
  "computerUse.foreground.waiting_idle": "等你空闲后在「{app}」里操作",
  "computerUse.foreground.waiting_unlock": "屏幕锁着，解锁后才能在「{app}」里操作",
  "computerUse.chat.stopped": "已停止，授权已收回",
  "computerUse.chat.viewLog": "看记录",
  "computerUse.chat.pausedActivity": "你在操作，鼠标和键盘交给你 · 3 秒没动就继续",

  "computerUse.log.note": "每一步都在这里：做了什么、哪个应用、方式和截图。截图过期后只留文字。",
  "computerUse.log.empty": "还没有操作电脑的记录。",

  "computerUse.settings.inUse": "现在谁在用",
  "computerUse.settings.idle": "没有 Bot 在操作电脑",
  "computerUse.settings.botState": "{name}：{state}",
  "computerUse.settings.someBot": "一个 Bot",
  "computerUse.shortcut.title": "随时停止",
  "computerUse.shortcut.label": "全局快捷键",
  "computerUse.shortcut.change": "改键",
  "computerUse.shortcut.record": "按新键",
  "computerUse.shortcut.unavailable": "该组合键无法使用。请改用其他键。",
  "computerUse.shortcut.note": "停止所有正在操作电脑的任务，并撤销这次授权",
  "computerUse.browserData.title": "Bot 的浏览器",
  "computerUse.browserData.note":
    "每个 Bot 一个独立的浏览器，和你的浏览器完全分开；代理用「通用」里的手动代理。",
  "computerUse.browserData.isolated": "独立配置，没有你的登录",
  "computerUse.browserData.clear": "清除浏览数据",

  "computerUse.blocklist.title": "不能操作的应用",
  "computerUse.blocklist.note": "这些应用不能截图、不能操作，也加不进任何 Bot 的「总是允许」清单。",
  "computerUse.blocklist.always": "一直不能",
  "computerUse.blocklist.remove": "移出 {name}",
  "computerUse.picker.search": "搜索应用",
  "computerUse.picker.noMatch": "没有匹配的应用",
  "computerUse.picker.more": "还有 {count} 个，搜索可以缩小范围",
  "computerUse.picker.truncated": "应用太多，只列出了一部分。",
  "computerUse.picker.unsupported": "读不到这台电脑上的应用：{reason}",
  "computerUse.picker.unsupportedGeneric": "暂时无法读取这台电脑上的应用列表。",
  "computerUse.picker.loading": "正在读取这台电脑上的应用…",
  "computerUse.picker.done": "完成",
  "computerUse.retention.title": "操作截图",
  "computerUse.retention.label": "保留多久",
  "computerUse.retention.note": "步骤里的截图存在各 Bot 自己的文件夹，过期自动删除",
  "computerUse.retention.days": "{count} 天",
  "computerUse.liveCapture.title": "实验功能",
  "computerUse.liveCapture.label": "用实时画面截图",
  "computerUse.liveCapture.note":
    "窗口截图从实时画面里取，只采集 Bot 正在操作的那个窗口。Bot 操作电脑期间，菜单栏会一直显示录屏图标；一分钟没有截图就自动停止。",

  "computerUse.profile.follow": "跟随全局：{level}",
  "computerUse.profile.always": "总是允许",
  "computerUse.profile.never": "不允许",
  "computerUse.profile.listLabel": "在这些应用里不用再问：",
  "computerUse.profile.add": "添加应用",
  "computerUse.profile.remove": "移除 {name}",
  "computerUse.profile.info":
    "清单外的应用仍会弹授权卡；截图点击每次任务单独授权；「不能操作的应用」加不进来。",
  "computerUse.profile.empty": "清单是空的，等于没有设「总是允许」。",
  "computerUse.profile.inactive":
    "先添加允许的应用，再选择「总是允许」。当前清单暂不生效，清单外的应用仍需询问。",

  "computerUse.preauth.apps": "只能操作：{apps}",
  "computerUse.preauth.none": "不提前允许；用到时进「待办」。",
  "computerUse.preauth.never": "这个 Bot 不允许操作电脑。",
  "computerUse.preauth.pending":
    "这个版本还不能提前允许操作电脑；用到时会进「待办」，最多等 24 小时。",
  "computerUse.preauth.coordinatesTag": "截图点击 · 不能提前允许",
  "computerUse.preauth.coordinates": "例行任务里用到截图点击时进「待办」。",
} as const;

export const computerUseEn: { [K in keyof typeof computerUseZh]: string } = {
  "activity.kind.computer": "Computer",
  "computerUse.listSeparator": ", ",
  "computerUse.error.notReady": "Computer control isn't ready yet. Try again in a moment.",
  "computerUse.error.failed": "That didn't work. Try again.",

  "computerUse.card.label": "Computer access request",
  "computerUse.card.title": "Let {bot} use these apps?",
  "computerUse.card.subtitle": "For this task, it needs to view the screen, click, and type",
  "computerUse.card.reason.first": "For this task, it needs to view the screen, click, and type",
  "computerUse.card.reason.new_app":
    "This app isn't covered by the current permission. Confirm again.",
  "computerUse.card.reason.expired": "The previous permission expired. Confirm again.",
  "computerUse.card.reason.coordinates":
    "This step clicks by screenshot position and needs your separate permission.",
  "computerUse.card.suggested": "Suggested",
  "computerUse.card.blocked": "Blocked",
  "computerUse.card.inAlways": "Always allowed",
  "computerUse.card.duration": "How long",
  "computerUse.duration.task": "This task",
  "computerUse.duration.today": "Today",
  "computerUse.duration.always": "Always",
  "computerUse.card.moreDetails": "More details",
  "computerUse.card.hideDetails": "Hide details",
  "computerUse.card.foregroundAsk": "Ask me before using my mouse and keyboard",
  "computerUse.card.coordinates": "Allow screenshot clicks",
  "computerUse.card.coordinatesNote":
    "Where the interface can't be read, the Bot clicks and drags at positions in a screenshot. This moves your mouse and only happens while you're idle. Full-screen screenshots count as screenshot clicks. This task only.",
  "computerUse.card.coordinatesRequested": "This request includes screenshot clicks.",
  "computerUse.card.alwaysNote":
    "“Always”: don’t ask again in the checked apps (screenshot clicks excluded). You can revoke it on this Bot’s Permissions tab.",
  "computerUse.card.noticeProvider":
    "Screenshots are sent to {provider}, cropped to the checked apps only",
  "computerUse.card.noticeLocal":
    "Screenshots only go to your local model, cropped to the checked apps only",
  "computerUse.card.noticeNoImages":
    "The current model does not accept screenshots; screenshot clicks are unavailable",
  "computerUse.card.noticeScope": "Apps not on the list are never captured or used",
  "computerUse.card.noticePassword":
    "Password fields are never typed into; every step is saved to Log",
  "computerUse.card.noticeRecord": "Every step is saved to Log",
  "computerUse.card.countdownPause": "Pauses if unanswered in {minutes} min",
  "computerUse.card.countdownExpire": "Expires if unanswered in {minutes} min",
  "computerUse.card.noneSelected": "Check at least one app to allow.",
  "computerUse.result.task": "This task, 30 minutes",
  "computerUse.result.today": "Today",
  "computerUse.result.always": "Always",
  "computerUse.result.denied": "You denied this · The Bot won't use your computer",
  "computerUse.system.cardNote":
    "A system permission is missing. macOS requires you to turn it on in System Settings, then come back here to allow. If Pi Bot is already on there (after an update, macOS may still remember the old version's permission), select Pi Bot in the list, click − to remove it, then click + to add it back.",

  "computerUse.permission.accessibility": "Accessibility",
  "computerUse.permission.screen": "Screen Recording",
  "computerUse.permission.automation": "Automation",
  "computerUse.permission.input": "Input Monitoring",
  "computerUse.permission.inputNote":
    "Optional: lets Pi Bot stop a step in front when you use the mouse or keyboard",
  "computerUse.permission.accessibilityRenamed":
    "On newer macOS this is called “System & App Protection Override”",
  "computerUse.permission.accessibilityNote":
    "Press buttons and fill in fields; moves the mouse for screenshot clicks",
  "computerUse.permission.screenNote": "Screenshots (cropped to the apps you allow)",
  "computerUse.permission.automationNote":
    "Lets Bots script System Events and Finder; after Turn on, choose OK in the system dialog",
  "computerUse.permission.open": "Turn on",
  "computerUse.permission.openError":
    "Couldn't open System Settings. Open Privacy & Security yourself.",
  "computerUse.permission.staleHint":
    "If Pi Bot is already on in System Settings but still shows Off here (after an update, macOS may still remember the old version's permission), select Pi Bot in that list, click − to remove it, click + to add it back, then come back here. For Screen Recording you may also need to reopen Pi Bot.",
  "computerUse.permission.reset": "Reset permission",
  "computerUse.permission.resetConfirmTitle": "Reset Pi Bot's system permissions?",
  "computerUse.permission.resetConfirmBody":
    "This clears macOS's Accessibility and Screen Recording entries for Pi Bot only, then opens System Settings so macOS can ask you again. Other apps aren't affected.",
  "computerUse.permission.resetConfirm": "Reset now",
  "computerUse.permission.resetting": "Resetting…",
  "computerUse.permission.resetDone":
    "Cleared Pi Bot's Accessibility and Screen Recording permissions and opened System Settings. macOS will ask you for access again; after turning them back on, you may need to reopen Pi Bot.",
  "computerUse.permission.resetDoneManualSettings":
    "Cleared Pi Bot's Accessibility and Screen Recording permissions, but couldn't open System Settings automatically. Open System Settings › Privacy & Security to turn them back on; you may also need to reopen Pi Bot.",
  "computerUse.permission.resetPartial":
    "Cleared {reset}, but the other permission couldn't be reset. In System Settings › Privacy & Security, select Pi Bot, click − to remove it, click + to add it back, then reopen Pi Bot.",
  "computerUse.permission.resetRestart": "Reopen Pi Bot",
  "computerUse.permission.resetRestartFailed":
    "Couldn't restart automatically. Please quit and reopen Pi Bot yourself.",
  "computerUse.permission.resetNotNeeded":
    "Resetting permissions isn't needed on this system. Check the system settings steps above if access is blocked.",
  "computerUse.permission.resetError.dev_bundle_unsupported":
    "This is a development run without a packaged Pi Bot app bundle, so permissions can't be reset automatically. Update them in System Settings manually or use the installed app.",
  "computerUse.permission.resetError.bundle_id_unavailable":
    "Couldn't read Pi Bot's app identifier to reset permissions. Open System Settings › Privacy & Security, select Pi Bot, click − to remove it, then click + to add it back.",
  "computerUse.permission.resetError.timed_out":
    "macOS took too long to respond and didn't finish resetting permissions. Try again, or remove (−) and add (+) Pi Bot in System Settings › Privacy & Security.",
  "computerUse.permission.resetError.tccutil_failed":
    "macOS couldn't reset the permissions. Open System Settings › Privacy & Security, select Pi Bot in Accessibility and Screen Recording, click − to remove it, then click + to add it back.",
  "computerUse.permission.resetError.unsupported_platform":
    "Resetting macOS system permissions isn't available on this system.",
  "computerUse.permission.resetError.generic":
    "Couldn't reset permissions. Try again, or remove (−) and add (+) Pi Bot in System Settings › Privacy & Security.",
  "audit.computerPermissions.reset": "Reset computer-control system permissions",
  "audit.computerPermissions.resetFailed": "Failed to reset computer-control system permissions",
  "computerUse.permissionStatus.granted": "On",
  "computerUse.permissionStatus.denied": "Off",
  "computerUse.permissionStatus.not_determined": "Off",
  "computerUse.permissionStatus.unknown": "Asked on first use",
  "computerUse.permissionStatus.not_required": "Not needed",
  "computerUse.permissions.title": "System permissions",
  "computerUse.permissions.noteWin32":
    "Windows needs no extra permission. Windows running as administrator can't be controlled.",
  "computerUse.permissions.noteLinux":
    "An X11 session needs no extra permission. Computer use isn't supported in a Wayland session yet.",
  "computerUse.permissions.none": "This computer needs no extra system permission.",
  "computerUse.permissions.inputPath.engine":
    "Takeover and input: native engine. It can stop a step in front when you use the mouse or keyboard; background steps may go on. To stop the Bot completely, press Stop.",
  "computerUse.permissions.inputPath.fallback":
    "Takeover and input: built-in path. Turn on Input Monitoring and Accessibility to use the native engine, which hands back control faster.",
  "computerUse.permissions.inputPath.fallbackOther":
    "Takeover and input: built-in path. The native engine isn't loaded in this build, or this session doesn't support it (for example Wayland).",
  "computerUse.unavailable.unsupported_platform":
    "Computer control isn't supported on this system yet.",
  "computerUse.unavailable.non_interactive_session":
    "This session has no desktop, so the computer can't be controlled.",
  "computerUse.unavailable.wayland_limited":
    "This desktop session is Wayland, where Bots can't see or operate other apps yet. If the login screen offers an X11 (Xorg) session, log out and choose it. GNOME on newer Ubuntu (from 25.10) and Fedora (from 43) no longer has one, so computer use isn't available there yet. Chats, files, commands and web pages through the Pi Bot browser extension aren't affected.",
  "computerUse.unavailable.driver_missing":
    "The computer control component is missing. Reinstall Pi Bot.",
  "computerUse.unavailable.permission_missing":
    "Enable Accessibility and Screen Recording in system settings.",
  "computerUse.unavailable.permission_missing_desktop":
    "The system is not granting the display or input access computer control needs. Make sure this session has a desktop and that Pi Bot may take screenshots and simulate input, then reopen Pi Bot.",
  "computerUse.unavailable.runner":
    "This work location does not support computer control or needs to be upgraded.",

  "computerUse.tool.screenshot": "Screenshot",
  "computerUse.tool.ui_tree": "Read interface",
  "computerUse.tool.ui_action": "Use interface",
  "computerUse.tool.pointer": "Screenshot click",
  "computerUse.tool.keys": "Type keys",
  "computerUse.tool.open_app": "Open app",
  "computerUse.tool.open_file": "Open file in app",
  "computerUse.tool.browser": "Use browser",
  "computerUse.method.ui": "Interface",
  "computerUse.method.browser": "Bot browser",
  "computerUse.method.coordinates": "Screenshot click",
  "computerUse.method.keys": "Keys",
  "computerUse.stage.background": "Background",
  "computerUse.stage.foreground": "Foreground",
  "computerUse.step.tag": "{app} · {stage} · {method}",
  "computerUse.step.click": "Click at ({x}, {y}) in the screenshot",
  "computerUse.step.view": "View screenshot for “{step}”",
  "computerUse.stepResult.done": "Done",
  "computerUse.stepResult.error": "Error",
  "computerUse.stepResult.denied": "Refused",
  "computerUse.stepResult.skipped": "Skipped",
  "computerUse.steps.loadError": "Couldn't load the steps.",
  "computerUse.viewer.title": "Step screenshot",
  "computerUse.viewer.click": "Clicked at ({x}, {y}), mapped from the screenshot to the screen",
  "computerUse.viewer.note":
    "Cropped to the allowed app windows, sent to the current model's provider, and kept in this Bot's folder until it expires.",

  "computerUse.state.working": "Using {app}",
  "computerUse.state.workingNoApp": "Using the computer",
  "computerUse.state.taskHeld": "Task paused",
  "computerUse.state.paused": "Computer use paused",
  "computerUse.state.queued": "Waiting for mouse",
  "computerUse.state.waiting": "Waiting to use your mouse",
  "computerUse.foreground.label": "Mouse & keyboard confirmation",
  "computerUse.foreground.title": "Needs to use your mouse and keyboard",
  "computerUse.foreground.ask":
    "In {app}: {action} (~10 s). Move your mouse anytime and it pauses for you.",
  "computerUse.foreground.allow": "Allow",
  "computerUse.foreground.bringAsk":
    "The window of {app} is not on screen. Let Pi Bot bring it to the front?",
  "computerUse.foreground.bringAsk.window_minimized":
    "The window of {app} is minimized. Let Pi Bot bring it to the front?",
  "computerUse.foreground.bringAsk.window_hidden":
    "The window of {app} is not showing. Let Pi Bot bring it to the front?",
  "computerUse.foreground.bringAsk.window_on_other_space.darwin":
    "The window of {app} is not on screen (it may be in Stage Manager, on another desktop, or in a full-screen app). Let Pi Bot bring it to the front?",
  "computerUse.foreground.bringAsk.window_on_other_space.win32":
    "The window of {app} is not on screen (it may be on another virtual desktop or behind a full-screen app). Let Pi Bot bring it to the front?",
  "computerUse.foreground.bringAsk.window_on_other_space.linux":
    "The window of {app} is not on screen (it may be on another workspace or behind a full-screen app). Let Pi Bot bring it to the front?",
  "computerUse.foreground.bringAllow": "Bring to front and continue",
  "computerUse.stepReason.window_on_other_space":
    "Window not on the current screen (another desktop / full screen)",
  "computerUse.stepReason.window_minimized": "Window minimized",
  "computerUse.stepReason.window_hidden": "Window hidden",
  "computerUse.stepReason.window_covered": "Window covered by other windows",
  "computerUse.stepReason.window_not_capturable": "The system could not capture the window",
  "computerUse.stepReason.brought_to_front": "Completed after bringing the window to the front",
  "computerUse.stepReason.app_still_starting": "The app is still starting",
  "computerUse.stepReason.app_not_running": "The app is not running",
  "computerUse.stepReason.window_not_found": "The window could not be found",
  "computerUse.stepReason.screenshot_expired": "The screenshot is out of date; take a new one",
  "computerUse.stepReason.ui_changed": "The window changed; read it again",
  "computerUse.stepReason.timed_out": "Timed out",
  "computerUse.stepReason.driver_error": "The computer control component failed",
  "computerUse.stepReason.input_unverified":
    "Couldn't confirm the field isn't a password field; nothing was typed",
  "computerUse.stepReason.still_failing_in_front":
    "The window is in front, but this step still couldn't run there",
  "computerUse.stepReason.not_frontmost":
    "Couldn't bring the window to the front; nothing was sent",
  "computerUse.stepReason.screenshot_stale": "The screenshot was stale or empty",
  "computerUse.stepReason.words_unread":
    "Your last words weren’t understood; this step was not done",
  "computerUse.foreground.skip": "Skip this step",
  "computerUse.foreground.skipApp": "Don't ask again for {app} in this task",
  "computerUse.foreground.asking": "Waiting for you to allow mouse use in {app}",
  "computerUse.foreground.queued": "Another Bot is using the mouse (#{position} in line)",
  "computerUse.foreground.waiting_idle": "Will work in {app} once you're idle",
  "computerUse.foreground.waiting_unlock": "Screen is locked. {app} can be used after you unlock",
  "computerUse.chat.stopped": "Stopped · access revoked",
  "computerUse.chat.viewLog": "View log",
  "computerUse.chat.pausedActivity":
    "You moved the mouse or typed, so it paused · Resumes after 3 idle seconds",

  "computerUse.log.note":
    "Every step: what was done, in which app, how, and its screenshot. Expired screenshots leave the text only.",
  "computerUse.log.empty": "No computer use recorded yet.",

  "computerUse.settings.inUse": "In use now",
  "computerUse.settings.idle": "No Bot is using the computer",
  "computerUse.settings.botState": "{name}: {state}",
  "computerUse.settings.someBot": "A Bot",
  "computerUse.shortcut.title": "Stop anytime",
  "computerUse.shortcut.label": "Global shortcut",
  "computerUse.shortcut.change": "Change key",
  "computerUse.shortcut.record": "Press a new key",
  "computerUse.shortcut.unavailable": "This shortcut is unavailable. Try another key.",
  "computerUse.shortcut.note":
    "Stops every task that is using the computer and revokes the current permission",
  "computerUse.browserData.title": "Bot browsers",
  "computerUse.browserData.note":
    "Each Bot has its own browser, fully separate from yours. It uses the manual proxy from General.",
  "computerUse.browserData.isolated": "Separate profile, none of your sign-ins",
  "computerUse.browserData.clear": "Clear browsing data",

  "computerUse.blocklist.title": "Apps Bots can't use",
  "computerUse.blocklist.note":
    "These apps are never captured or controlled, and can't be added to any Bot's always-allowed list.",
  "computerUse.blocklist.always": "Always blocked",
  "computerUse.blocklist.remove": "Remove {name}",
  "computerUse.picker.search": "Search apps",
  "computerUse.picker.noMatch": "No matching apps",
  "computerUse.picker.more": "{count} more. Search to narrow the list",
  "computerUse.picker.truncated": "Too many apps; only some are listed.",
  "computerUse.picker.unsupported": "Can't list the apps on this computer: {reason}",
  "computerUse.picker.unsupportedGeneric": "Can't list the apps on this computer right now.",
  "computerUse.unavailable.helper_unavailable":
    "The system helper for listing apps couldn't start.",
  "computerUse.picker.loading": "Reading the apps on this computer…",
  "computerUse.picker.done": "Done",
  "computerUse.retention.title": "Step screenshots",
  "computerUse.retention.label": "Keep for",
  "computerUse.retention.note":
    "Stored in each Bot's own folder and deleted automatically when they expire",
  "computerUse.retention.days": "{count} days",
  "computerUse.liveCapture.title": "Experimental",
  "computerUse.liveCapture.label": "Take screenshots from live capture",
  "computerUse.liveCapture.note":
    "Window screenshots come from a live capture of only the window the Bot is working in. The menu bar shows the recording icon while the Bot operates the computer; capture stops after a minute without screenshots.",

  "computerUse.profile.follow": "Global: {level}",
  "computerUse.profile.always": "Always allow",
  "computerUse.profile.never": "Don't allow",
  "computerUse.profile.listLabel": "Don't ask again in these apps:",
  "computerUse.profile.add": "Add app",
  "computerUse.profile.remove": "Remove {name}",
  "computerUse.profile.info":
    "Apps not on the list still show a permission card. Screenshot clicks are allowed per task. Blocked apps can't be added.",
  "computerUse.profile.empty": "The list is empty, so nothing is always allowed.",
  "computerUse.profile.inactive":
    'Add the apps you allow, then choose "Always". This list is currently inactive; other apps still require approval.',

  "computerUse.preauth.apps": "Only these apps: {apps}",
  "computerUse.preauth.none": "Not allowed in advance; requests go to Inbox when needed.",
  "computerUse.preauth.never": "This Bot isn't allowed to use the computer.",
  "computerUse.preauth.pending":
    "Computer use can't be allowed in advance in this version yet. Requests go to Inbox and wait up to 24 hours.",
  "computerUse.preauth.coordinatesTag": "Screenshot clicks · Can't be allowed in advance",
  "computerUse.preauth.coordinates":
    "If a routine needs screenshot clicks, the request goes to Inbox.",
};

/**
 * The bring-to-front question for why the window is away. Only "not on this desktop" names
 * platform features (Stage Manager is macOS; Windows has virtual desktops, Linux workspaces), so
 * only that reason needs the platform; an unknown platform gets the plain question.
 */
export function bringAskKey(
  reason: string | undefined,
  platform: string | undefined,
): keyof typeof computerUseZh {
  if (reason === "window_minimized") return "computerUse.foreground.bringAsk.window_minimized";
  if (reason === "window_hidden") return "computerUse.foreground.bringAsk.window_hidden";
  if (reason === "window_on_other_space") {
    if (platform === "darwin")
      return "computerUse.foreground.bringAsk.window_on_other_space.darwin";
    if (platform === "win32") return "computerUse.foreground.bringAsk.window_on_other_space.win32";
    if (platform === "linux") return "computerUse.foreground.bringAsk.window_on_other_space.linux";
  }
  return "computerUse.foreground.bringAsk";
}
