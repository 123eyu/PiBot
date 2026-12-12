// iPhone: verification codes through a Shortcuts automation, and what iPhone cannot read at all.
export const phoneSmsShortcutZh = {
  phoneDataSmsIosHint: "通过快捷指令把验证码交给 Pi Bot：{status}",
  smsShortcutStatusNone: "未添加",
  smsShortcutStatusAdded: "已添加，未测试",
  smsShortcutStatusTested: "已测试通过",
  smsShortcutSetup: "设置快捷指令",
  smsShortcutTitle: "用快捷指令接收验证码",
  smsShortcutLead:
    "iPhone 不允许 App 读取短信。系统的「快捷指令」可以在收到验证码短信时，只把验证码交给 Pi Bot。需要你自己设置一次，大约一分钟。",
  smsShortcutStatus: "状态",
  smsShortcutStep1Title: "1. 添加快捷指令",
  smsShortcutStep1:
    "点下面的按钮，在打开的页面里选「添加快捷指令」。它叫「{name}」，只从信息里取出 4–8 位验证码，再打开 Pi Bot。",
  smsShortcutAdd: "添加快捷指令",
  smsShortcutStep2Title: "2. 新建自动化",
  smsShortcutStep2: "打开「快捷指令」App，点底部的「自动化」，再点右上角「+」，选择「信息」。",
  smsShortcutOpenShortcuts: "打开快捷指令",
  smsShortcutStep3Title: "3. 只在收到验证码时运行",
  smsShortcutStep3:
    "「信息包含」填「验证码」。如果你也会收到英文验证码，再建一个自动化，填「code」。",
  smsShortcutStep4Title: "4. 设为立即运行",
  smsShortcutStep4: "选「立即运行」（不要选「运行前确认」），点「下一步」，选择「{name}」。",
  smsShortcutStep5Title: "5. 测试一下",
  smsShortcutStep5:
    "回到这里点「我已设置好」，再点「测试」：快捷指令会带着一条测试验证码打开 Pi Bot。想确认自动化本身，可以给自己发一条含「验证码 123456」的信息。",
  smsShortcutDone: "我已设置好",
  smsShortcutTest: "测试",
  smsShortcutTestHint: "测试的验证码不会交给任何 Bot。",
  smsShortcutOpenFailed: "没能打开，请先完成第 1 步再试",
  smsShortcutPrivacy:
    "快捷指令只把验证码和发件号码交给 Pi Bot。只有正在等验证码的 Bot（或五分钟内开始等的 Bot）会拿到验证码和号码后四位；验证码只留在内存里，从不保存。",
  smsCodeDelivered: "已把验证码交给正在等待的 Bot",
  smsCodeHeld: "现在没有 Bot 在等验证码；五分钟内有 Bot 来要就交给它，否则丢弃",
  smsCodeTested: "测试通过：快捷指令能把验证码交给 Pi Bot",
  smsCodeInvalid: "这个链接里没有有效的验证码，已丢弃",
  smsCodeUnsupported: "这台手机不通过快捷指令接收验证码，已丢弃",
  phoneDataNotificationsIos:
    "iPhone 不允许 App 读取通知，所以无法打开。想让 Bot 处理某条通知，可以把内容复制或分享给 Pi Bot 里的 Bot。",
  phoneDataCallsIos:
    "iPhone 不允许 App 读取通话记录，所以无法打开。想让 Bot 处理某个来电，可以直接把情况告诉 Bot。",
  phoneDataMediaMore: "选择更多照片",
  phoneDataMediaMoreFailed: "没能打开照片选择，可以到系统设置里更改",
};
export const phoneSmsShortcutEn: Record<keyof typeof phoneSmsShortcutZh, string> = {
  phoneDataSmsIosHint: "Codes reach Pi Bot through a Shortcut: {status}",
  smsShortcutStatusNone: "not added",
  smsShortcutStatusAdded: "added, not tested",
  smsShortcutStatusTested: "tested",
  smsShortcutSetup: "Set up the Shortcut",
  smsShortcutTitle: "Codes through a Shortcut",
  smsShortcutLead:
    "iPhone doesn't let apps read messages. The Shortcuts app can hand just the code to Pi Bot when a code message arrives. You set it up once; it takes about a minute.",
  smsShortcutStatus: "Status",
  smsShortcutStep1Title: "1. Add the shortcut",
  smsShortcutStep1:
    "Tap the button below and choose Add Shortcut on the page that opens. It is called “{name}”: it only picks the 4–8 character code out of a message, then opens Pi Bot.",
  smsShortcutAdd: "Add shortcut",
  smsShortcutStep2Title: "2. Create an automation",
  smsShortcutStep2:
    "Open the Shortcuts app, tap Automation at the bottom, tap + at the top right and choose Message.",
  smsShortcutOpenShortcuts: "Open Shortcuts",
  smsShortcutStep3Title: "3. Run it only for codes",
  smsShortcutStep3:
    "Set Message Contains to “code”. If you also get codes in Chinese, add a second automation with “验证码”.",
  smsShortcutStep4Title: "4. Run immediately",
  smsShortcutStep4:
    "Choose Run Immediately (not Run After Confirmation), tap Next and pick “{name}”.",
  smsShortcutStep5Title: "5. Test it",
  smsShortcutStep5:
    "Come back here, tap I've set it up, then Test: the shortcut opens Pi Bot with a test code. To check the automation itself, send yourself a message with “code 123456”.",
  smsShortcutDone: "I've set it up",
  smsShortcutTest: "Test",
  smsShortcutTestHint: "A test code never reaches any Bot.",
  smsShortcutOpenFailed: "Couldn't open it. Finish step 1, then try again",
  smsShortcutPrivacy:
    "The shortcut hands only the code and the sender to Pi Bot. Only a Bot waiting for a code (or one that starts waiting within 5 minutes) gets the code and the sender's last four digits; the code stays in memory and is never saved.",
  smsCodeDelivered: "Code handed to the waiting Bot",
  smsCodeHeld:
    "No Bot is waiting for a code. If one asks within 5 minutes it gets this code; otherwise it's discarded",
  smsCodeTested: "Test passed: the Shortcut can hand codes to Pi Bot",
  smsCodeInvalid: "No valid code in this link; discarded",
  smsCodeUnsupported: "This phone doesn't take codes from a Shortcut; discarded",
  phoneDataNotificationsIos:
    "iPhone doesn't let apps read notifications, so this can't be turned on. To have a Bot handle one, copy or share its content to your Bot in Pi Bot.",
  phoneDataCallsIos:
    "iPhone doesn't let apps read the call log, so this can't be turned on. To have a Bot handle a call, just tell your Bot about it.",
  phoneDataMediaMore: "Select more photos",
  phoneDataMediaMoreFailed: "Couldn't open the photo picker; you can change it in Settings",
};
