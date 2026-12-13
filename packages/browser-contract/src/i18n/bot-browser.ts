// Bot browser overlay (design「Bot 浏览器」). {name} is the Bot's display name.
export const botBrowserZh = {
  "botBrowser.title": "{name}的浏览器",
  "botBrowser.live": "实时",
  "botBrowser.youDrive": "你在操作",
  "botBrowser.connecting": "连接中",
  "botBrowser.wide": "宽屏",
  "botBrowser.narrow": "收窄",
  "botBrowser.close": "收起",
  "botBrowser.fullscreen": "全屏",
  "botBrowser.exitFullscreen": "退出全屏",
  "botBrowser.escHint": "Esc 退出",
  "botBrowser.tabs": "标签页",
  "botBrowser.untitled": "新标签页",
  "botBrowser.address": "网址",
  "botBrowser.addressEdit": "输入网址后按回车",
  "botBrowser.back": "后退",
  "botBrowser.reload": "刷新",
  "botBrowser.loading": "加载中",
  "botBrowser.takeover": "我来接管",
  "botBrowser.handBack": "继续让{name}做",
  "botBrowser.takeoverBanner": "你接管了浏览器。你的操作不截图、不交给模型；{name}在等你。",
  "botBrowser.takeoverWindowBanner":
    "网页已在单独的窗口里打开，像平时用浏览器一样在那里操作，完成后点「继续让{name}做」。你的操作不交给模型。",
  "botBrowser.showWindow": "显示窗口",
  // The Bot-at-work pill over the page picture; {step} counts the run's steps so far.
  "botBrowser.overlay.label": "{name}的控制条",
  "botBrowser.overlay.working": "正在用浏览器",
  "botBrowser.overlay.waiting": "等你确认",
  "botBrowser.overlay.step": "第 {step} 步",
  "botBrowser.overlay.takeOver": "我来接管",
  "botBrowser.overlay.stop": "停止",
  "botBrowser.overlay.youDrive": "你在操作",
  "botBrowser.overlay.pausedAt": "{name}停在第 {step} 步",
  "botBrowser.overlay.paused": "{name}在等你",
  "botBrowser.overlay.endTask": "停止",
  "botBrowser.overlay.continue": "继续让{name}做",
  // Google compatibility mode.
  "googleCompat.title": "Google 兼容模式",
  "googleCompat.offNote":
    "Google 不允许在内嵌浏览器里登录 Google 账号。打开后，{name}的浏览器只在 Google 的网站上以 Firefox 的身份出现，让 Google 允许登录；其他网站不变。",
  "googleCompat.onNote":
    "已打开（默认）：这个 Bot 的浏览器在 Google 的网站上以 Firefox 的身份出现，让 Google 允许登录；其他网站不变。随时可以关掉。",
  "googleCompat.confirmTitle": "给{name}打开 Google 兼容模式？",
  "googleCompat.confirmBody":
    "打开后，{name}的浏览器在 Google 的网站（google.com 及其子域名）上会以另一种浏览器（Firefox）的身份出现，这样 Google 才允许登录；其他网站不受影响。Google 随时可能不再接受这种方式。随时可以在资料面板「权限」里关掉。",
  "googleCompat.turnOn": "打开",
  "googleCompat.cancel": "取消",
  "googleCompat.bannerButton": "打开兼容模式再试一次",
  "googleCompat.officialButton": "用官方 Google 连接",
  "botBrowser.googleSigninRefused":
    "Google 不允许在 Bot 浏览器里登录 Google 账号。可以打开 Google 兼容模式再试一次，或改用官方 Google 连接。",
  "botBrowser.googleSigninRefusedCompatOn":
    "已开启 Google 兼容模式，但 Google 仍拒绝了这次登录。要用 Google 服务请改用官方 Google 连接；登录别的网站请使用该网站自己的账号。",
  "botBrowser.takeoverStatus": "已接管 {time} · 登录状态会留在{name}的浏览器里",
  "botBrowser.statusWorking": "{name}正在使用浏览器",
  "botBrowser.statusIdle": "{name}用完了浏览器 · 10 分钟没用会自动关掉页面",
  "botBrowser.statusSleeping": "页面已关掉省内存 · {name}下次用浏览器时会恢复",
  "botBrowser.statusRecording": "正在录制 · 只录这个浏览器，密码框不记",
  "botBrowser.footnote":
    "窄屏画面每秒最多 2 帧、放大或接管时 5 帧，收起后不再取帧 · 和你的浏览器完全分开，没有你的登录",
  "botBrowser.emptyTitle": "{name}现在没在用浏览器。",
  "botBrowser.emptyBody": "它打开网页时，实时画面会显示在这里，可以随时接管。",
  "botBrowser.waitingFrame": "正在取画面…",
  "botBrowser.loadFailed":
    "这个页面没有打开（{error}），画面是空白的出错页。检查网络或代理设置后重新加载。",
  "botBrowser.loadBlocked":
    "这个页面被 Pi Bot 拦下了（{error}），画面是空白的出错页。重新加载试试；还不行就检查联网设置。",
  "botBrowser.reloadPage": "重新加载",
  "botBrowser.paused": "画面已暂停",
  "botBrowser.unavailable": "这台电脑上暂时不能显示浏览器画面。",
  "botBrowser.failed": "操作没成功，请稍后再试。",
  "botBrowser.notTakenOver": "先点「接管」再操作页面。",
  "botBrowser.invalidAddress": "只能打开 http 或 https 网址。",
  "botBrowser.view": "{name}的浏览器画面",
  "botBrowser.pill": "浏览器",
  "botBrowser.audit.takeover": "你接管了浏览器 {minutes} 分钟（{domain}）",
  "botBrowser.audit.handedBack": "已交还",
  "botBrowser.audit.cleared": "清除了 Bot 浏览器的数据",
  "botBrowser.audit.clearedResult": "已清除",
  "botBrowser.closeTab": "关闭标签页「{title}」",
  "botBrowser.closeTabRecording": "正在教它做一次：结束录制后才能关闭最后一个标签页",
  "botBrowser.audit.tabClosed": "你关闭了 Bot 浏览器的标签页（{domain}）",
  "botBrowser.audit.tabClosedResult": "已关闭",
  "botBrowser.audit.localOpened": "你在 Bot 浏览器打开了本机服务 {target}",
  "botBrowser.audit.localOpenedResult": "已打开",
  "botBrowser.audit.open": "在 Bot 浏览器打开",
  "botBrowser.audit.userOpened": "你在 Bot 浏览器打开了网址（{domain}）",
  "botBrowser.audit.userBrowser": "在你的 {browser} 里打开了网页（{domain}）",
  // Each chrome.debugger attach in the user's browser, with what it was for.
  "botBrowser.audit.userBrowserDebugger": "在你的 {browser} 里{purpose}（{domain}）",
  "botBrowser.audit.debuggerPurpose.keys": "按了快捷键",
  "botBrowser.audit.debuggerPurpose.upload": "上传了文件",
  "botBrowser.audit.debuggerPurpose.wait_request": "等待了网页请求",
  "botBrowser.audit.debuggerPurpose.type_trusted": "用可信输入填写了文字",
  "botBrowser.newTab": "新标签页",
  "botBrowser.sleeping": "已休眠 · 点一下恢复",
  "botBrowser.sleepingBody":
    "页面空闲时关掉以节省内存，标签都记着。点一下、开始接管或 Bot 下次用浏览器时会按原样恢复。",
  "botBrowser.sleepingTab": "已休眠：{title}",
  "botBrowser.waking": "正在恢复…",
  "botBrowser.botActing": "{name}正在用这个标签页，稍等再刷新或后退",
  "botBrowser.openBlank": "打开新标签页",
  "botBrowser.data.title": "{name}的浏览器",
  "botBrowser.data.note":
    "独立的浏览数据，和你的浏览器、其他 Bot 都分开。清除后登录状态、Cookie、网站存储和缓存都会删掉。",
  "botBrowser.data.clear": "清除浏览数据",
  "botBrowser.data.confirm": "清除{name}浏览器里的全部登录和网站数据？打开的页面会关闭，不能撤销。",
  "botBrowser.data.confirmButton": "清除",
  "botBrowser.data.cancel": "取消",
  "botBrowser.data.cleared": "已清除。",
  "botBrowser.data.busy": "正在接管或录制，结束后再清除。",
  // Chat system line after a hand-back (design「交还后」). {sites} are hostnames only.
  "botBrowser.notice.handBack": "{took} · 已交还给{name}",
  "botBrowser.notice.handBackSites": "{took}（访问了 {sites}）· 已交还给{name}",
  // A login form was submitted during the takeover; {sites} are those hostnames only.
  "botBrowser.notice.handBackSignedIn": "{took}（登录了 {sites}）· 已交还给{name}",
  "browserExtension.install.title": "让 Bot 用你的 {browser}？",
  "browserExtension.unsupported.title": "这次用了 Bot 浏览器",
  "browserExtension.unsupported.description":
    "{browser} 装不了 Pi Bot 扩展，所以没法用你在 {browser} 里的登录。",
  "browserExtension.unsupported.descriptionUnknown":
    "你当前的默认浏览器装不了 Pi Bot 扩展，所以这次改用了 Bot 浏览器。",
  "browserExtension.unsupported.recommend":
    "你还装了 {browser}：装上扩展后，Bot 能用你在 {browser} 里的登录。",
  "browserExtension.unsupported.installIn": "在 {browser} 里装扩展",
  "browserExtension.unsupported.noOther":
    "扩展支持 Chrome、Firefox、Edge 和 Brave；装好后 Bot 就能用你的登录。",
  // Grey line when the extension cannot do one step. The model may switch to computer use, or
  // may not (the person can forbid it), so the line only says what is possible.
  "browserExtension.update.required": "Pi Bot 浏览器扩展需要更新才能做刚才这一步。",
  "browserExtension.update.how": "去更新",
  "browserExtension.update.needsApproval":
    "浏览器更新了 Pi Bot 扩展，需要在扩展页面点「重新启用」同意新权限。",
  "browserExtension.update.openPage": "去扩展页面",
  // Grey line when the extension stopped answering and reconnecting by itself did not work.
  "browserExtension.notResponding.line": "你浏览器里的 Pi Bot 扩展没响应，刚才那一步没做成。",
  "browserExtension.notResponding.lineNamed":
    "{browser} 里的 Pi Bot 扩展没响应，刚才那一步没做成。",
  "browserExtension.notResponding.reconnect": "重新连接并再试一次",
  "browserExtension.notResponding.connecting": "正在重新连接…",
  "browserExtension.notResponding.connected": "已重新连上，正在再试一次。",
  "browserExtension.notResponding.connectedManual": "已重新连上，可以让 Bot 再试一次。",
  "browserExtension.notResponding.failed":
    "还是没连上：请确认浏览器开着、Pi Bot 扩展已启用，再点一次。",
  // Grey line when a dialog in the user's browser (a file picker, say) holds the Bot's tabs.
  "browserExtension.dialogOpen.line": "浏览器里有个对话框挡住了 Bot 的标签页，关掉它才能继续。",
  "browserExtension.dialogOpen.show": "显示那个窗口并再试一次",
  "browserExtension.dialogOpen.shown": "已调到前面，关掉对话框后就能继续。",
  "browserExtension.dialogOpen.failed": "没能调出那个窗口，请在浏览器里找到它并关掉对话框。",
  "browserExtension.install.description":
    "装好后，Bot 可以在你的浏览器里用你已有的登录状态。它在自己的「Pi Bot」标签组里操作，提交表单时遵循你设置的权限。当前任务继续使用 Bot 浏览器。",
  "browserExtension.install.step.open": "在 {browser} 里打开 Pi Bot Browser 的商店页",
  "browserExtension.install.step.add": "在商店页点「添加扩展」",
  "browserExtension.install.step.addFirefox": "点「添加到 Firefox」，再在扩展按钮里允许访问网站",
  "browserExtension.install.step.connect": "装好后会自动连上，之后的任务就用你的浏览器",
  "browserExtension.install.open": "打开安装页",
  "browserExtension.install.again": "再打开一次",
  "browserExtension.install.useBot": "继续用 Bot 浏览器",
  "browserExtension.install.close": "知道了",
  "browserExtension.install.waiting": "已在 {browser} 里打开商店页，装好后这里会自动显示已连上。",
  "browserExtension.install.success": "已连上你的 {browser}",
  "browserExtension.install.successNote": "之后会优先用它；可在 设置 › 浏览器 里改回 Bot 浏览器。",
  "browserExtension.install.failed": "还没连上扩展",
  "browserExtension.install.failedNote":
    "如果已经装好，打开浏览器的扩展按钮看看是否显示「已连接」；也可以再打开一次安装页。任务继续用 Bot 浏览器。",
  "browserExtension.install.never": "不再提示",
  "botBrowser.notice.tookUnderMinute": "你接管了不到 1 分钟",
  "botBrowser.notice.tookMinutes": "你接管了 {minutes} 分钟",
  "botBrowser.notice.tookHours": "你接管了 {hours} 小时 {minutes} 分钟",
  "botBrowser.notice.siteSeparator": "、",
  "botBrowser.notice.someone": "Bot",
  // Page shown inside the Bot browser instead of a blank one ({host}, {error} are plain).
  "botBrowser.page.privateTitle": "已拦截：没有获准的本机或内网地址",
  "botBrowser.page.privateBody":
    "{host} 指向这台电脑、内网地址或局域网里的设备。Bot 要打开内网页面（包括解析到内网 IP 的内部域名、路由器管理页等）时会先请你确认（可仅本次允许，或记住并随时撤销）；云元数据地址、Pi Bot 自身内部服务、未确认的内网地址和接管时手动输入的本机地址都不会打开。",
  "botBrowser.page.notListedTitle": "已拦截：这个网站不在只允许访问的列表里",
  "botBrowser.page.notListedBody":
    "联网设置只允许访问列表里的网站，{host} 不在其中。需要的话，在设置 · 权限 · 联网里把它加进去。",
  "botBrowser.page.failedTitle": "打不开这个网址",
  "botBrowser.page.failedBody": "{host} 没有打开（{error}）。检查网址和代理设置后再试一次。",
} as const;

