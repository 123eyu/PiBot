export const judgmentEn = {
  "settings.judgment": "Judgment model (Jev)",
  "judgment.intro":
    "Jev is an optional lightweight judgment model that assists Pi Bot in the background — assessing risk, catching privacy or drift before sending, and cutting down low-risk approval prompts. Pi Bot works normally without it.",
  "judgment.aboutSafety":
    "Safety check: flags risky steps, privacy leaks, and altered drafts before they run or send.",
  "judgment.aboutQuiet":
    "Less interruption: lets eligible low-risk reads, topic-folder writes, web reads, and sandboxed read-only or test commands skip popups (always logged).",
  "judgment.aboutOptional":
    "Completely optional: off by default, requires a TypeSafe API key, and falls back gracefully anytime.",
  "judgment.master": "Enable judgment model",
  "judgment.disclosure":
    "When enabled, selected checks can send small excerpts of messages, draft text, tool descriptions or page summaries to TypeSafe in the United States. TypeSafe says customer requests are not used to train models. Screenshots are not sent. Turn this switch off at any time to stop requests.",
  "judgment.autoAllow": "Automatically allow low-risk operations",
  "judgment.autoDisclosure":
    "When enabled, low-risk reads, writes inside the Bot's own topic folder, reads of allowed websites, read-only or build/test commands confined inside the sandbox, and commands that must run outside the sandbox and whose effect Pi Bot can't tell (such as a script) may skip confirmation when Jev is highly confident and finds no side-effect risk. Jev sees only the program names, website domains and a few traits, never the full command, paths or script contents. Every auto-allowed step is logged in Records and shown on the work receipt with a one-click option to ask again. After reading web pages or messages, commands outside the sandbox always ask. Outside-workplace writes, deletion, publishing, payments, installation, system settings, and protected operations are never auto-allowed. Turn this switch off here at any time.",
  "judgment.screenshots": "Send screenshots for judgment",
  "judgment.screenshotDisclosure":
    "Screen checks may send images of your computer or phone screen to TypeSafe. Screens can include private information. Turn this switch off here at any time.",
  "judgment.enableFirst": "Enable the judgment model first",
  "judgment.consentEnabled":
    "Allow selected checks to send short excerpts to TypeSafe in the United States.",
  "judgment.consentAutoAllow":
    "Allow eligible low-risk actions to proceed without asking you first.",
  "judgment.consentScreenshots": "Allow screen checks to send screenshots to TypeSafe.",
  "judgment.confirm": "I understand, enable",
  "judgment.cancel": "Cancel",
  "judgment.key": "TypeSafe API key",
  "judgment.keySaved": "Key saved",
  "judgment.keyMissing": "No key saved",
  "judgment.saveKey": "Save key",
  "judgment.clearKey": "Remove key",
  "judgment.phoneShare": "Also use on my phone",
  "judgment.phoneShareNote":
    "The key travels only over this phone’s encrypted paired session, never shown or logged. Only when no host is reachable and phone fallback routing is enabled may the phone call TypeSafe. Turning off sharing, Jev or phone fallback routing clears the key at the phone’s next sync; unpairing clears it too. The phone also deletes it after 14 days without syncing with this computer.",
  "judgment.phoneShareConfirm":
    "Share your TypeSafe key with this phone? The key will be stored in the phone’s secure storage. When neither the computer nor a resident host is reachable, the phone sends the request text and the names of the tools it has to TypeSafe in the United States, to decide what it can do on its own. If the phone does not sync with this computer for 14 days, it deletes the key. To take it back, turn this switch off or revoke the phone on the Devices page.",
  "judgment.phoneShareConfirmAction": "Share the key",
  "judgment.phoneShareEmpty": "Pair a phone on the Devices page first.",
  "judgment.phoneFallbackNote":
    "Only when neither the computer nor a resident host is reachable: the phone sends the request text and its available tool names to TypeSafe in the United States. No history, files or secrets are sent. Changes reach the phone on its next sync.",
  "judgment.test": "Test connection",
  "judgment.testNote": "Sends only a synthetic question to TypeSafe; requires the master switch.",
  "judgment.usage": "Last 7 days (UTC)",
  "judgment.usageRow": "{calls} requests · {characters} characters",
  "judgment.pending": "Awaiting bilingual evaluation",
  "judgment.pendingSection": "Still being evaluated",
  "judgment.pendingSummary":
    "{count} more checks can be turned on once they pass testing in Chinese and English",
  "judgment.pendingSummary.one":
    "{count} more check can be turned on once it passes testing in Chinese and English",
  "judgment.level.low": "Sends very little",
  "judgment.level.medium": "Sends short excerpts",
  "judgment.level.high": "Sends more content",
  "judgment.loading": "Loading judgment settings…",
  "judgment.unavailable": "Connect to your computer to change these settings.",
  "judgment.failed": "Could not update settings. Try again.",
  "judgment.outcome.ok": "Connection successful",
  "judgment.outcome.unknown": "No confident answer",
  "judgment.outcome.disabled": "Judgment model is off",
  "judgment.outcome.no_key": "Enter a TypeSafe key",
  "judgment.outcome.unsupported": "Provider not supported",
  "judgment.outcome.timeout": "Connection timed out",
  "judgment.outcome.cancelled": "Cancelled",
  "judgment.outcome.busy": "Judgment service is busy",
  "judgment.outcome.invalid": "Unexpected provider response",
  "judgment.outcome.network": "Unable to reach TypeSafe",
  "judgment.outcome.authentication": "TypeSafe rejected the key",
  "judgment.outcome.rate_limit": "TypeSafe rate limit reached",
  "judgment.outcome.provider_error": "TypeSafe could not answer",
  "judgment.outcome.storage_error": "Unable to access saved key",
  "judgment.outcome.recovery.authentication":
    "This TypeSafe key was rejected. Replace or remove the key above; Pi Bot continues working normally without Jev.",
  "judgment.outcome.recovery.rate_limit":
    "TypeSafe rate limit or quota was reached. Wait a moment and test again; Pi Bot continues working normally without Jev.",
  "judgment.outcome.recovery.network":
    "Cannot reach TypeSafe right now. Check your network and test again; Pi Bot continues working normally without Jev.",
  "judgment.outcome.recovery.provider_error":
    "TypeSafe is temporarily unavailable. Try again later; Pi Bot continues working normally without Jev.",
  "judgment.outcome.recovery.timeout":
    "TypeSafe did not answer in time. Try testing again; Pi Bot automatically falls back when Jev is slow.",
  "policy.reason.jev_review_recommended": "Jev recommends an additional human review",
  "policy.reason.jev_auto_allowed": "Jev judged this low-risk and allowed it automatically",
  "policy.reason.jev_skipped_danger":
    "High-risk or protected action: skipped Jev auto-allow; your confirmation is required",
  "policy.reason.jev_reviewed_keep_ask":
    "Reviewed by Jev; confirmation kept under current safety rules",
  "facts.value.jev_review_recommended": "Jev recommends an additional human review",
  "facts.value.jev_risk_review": "Jev risk check: confirm before running",
  "facts.value.jev_risk_refuse": "Jev risk check: high concern — inspect carefully before allowing",
  "facts.value.jev_risk_delete": "Risk label: may delete existing data",
  "facts.value.jev_risk_overwrite": "Risk label: may overwrite existing files",
  "facts.value.jev_risk_send": "Risk label: sends content externally",
  "facts.value.jev_risk_credentials": "Risk label: touches keys or credentials",
  "facts.value.jev_risk_money": "Risk label: may spend money",
  "facts.value.jev_risk_system": "Risk label: changes system settings",
  "facts.value.jev_risk_install": "Risk label: installs software",
  "judgment.receipt.autoAllowed":
    "Jev judged {count} low-risk actions and allowed them automatically",
  "judgment.receipt.autoAllowed.one":
    "Jev judged {count} low-risk action and allowed it automatically",
  "judgment.receipt.askNextTime": "Always ask for this type",
  "judgment.receipt.askNextTimeDone": "Will ask next time",
  "judgment.draft.blocked.changed":
    "Blocked before sending: Jev detected that the outgoing text differs in meaning from the draft you confirmed.",
  "judgment.draft.blocked.privacy":
    "Blocked before sending: Jev detected private information, a phone/ID number, or a secret in this draft.",
  "judgment.draft.blocked.fabricated":
    "Blocked before sending: Jev detected claims or facts not provided in your request.",
  "judgment.group.stallNotice":
    "Automatic replies paused: Jev detected members repeating themselves without new progress. Send a message or tap Continue when ready.",
  "audit.kind.judgment.sent": "Judgment request sent",
} as const;
export const judgmentZh: { [K in keyof typeof judgmentEn]: string } = {
  "settings.judgment": "判断模型（Jev）",
  "judgment.intro":
    "Jev 是一个可选的轻量辅助判断模型，在后台帮 Pi Bot 评估操作风险、发送前拦下隐私泄露或改写跑偏，并减少低风险确认弹窗。不启用也完全不影响 Pi Bot 正常使用。",
  "judgment.aboutSafety":
    "安全把关：在执行命令或发送草稿前做风险与隐私复核，发现异常及时提醒或拦截。",
  "judgment.aboutQuiet":
    "减少打扰：低风险读取、话题文件夹内写入、网页只读以及沙箱内只读/测试命令可自动放行，每笔仍留记录、可一键恢复询问。",
  "judgment.aboutOptional":
    "完全可选：默认关闭，需要填写 TypeSafe API Key 才会生效，随时关闭或断网都不影响主流程。",
  "judgment.master": "启用判断模型",
  "judgment.disclosure":
    "启用后，选定场景可能会把少量消息、草稿、工具说明或网页摘要发送至美国 TypeSafe。TypeSafe 表示不使用客户请求训练模型。不会发送截图。随时关闭此开关即可停止请求。",
  "judgment.autoAllow": "低风险操作自动放行",
  "judgment.autoDisclosure":
    "开启后，低风险读取、Bot 自己话题文件夹内写入、已允许网站读取，完全限制在沙箱内的无外网只读/测试命令，以及必须在沙箱外运行、Pi Bot 看不出会改什么的命令（比如脚本），在 Jev 高置信且无副作用风险时可跳过确认。Jev 只看到程序名、网站域名和几项特征，看不到命令全文、路径和脚本内容。每次自动放行都会写入记录并在工作收据里显示，可一键恢复每次询问。看过网页或消息之后，沙箱外的命令一律先问。工作区外写入、删除、发布、付款、安装软件、改系统设置和受保护操作绝不会自动放行。可随时在此关闭。",
  "judgment.screenshots": "发送截图用于判断",
  "judgment.screenshotDisclosure":
    "画面判断可能把电脑或手机的截图发送给 TypeSafe，截图可能含有隐私。可在此随时关闭。",
  "judgment.enableFirst": "先启用判断模型",
  "judgment.consentEnabled": "允许选定的场景将少量内容发送至美国 TypeSafe。",
  "judgment.consentAutoAllow": "允许符合条件的低风险操作直接进行，无需先问你。",
  "judgment.consentScreenshots": "允许画面判断将截图发送给 TypeSafe。",
  "judgment.confirm": "我已了解，开启",
  "judgment.cancel": "取消",
  "judgment.key": "TypeSafe API Key",
  "judgment.keySaved": "已保存密钥",
  "judgment.keyMissing": "未保存密钥",
  "judgment.saveKey": "保存密钥",
  "judgment.clearKey": "移除密钥",
  "judgment.phoneShare": "也给手机用",
  "judgment.phoneShareNote":
    "Key 仅经此手机的加密配对会话下发，不显示、不进日志。只有主机均不可达且已开启手机兜底分流时，手机才会调用 TypeSafe。关闭共享、Jev 或手机兜底分流后，手机下次同步即清除 Key；解除配对也会清除。手机 14 天没和这台电脑同步也会删除 Key。",
  "judgment.phoneShareConfirm":
    "把 TypeSafe Key 共享给这台手机？Key 会存进手机的安全存储。电脑和常驻主机都连不上时，手机会把请求文字和它能用的工具名称发给美国的 TypeSafe，判断哪些事能自己做。手机 14 天没和这台电脑同步，就会删除 Key。要收回，关掉这个开关，或在设备页撤销这台手机。",
  "judgment.phoneShareConfirmAction": "共享 Key",
  "judgment.phoneShareEmpty": "请先在设备页配对手机。",
  "judgment.phoneFallbackNote":
    "仅在电脑和常驻主机均不可达时，手机将请求文字和可用工具名称发送至美国 TypeSafe，不发送历史、文件或密钥。改动在手机下次同步后生效。",
  "judgment.test": "测试连接",
  "judgment.testNote": "只发送一条合成问题给 TypeSafe；需要先打开总开关。",
  "judgment.usage": "最近 7 天（UTC）",
  "judgment.usageRow": "{calls} 次请求 · {characters} 字符",
  "judgment.pending": "还在评测",
  "judgment.pendingSection": "还在评测",
  "judgment.pendingSummary": "还有 {count} 项，中英文测试通过后才能打开",
  "judgment.pendingSummary.one": "还有 {count} 项，中英文测试通过后才能打开",
  "judgment.level.low": "发出的内容很少",
  "judgment.level.medium": "会发出少量内容",
  "judgment.level.high": "会发出较多内容",
  "judgment.loading": "正在读取判断模型设置…",
  "judgment.unavailable": "连接电脑后即可修改设置。",
  "judgment.failed": "更新设置失败，请重试。",
  "judgment.outcome.ok": "连接成功",
  "judgment.outcome.unknown": "没有足够置信度的答案",
  "judgment.outcome.disabled": "判断模型未启用",
  "judgment.outcome.no_key": "请输入 TypeSafe Key",
  "judgment.outcome.unsupported": "暂不支持该提供方",
  "judgment.outcome.timeout": "连接超时",
  "judgment.outcome.cancelled": "已取消",
  "judgment.outcome.busy": "判断服务正忙",
  "judgment.outcome.invalid": "提供方响应格式异常",
  "judgment.outcome.network": "无法连接 TypeSafe",
  "judgment.outcome.authentication": "TypeSafe 拒绝了密钥",
  "judgment.outcome.rate_limit": "TypeSafe 请求过于频繁",
  "judgment.outcome.provider_error": "TypeSafe 未能回答",
  "judgment.outcome.storage_error": "无法读取保存的密钥",
  "judgment.outcome.recovery.authentication":
    "TypeSafe 拒绝了这个密钥。请在上方替换或移除密钥；没有 Jev 时 Pi Bot 仍可正常使用。",
  "judgment.outcome.recovery.rate_limit":
    "已达到 TypeSafe 额度或频率上限。请稍后再测试；没有 Jev 时 Pi Bot 仍可正常使用。",
  "judgment.outcome.recovery.network":
    "当前连不上 TypeSafe。请检查网络后重试；断网期间 Pi Bot 仍可正常使用。",
  "judgment.outcome.recovery.provider_error":
    "TypeSafe 服务暂时异常。请稍后再试；期间 Pi Bot 仍可正常使用。",
  "judgment.outcome.recovery.timeout":
    "TypeSafe 响应超时。请稍后再试；运行时超时会自动退回默认行为。",
  "policy.reason.jev_review_recommended": "Jev 建议进一步人工确认",
  "policy.reason.jev_auto_allowed": "Jev 判断为低风险，已自动放行",
  "policy.reason.jev_skipped_danger": "高风险或受保护操作：已跳过判断模型自动放行，必须由你确认",
  "policy.reason.jev_reviewed_keep_ask": "已由判断模型复核，按当前规则保留人工确认",
  "facts.value.jev_review_recommended": "Jev 建议进一步人工确认",
  "facts.value.jev_risk_review": "Jev 风险提示：建议确认后再执行",
  "facts.value.jev_risk_refuse": "Jev 风险提示：存在较高风险，请仔细核对后再决定",
  "facts.value.jev_risk_delete": "风险标签：可能删除已有数据",
  "facts.value.jev_risk_overwrite": "风险标签：可能覆盖已有文件",
  "facts.value.jev_risk_send": "风险标签：对外发送内容",
  "facts.value.jev_risk_credentials": "风险标签：涉及密钥或凭据",
  "facts.value.jev_risk_money": "风险标签：可能产生费用",
  "facts.value.jev_risk_system": "风险标签：修改系统设置",
  "facts.value.jev_risk_install": "风险标签：安装软件",
  "judgment.receipt.autoAllowed": "Jev 判断为低风险，已自动放行 {count} 项",
  "judgment.receipt.autoAllowed.one": "Jev 判断为低风险，已自动放行 {count} 项",
  "judgment.receipt.askNextTime": "以后这类都问我",
  "judgment.receipt.askNextTimeDone": "已恢复每次询问",
  "judgment.draft.blocked.changed":
    "发送前已拦截：Jev 检测到待发送内容与你确认的稿子意思不一致，请核对后再决定。",
  "judgment.draft.blocked.privacy":
    "发送前已拦截：Jev 检测到内容里可能包含手机号、证件号、密钥或个人隐私。",
  "judgment.draft.blocked.fabricated":
    "发送前已拦截：Jev 检测到稿件里包含你未提供的事实或经历，请核对后再发。",
  "judgment.group.stallNotice":
    "已自动停下等你确认：Jev 检测到成员之间在来回重复、没有新进展。发一条消息或点击继续即可恢复。",
  "audit.kind.judgment.sent": "已发送判断请求",
};