export const botBrowserEn: { [K in keyof typeof botBrowserZh]: string } = {
  "botBrowser.title": "{name}'s browser",
  "botBrowser.live": "Live",
  "botBrowser.youDrive": "You're in control",
  "botBrowser.connecting": "Connecting",
  "botBrowser.wide": "Wide",
  "botBrowser.narrow": "Narrow",
  "botBrowser.close": "Hide",
  "botBrowser.fullscreen": "Full screen",
  "botBrowser.exitFullscreen": "Exit full screen",
  "botBrowser.escHint": "Esc to exit",
  "botBrowser.tabs": "Tabs",
  "botBrowser.untitled": "New tab",
  "botBrowser.address": "Address",
  "botBrowser.addressEdit": "Type an address and press Enter",
  "botBrowser.back": "Back",
  "botBrowser.reload": "Reload",
  "botBrowser.loading": "Loading",
  "botBrowser.takeover": "Take over",
  "botBrowser.handBack": "Let {name} continue",
  "botBrowser.takeoverBanner":
    "You've taken over the browser. Nothing you do is screenshotted or sent to the model; {name} is waiting for you.",
  "botBrowser.takeoverWindowBanner":
    "The page is open in its own window. Use it there like any browser, then choose “Let {name} continue”. Nothing you do is sent to the model.",
  "botBrowser.showWindow": "Show window",
  "botBrowser.overlay.label": "{name}'s controls",
  "botBrowser.overlay.working": "Using the browser",
  "botBrowser.overlay.waiting": "Waiting for you",
  "botBrowser.overlay.step": "step {step}",
  "botBrowser.overlay.takeOver": "Take over",
  "botBrowser.overlay.stop": "Stop",
  "botBrowser.overlay.youDrive": "You're in control",
  "botBrowser.overlay.pausedAt": "{name} paused at step {step}",
  "botBrowser.overlay.paused": "{name} is waiting for you",
  "botBrowser.overlay.endTask": "Stop",
  "botBrowser.overlay.continue": "Let {name} continue",
  "googleCompat.title": "Google compatibility mode",
  "googleCompat.offNote":
    "Google doesn't allow signing in to a Google account from embedded browsers. When on, {name}'s browser presents itself as Firefox on Google's sites only, so Google allows the sign-in; other sites are unchanged.",
  "googleCompat.onNote":
    "On (default): this Bot's browser presents itself as Firefox on Google's sites so Google allows signing in; other sites are unchanged. You can turn it off any time.",
  "googleCompat.confirmTitle": "Turn on Google compatibility mode for {name}?",
  "googleCompat.confirmBody":
    "When on, {name}'s browser presents itself as another browser (Firefox) on Google's sites (google.com and its subdomains) so that Google allows signing in. Other sites are not affected. Google may stop accepting this at any time. You can turn it off any time in the profile panel under Permissions.",
  "googleCompat.turnOn": "Turn on",
  "googleCompat.cancel": "Cancel",
  "googleCompat.bannerButton": "Turn on compatibility mode and try again",
  "googleCompat.officialButton": "Use official Google connection",
  "botBrowser.googleSigninRefused":
    "Google doesn't allow signing in from the Bot browser. Turn on Google compatibility mode to try again, or use the official Google connection.",
  "botBrowser.googleSigninRefusedCompatOn":
    "Google still declined sign-in with compatibility mode on. Use Pi Bot's official Google connection for Google services, or sign in with another option.",
  "botBrowser.takeoverStatus": "Taken over for {time} · Sign-ins stay in {name}'s browser",
  "botBrowser.statusWorking": "{name} is using the browser",
  "botBrowser.statusIdle": "{name} is done with the browser · Pages close after 10 minutes unused",
  "botBrowser.statusSleeping":
    "Pages closed to save memory · They come back when {name} uses the browser",
  "botBrowser.statusRecording": "Recording · Only this browser; password fields are never recorded",
  "botBrowser.footnote":
    "Up to 2 frames per second in the sidebar, 5 when enlarged or taken over, none while hidden · Separate from your browser, with none of your sign-ins",
  "botBrowser.emptyTitle": "{name} isn't using the browser right now.",
  "botBrowser.emptyBody":
    "When it opens a web page, a live view shows up here and you can take over at any time.",
  "botBrowser.waitingFrame": "Getting the view…",
  "botBrowser.loadFailed":
    "This page didn't load ({error}), so the view shows a blank error page. Check the network or proxy settings, then reload.",
  "botBrowser.loadBlocked":
    "Pi Bot stopped this page ({error}), so the view shows a blank error page. Try reloading; if that doesn't help, check the network settings.",
  "botBrowser.reloadPage": "Reload",
  "botBrowser.paused": "View paused",
  "botBrowser.unavailable": "The browser view isn't available on this computer yet.",
  "botBrowser.failed": "That didn't work. Try again in a moment.",
  "botBrowser.notTakenOver": "Take over first to use the page.",
  "botBrowser.invalidAddress": "Only http and https addresses can be opened.",
  "botBrowser.view": "{name}'s browser view",
  "botBrowser.pill": "Browser",
  "botBrowser.audit.takeover": "You took over the browser for {minutes} min ({domain})",
  "botBrowser.audit.handedBack": "Handed back",
  "botBrowser.audit.cleared": "Cleared the Bot browser's data",
  "botBrowser.audit.clearedResult": "Cleared",
  "botBrowser.closeTab": "Close tab “{title}”",
  "botBrowser.closeTabRecording":
    "Teaching in progress: finish recording before closing the last tab",
  "botBrowser.audit.tabClosed": "You closed a Bot browser tab ({domain})",
  "botBrowser.audit.tabClosedResult": "Closed",
  "botBrowser.audit.localOpened": "You opened the local service {target} in the Bot browser",
  "botBrowser.audit.localOpenedResult": "Opened",
  "botBrowser.audit.open": "Open in Bot browser",
  "botBrowser.audit.userOpened": "You opened an address in the Bot browser ({domain})",
  "botBrowser.audit.userBrowser": "Opened a page in your {browser} ({domain})",
  "botBrowser.audit.userBrowserDebugger": "{purpose} in your {browser} ({domain})",
  "botBrowser.audit.debuggerPurpose.keys": "Pressed a shortcut",
  "botBrowser.audit.debuggerPurpose.upload": "Uploaded files",
  "botBrowser.audit.debuggerPurpose.wait_request": "Waited for a page request",
  "botBrowser.audit.debuggerPurpose.type_trusted": "Typed text as trusted input",
  "botBrowser.newTab": "New tab",
  "botBrowser.sleeping": "Asleep · click to restore",
  "botBrowser.sleepingBody":
    "Idle pages were closed to save memory; the tabs are remembered. Click, take over, or let the Bot use the browser to bring them back as they were.",
  "botBrowser.sleepingTab": "Asleep: {title}",
  "botBrowser.waking": "Restoring…",
  "botBrowser.botActing": "{name} is using this tab; reload or go back in a moment",
  "botBrowser.openBlank": "Open a new tab",
  "botBrowser.data.title": "{name}'s browser",
  "botBrowser.data.note":
    "Separate browsing data, apart from your browser and other Bots. Clearing removes sign-ins, cookies, site storage and cache.",
  "botBrowser.data.clear": "Clear browsing data",
  "botBrowser.data.confirm":
    "Clear all sign-ins and site data in {name}'s browser? Open pages close. This can't be undone.",
  "botBrowser.data.confirmButton": "Clear",
  "botBrowser.data.cancel": "Cancel",
  "botBrowser.data.cleared": "Cleared.",
  "botBrowser.data.busy": "Taken over or recording; clear it after that ends.",
  "botBrowser.notice.handBack": "{took} · Handed back to {name}",
  "botBrowser.notice.handBackSites": "{took} (visited {sites}) · Handed back to {name}",
  "botBrowser.notice.handBackSignedIn": "{took} (signed in to {sites}) · Handed back to {name}",
  "browserExtension.install.title": "Let the Bot use your {browser}?",
  "browserExtension.unsupported.title": "Used the Bot browser this time",
  "browserExtension.unsupported.description":
    "{browser} can't install the Pi Bot extension, so your {browser} sign-ins weren't available.",
  "browserExtension.unsupported.descriptionUnknown":
    "Your default browser can't install the Pi Bot extension, so the Bot browser was used instead.",
  "browserExtension.unsupported.recommend":
    "You also have {browser}: install the extension so Bots can use your {browser} sign-ins.",
  "browserExtension.unsupported.installIn": "Install extension in {browser}",
  "browserExtension.unsupported.noOther":
    "The extension supports Chrome, Firefox, Edge, and Brave.",
  "browserExtension.update.required": "The Pi Bot extension needs an update to complete that step.",
  "browserExtension.update.how": "Update",
  "browserExtension.update.needsApproval":
    "Your browser updated the Pi Bot extension. Choose “Re-enable” on the extensions page to accept the new permission.",
  "browserExtension.update.openPage": "Open extensions page",
  "browserExtension.notResponding.line":
    "The Pi Bot extension in your browser didn't respond, so that step didn't finish.",
  "browserExtension.notResponding.lineNamed":
    "The Pi Bot extension in {browser} didn't respond, so that step didn't finish.",
  "browserExtension.notResponding.reconnect": "Reconnect and try again",
  "browserExtension.notResponding.connecting": "Reconnecting…",
  "browserExtension.notResponding.connected": "Reconnected. Trying again.",
  "browserExtension.notResponding.connectedManual":
    "Reconnected. You can ask the Bot to try again.",
  "browserExtension.notResponding.failed":
    "Still not connected: check that the browser is open and the Pi Bot extension is enabled, then try again.",
  "browserExtension.dialogOpen.line":
    "A dialog in your browser is blocking the Bot's tab. Close it to continue.",
  "browserExtension.dialogOpen.show": "Show that window and try again",
  "browserExtension.dialogOpen.shown": "Brought to the front. Close the dialog to continue.",
  "browserExtension.dialogOpen.failed":
    "Couldn't bring that window forward. Find it in your browser and close the dialog.",
  "browserExtension.install.description":
    "With the extension, Bots can use your existing sign-ins in your browser. They work in their own Pi Bot tab group and follow your permissions when submitting forms. This task continues in the Bot browser.",
  "browserExtension.install.step.open": "Open Pi Bot Browser’s store page in {browser}",
  "browserExtension.install.step.add": "Choose the store’s add or install button",
  "browserExtension.install.step.addFirefox":
    "Choose “Add to Firefox”, then allow website access from the extension button",
  "browserExtension.install.step.connect": "It connects by itself; later tasks use your browser",
  "browserExtension.install.open": "Open the store page",
  "browserExtension.install.again": "Open it again",
  "browserExtension.install.useBot": "Keep using the Bot browser",
  "browserExtension.install.close": "Got it",
  "browserExtension.install.waiting":
    "The store page is open in {browser}. This changes to connected once the extension is added.",
  "browserExtension.install.success": "Your {browser} is connected",
  "browserExtension.install.successNote":
    "Pi Bot will use it from now on. Change this in Settings › Browser.",
  "browserExtension.install.failed": "The extension hasn’t connected yet",
  "browserExtension.install.failedNote":
    "If you added it, check that its toolbar button says Connected, or open the store page again. This task continues in the Bot browser.",
  "browserExtension.install.never": "Don’t ask again",
  "botBrowser.notice.tookUnderMinute": "You took over for less than a minute",
  "botBrowser.notice.tookMinutes": "You took over for {minutes} min",
  "botBrowser.notice.tookHours": "You took over for {hours} h {minutes} min",
  "botBrowser.notice.siteSeparator": ", ",
  "botBrowser.notice.someone": "the Bot",
  "botBrowser.page.privateTitle": "Blocked: a local or private address that wasn't allowed",
  "botBrowser.page.privateBody":
    "{host} points to this computer, an intranet address, or a device on your local network. Before the Bot opens a private-network page (including internal domains that resolve to a private IP or a router admin page), it asks for your approval (allow for this task or remember and revoke anytime). Cloud metadata endpoints, Pi Bot's own internal services, unapproved private addresses, and local addresses typed during a takeover remain blocked.",
  "botBrowser.page.notListedTitle": "Blocked: this website isn't on the allowed list",
  "botBrowser.page.notListedBody":
    "Network settings only allow the websites on the list, and {host} isn't one of them. You can add it in Settings · Permissions · Network.",
  "botBrowser.page.failedTitle": "This address couldn't be opened",
  "botBrowser.page.failedBody":
    "{host} didn't open ({error}). Check the address and proxy settings, then try again.",
};
