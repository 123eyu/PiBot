/** External agents: role-picker category, create dialog, settings page, profile, errors. */
export const externalAgentsZh = {
  "externalAgents.memory.share": "把关于你的记忆发给这个 Agent",
  "externalAgents.memory.note":
    "发送「关于你」范围的记忆条目，不含 Bot、群或项目的私有记忆。接收方是这个 Agent 程序，它会再把条目发给它的模型服务商。默认关闭；关闭后不再发送，已经发送的内容无法收回。",
  "externalAgents.memory.scopedShare": "共享这个 Bot 和当前话题的相关记忆",
  "externalAgents.memory.scopedNote":
    "将这个 Bot 自己的、当前群和当前项目的相关记忆发送给 Agent 及它的模型服务商。不会共享其他 Bot 或群的记忆；默认关闭，关闭后不再发送但无法收回之前发送的内容。",
  "externalAgents.memory.extractionNote":
    "使用 Pi Bot 配置的记忆模型，从 Pi Bot 中保存的聊天整理新的记忆候选，须确认后才保存。不读取外部 Agent 的历史对话。默认关闭。",
  "externalAgents.category": "外部 Agent",
  "externalAgents.categoryHint":
    "外部 Agent 是你电脑上已经装好的编程助手，在 Pi Bot 里作为 Bot 使用。",
  "externalAgents.detectAgain": "重新检测",
  "externalAgents.detecting": "正在查看这台电脑上装了哪些……",
  "externalAgents.detectFailed": "没能查看这台电脑上的程序，请稍后重试。",
  "externalAgents.retry": "再试一次",
  "externalAgents.privacyNote":
    "Pi Bot 在启动后不久和你打开这一类时查看这些程序装没装（只看程序路径和版本），不读它们的账号和对话。",
  "externalAgents.installed": "已安装",
  "externalAgents.notInstalled": "未安装",
  "externalAgents.installHelp": "安装说明",
  "externalAgents.notFound": "未在这台电脑上找到",
  "externalAgents.preview": "开发预览",
  "externalAgents.agentNote.dsh":
    "DeepSeek 仍把 DeepSeek Harness 标为开发预览，版本之间可能不兼容，遇到问题先更新到最新版。第一次用前在终端运行 dsh web，在「设置 → 模型」里给要用的模型服务（如 DeepSeek、OpenRouter）填好 API 密钥并点「保存」。只放在终端环境变量里的密钥，Pi Bot 启动的 DeepSeek Harness 读不到。Pi Bot 不读、不保存这些密钥。",
  "externalAgents.agentSandboxNote.dsh":
    "在 Pi Bot 的沙箱里运行，不逐条询问：只能改这个话题的工作文件夹、只能连上面列出的网站；被沙箱挡住的命令，Pi Bot 会弹审批卡问你要不要代它执行。改了什么在「改动」里都能看到；它的全局配置和其他启动配置在沙箱里只读",
  "externalAgents.localProgram": "{vendor} · 本机 {version}",
  "externalAgents.localProgramNoVersion": "{vendor} · 已在这台电脑上找到",
  "externalAgents.custom": "其他",
  "externalAgents.customHint": "使用社区预设或自己填写 ACP 命令",
  "externalAgents.customFill": "自定义 ACP",
  "externalAgents.vendor.custom": "自定义",
  "externalAgents.create.title": "把 {name} 加为 Bot",
  "externalAgents.create.subtitle": "使用你电脑上已安装的 {program}",
  "externalAgents.create.programMissing":
    "这台电脑上没找到 {program}。请先安装它，或点「返回修改」检查程序路径。",
  "externalAgents.create.unavailable":
    "没找到 {program}，或适配器、沙箱不可用。请点「返回修改」检查程序路径，或确认已安装后再试。",
  "externalAgents.create.account": "账号与计费",
  "externalAgents.create.accountValue":
    "用 {name} 自己的登录，由 {vendor} 计费；Pi Bot 不读、不保存它的令牌",
  "externalAgents.create.accountValueCustom": "用它自己的登录和计费；Pi Bot 不读、不保存它的令牌",
  "externalAgents.create.trustd":
    "系统证书服务（trustd：它在沙箱外按证书里的地址取中间证书，这条外发不受上面的域名限制）",
  "externalAgents.create.write": "能写的地方",
  "externalAgents.create.writeValue": "只有这个话题的工作文件夹",
  "externalAgents.create.network": "能连的网络",
  "externalAgents.create.networkNone": "不能连网（自定义命令可在下面填写域名）",
  "externalAgents.create.allow": "需要放行",
  "externalAgents.create.allowNone": "不需要",
  "externalAgents.create.run": "运行方式",
  "externalAgents.create.modeSandbox": "在 Pi Bot 沙箱里",
  "externalAgents.create.modeWindows": "不隔离运行",
  "externalAgents.create.chooseUnisolated":
    "这里没有 Pi Bot 的沙箱可用。要创建，请先选「不隔离运行」并确认。",
  "externalAgents.create.runSandbox":
    "在 Pi Bot 的沙箱里运行；它要动手前会在 Pi Bot 里弹审批卡；改了什么在「改动」里都能看到。它的钩子、权限规则、插件配置和项目里的 .git 钩子在沙箱里只读",
  "externalAgents.create.runWindows":
    "Windows 上没有命令沙箱：它会直接在这台电脑上运行，只靠它自己的审批；要动手前仍会在 Pi Bot 里弹审批卡",
  "externalAgents.create.keychain": "钥匙串文件（只读）",
  "externalAgents.create.readOnlyPath": "{path}（只读）",
  "externalAgents.create.dnsSocket":
    "系统 DNS 通道（它自己解析域名；沙箱里的代码可借此对外查询域名）",
  "externalAgents.create.localPorts":
    "本机端口（它通过本机端口和自己通信；沙箱里的代码也能连到这台电脑上的其他本机服务）",
  "externalAgents.create.pty":
    "终端设备（它在伪终端里运行每条命令；沙箱里的代码也能打开你这台电脑上其他终端窗口的设备）",
  "externalAgents.codexCommandApprovals":
    "在 Pi Bot 沙箱模式下，{name} 会在执行未被 Codex 规则放行的命令前交给 Pi Bot 审批。你可以只允许这一次或允许本轮同类操作，也可以开启自动批准（YOLO）来放行符合条件的命令。",
  "externalAgents.create.adapter":
    "第一次使用需要下载 {name} 的 ACP 适配器 {package} {version}（{size}，固定版本，下载后校验）。",
  "externalAgents.create.footnote": "名字和头像之后可以改；头像默认是 {name} 的 logo。",
  "externalAgents.create.footnoteCustom": "名字和头像之后可以改。",
  "externalAgents.create.downloadAndCreate": "下载并创建",
  "externalAgents.create.create": "创建",
  "externalAgents.create.confirmWindows": "我了解，继续",
  "externalAgents.create.failed": "没能创建：{reason}",
  "externalAgents.custom.title": "自定义 ACP",
  "externalAgents.custom.plainCli": "这是 {name} 的命令行，不是 ACP Agent。用内置的 {name} 就行。",
  "externalAgents.custom.useBuiltIn": "使用内置的 {name}",
  "externalAgents.custom.geminiCli":
    "Gemini CLI 当前以交互模式启动。切换到 ACP 模式后，Pi Bot 才能连上它。",
  "externalAgents.custom.useGeminiAcp": "使用 Gemini ACP",
  "externalAgents.presets.label": "社区预设",
  "externalAgents.presets.manual": "手动填写",
  "externalAgents.presets.review": "检查配置",
  "externalAgents.presets.ampAdapter":
    "连接 Amp 还需要单独的 ACP 适配器。下方是 Amp 官方命令行的安装说明。",
  "externalAgents.presets.disclaimer": "社区配置，Pi Bot 没有逐个测试。",
  "externalAgents.presets.install": "安装 {name}",
  "externalAgents.presets.installHint": "在终端按官方说明安装，装好后回来重新检测。",
  "externalAgents.presets.installLink": "打开官方安装说明",
  "externalAgents.presets.copyFailed": "复制失败。你可以手动选中并复制命令。",
  "externalAgents.presets.back": "返回修改",
  "externalAgents.custom.name": "名字",
  "externalAgents.custom.command": "程序",
  "externalAgents.custom.commandHint": "程序的完整路径，或 PATH 上的命令名；不经过 shell",
  "externalAgents.custom.args": "参数",
  "externalAgents.create.capabilities": "它能做什么",
  "externalAgents.custom.addEntry": "添加",
  "externalAgents.custom.program": "程序",
  "externalAgents.custom.required": "请填写名字和程序。",
  "externalAgents.custom.access": "它能碰的",
  "externalAgents.custom.useBuiltinHint":
    "这是 {name} 的命令行。用 Pi Bot 为它准备的方式连接，启动和权限设置已经配好。",
  "externalAgents.custom.useBuiltin": "使用 {name} 的配置",
  "externalAgents.custom.systemShell":
    "这是 Windows 的命令提示符。要添加 Command Code，请用下面的配置。",
  "externalAgents.custom.shellScript":
    "请选择程序本身。这里不能用 PowerShell 或批处理脚本启动 Agent。",
  "externalAgents.custom.needsAcpFlag": "请添加 --acp 启动 ACP 模式。单独写 acp 会被当作一条消息。",
  "externalAgents.custom.requiresBuiltinAdapter":
    "这个程序本身不支持直接以 ACP 模式启动，需要通过 Pi Bot 内置适配器连接。请点击下面的按钮使用内置配置。",
  "externalAgents.errors.start.program":
    "启动不了这个程序。请检查路径，或选择程序本身，别选启动脚本。",
  "externalAgents.errors.start.arguments": "这个程序不认识启动参数。请检查它的 ACP 启动方式。",
  "externalAgents.custom.argsHint": "每行填一个该程序支持的启动参数",
  "externalAgents.custom.folders": "它自己的数据文件夹",
  "externalAgents.custom.foldersHint":
    "每行一个，相对你的用户文件夹，例如 .config/goose；受保护的文件夹不能放行",
  "externalAgents.custom.domains": "能连的域名",
  "externalAgents.custom.domainsHint": "每行一个，例如 api.example.com 或 *.example.com",
  "externalAgents.custom.invalid": "请检查名字、程序、文件夹和域名的格式。",
  "externalAgents.windows.title": "在 Windows 上不隔离运行 {name}？",
  "externalAgents.windows.body":
    "Windows 上 Pi Bot 没有命令沙箱。{name} 会以你的身份直接在这台电脑上读写文件、运行命令，只靠它自己的审批来拦。",
  "externalAgents.windows.advice":
    "建议只在你信任的项目文件夹里用；它要动手前仍会在 Pi Bot 里弹审批卡。",
  "externalAgents.windows.band":
    "Windows 上没有命令沙箱：外部 Agent 会直接在这台电脑上运行，只靠它自己的审批。每个 agent 第一次使用前要你确认。",
  "externalAgents.settings.added": "已接入",
  "externalAgents.settings.available": "这台电脑上还有",
  "externalAgents.settings.allowances": "沙箱放行",
  "externalAgents.settings.adapters": "ACP 适配器",
  "externalAgents.settings.none": "还没有接入外部 Agent。",
  "externalAgents.settings.sandboxed": "沙箱运行",
  "externalAgents.settings.unisolated": "已确认不隔离运行",
  "externalAgents.settings.confirm": "确认后使用",
  "externalAgents.settings.revoke": "撤销确认",
  "externalAgents.settings.addAsBot": "加为 Bot",
  "externalAgents.settings.add": "添加",
  "externalAgents.settings.programLine": "{version} · 适配器 {adapter}",
  "externalAgents.settings.nativeAcp": "{version} · 自带 ACP",
  "externalAgents.settings.allowanceLine": "{paths} · {domains} 个域名",
  "externalAgents.settings.adapterInstalled": "已下载并校验",
  "externalAgents.settings.adapterMissing": "未下载",
  "externalAgents.settings.download": "下载",
  "externalAgents.settings.remove": "删除",
  "externalAgents.settings.adapterNote": "适配器按固定版本下载并校验；Pi Bot 升级时随新版本更新。",
  "externalAgents.profile.kind": "外部 Agent · {vendor}",
  "externalAgents.profile.program": "程序",
  "externalAgents.profile.account": "账号",
  "externalAgents.profile.accountValue": "用 {name} 自己的登录",
  "externalAgents.profile.accountNote": "由 {vendor} 计费；Pi Bot 不读它的令牌",
  "externalAgents.profile.sandbox": "沙箱",
  "externalAgents.profile.canWrite": "能写",
  "externalAgents.profile.canReach": "能连",
  "externalAgents.profile.modelEndpoints": "你在这个 Agent 里设的模型地址",
  "externalAgents.profile.modelEndpointsNote": "每次启动时从它自己的设置读出来，也让它连：{list}",
  "externalAgents.profile.allowed": "放行",
  "externalAgents.profile.reachCount": "{count} 个域名",
  "externalAgents.profile.chooseProgram": "使用哪个安装版本",
  "externalAgents.profile.newestProgram": "自动使用最新版本",
  "externalAgents.profile.programMissing": "没在这台电脑上找到",
  "externalAgents.session.mode": "模式",
  "externalAgents.session.model": "模型",
  "externalAgents.session.effort": "思考强度",
  "externalAgents.session.speed": "速度",
  "externalAgents.session.fast": "快速",
  "externalAgents.session.title": "{name} 的设置",
  "externalAgents.session.open": "Agent 设置：{summary}",
  "externalAgents.session.empty": "设置",
  "externalAgents.session.topicHint":
    "只改这个话题，也会成为新话题的默认；Agent 正在做事时，下一轮开始生效。",
  "externalAgents.session.botHint": "新话题默认用这些；已经开始的话题保留各自的选择。",
  "externalAgents.session.none": "{name} 还没告诉 Pi Bot 它有哪些设置，第一次对话后这里会列出来。",
  "externalAgents.session.failed": "没改成，稍后再试一次。",
  "externalAgents.noAskMode.title": "切到「{mode}」模式？",
  "externalAgents.noAskMode.body":
    "在这个模式下，{name} 改文件、运行命令前不会再逐条问 Pi Bot，Pi Bot 的权限规则和审批卡就拦不到这些操作了。它做过的命令和改动仍会记在审计里。",
  "externalAgents.noAskMode.sandbox":
    "它仍在 Pi Bot 的沙箱里：只能写放行的文件夹、只能连放行的网站。",
  "externalAgents.noAskMode.windows":
    "Windows 上没有沙箱：它会以你的身份直接动这台电脑上的文件和程序，没有任何东西替你拦。",
  "externalAgents.noAskMode.undo": "随时可以在这里把模式切回来。",
  "externalAgents.noAskMode.confirm": "我了解，切换",
  "externalAgents.noAskMode.reset":
    "之前给 {name} 选的不逐条询问的模式需要重新确认，现在先用默认模式。想继续用就在上面重新选一次。",
  "externalAgents.session.search": "在 {count} 个里搜索",
  "externalAgents.session.customModel": "其他模型 ID",
  "externalAgents.session.customModelHint":
    "列表里没有的模型，填它自己的模型 ID；接不接受由它决定。",
  "externalAgents.session.customModelApply": "使用",
  "externalAgents.session.modelRefused": "{name} 不接受这个模型 ID，还在用原来的模型。",
  "externalAgents.session.modelRefusedAtStart":
    "{name} 启动时没接受模型 {id}，这次用的是它自己的默认模型。",
  "externalAgents.session.commands": "它自己的命令",
  "externalAgents.session.commandsHint": "在消息开头输入 /名字，{name} 会自己执行。",
  "externalAgents.profile.settings": "Agent 设置",
  "externalAgents.status.login": "{name} 需要登录。在终端运行 {command}，登录后点“重新检查”。",
  "externalAgents.status.loginQwen":
    "{name} 需要登录。在终端运行 {command}，然后输入 /auth。登录后点“重新检查”。",
  "externalAgents.status.loginManual": "{name} 需要登录。请按它自己的方式登录，然后点“重新检查”。",
  "externalAgents.status.quota":
    "{name} 的账号额度或套餐已用尽：升级套餐、充值或换个账号后点“重新检查”；也可以在资料页给它换模型。",
  "externalAgents.status.loginBadge": "需要登录",
  "externalAgents.status.versionBadge": "需要更新",
  "externalAgents.status.minimum": "请更新到 {version} 或更新的版本，再重新检测。",
  "externalAgents.status.qwenAuth": "在终端启动 Qwen Code，再输入 /auth 登录。",
  "externalAgents.status.remoteLogin": "在没有桌面的电脑上使用设备码登录",
  "externalAgents.status.version": "{name} 的连接协议版本不兼容，请按官方说明更新后重试。",
  "externalAgents.status.updateGuide": "打开更新说明",
  "errors.agent_version_incompatible": "外部 Agent 的连接协议版本不兼容，请更新 Agent 后重试。",
  "externalAgents.status.quotaBadge": "套餐受限",
  "externalAgents.status.copy": "复制命令",
  "externalAgents.status.profile": "打开资料页",
  "externalAgents.status.check": "重新检查",
  "externalAgents.errors.launchDenied":
    "这个 Bot 的权限不允许启动外部 Agent：它的「运行命令」或「改文件」设成了「从不」。在 Bot 的权限里调整后再试。",
  "externalAgents.errors.agentSaid": "{name} 的原话：{detail}",
  "externalAgents.errors.codexModelRejected":
    "Codex 现在设的模型 {model} 用不了，你的登录方式或这个版本不支持。",
  "externalAgents.errors.codexPickAndRetry": "使用 {model} 并重试",
  "externalAgents.session.codexDefault": "Codex 默认",
  "externalAgents.session.codexDefaultValue": "Codex 默认模型为 {model}",
  "externalAgents.session.codexModelUnknown": "这个版本的 Codex 可能不认识这个模型",
  "externalAgents.errors.notAcp": "这个程序不是 ACP Agent。外部 Agent 需要支持 ACP 协议。",
  "externalAgents.errors.dshProviderKeyMissing":
    "DeepSeek Harness 里的 {provider} 没有保存 API 密钥。如果它在终端里能用，那是因为密钥放在终端的环境变量里，而 Pi Bot 启动的 DeepSeek Harness 读不到这些环境变量。请在终端运行 dsh web，打开「设置 → 模型」，点 {provider} 旁的「编辑」，在「API 密钥」里填好密钥并点「保存」（这样密钥存在 DeepSeek Harness 自己那里，不靠环境变量），然后回来再发一次。",
  "externalAgents.errors.providerKeyMissing":
    "{agent} 里的模型服务 {provider} 没有保存 API 密钥。如果它在终端里能用，那是因为密钥放在终端的环境变量里，而 Pi Bot 启动的 {agent} 读不到这些环境变量。请在 {agent} 自己的设置里保存这个密钥，然后回来再发一次。",
  "externalAgents.panel.botDefaults": "这个 Bot 的默认",
  "externalAgents.panel.thisTopic": "这个话题",
  "externalAgents.panel.signIn": "没登录时在终端运行 {command}",
  "externalAgents.panel.moved": "{name} 的模型、模式、程序和沙箱可在下方「Agent」里设置。",
  "externalAgents.session.fastOn": "开",
  "externalAgents.session.fastOff": "关",
  "externalAgents.session.thinking": "深度思考",
  "externalAgents.session.loadingModels": "获取模型中…",
  "externalAgents.session.modelValue": "发给它的值：",
  "externalAgents.settings.update": "更新",
  "externalAgents.unisolated.badge": "未隔离",
  "externalAgents.unisolated.hint": "这个 Agent 在 Pi Bot 沙箱外运行，能做什么由它自己的设置决定。",
  "externalAgents.unisolated.auditLaunch": "{name} 进程已在沙箱外启动",
  "externalAgents.unisolated.auditEnabled": "已允许 {name} 不隔离运行",
  "externalAgents.unisolated.auditRevoked": "已撤销 {name} 的不隔离运行许可",
  "externalAgents.unisolated.auditDanger": "已确认 {name} 在沙箱外不询问就执行",
  "externalAgents.unisolated.title": "让 {name} 不隔离运行？",
  "externalAgents.unisolated.access":
    "{name} 能像你一样读取和修改电脑上的文件、联网，以及使用你的登录和系统里保存的凭据。",
  "externalAgents.unisolated.controls":
    "它发给 Pi Bot 的权限请求仍会经过检查，需要时会弹卡，并留下记录。你可以随时停止它。Pi Bot 不会把自己的密钥交给它，每次启动也会留下记录。",
  "externalAgents.unisolated.undo": "可在 Bot 资料页改回沙箱，下次开始对话时生效。",
  "externalAgents.unisolated.stay": "留在沙箱里",
  "externalAgents.unisolated.confirm": "我明白，不隔离运行",
  "externalAgents.unisolated.dangerTitle": "让 {name} 在沙箱外不询问就执行？",
  "externalAgents.unisolated.dangerBody": "同时开启后，{name} 可以不问你就改动你电脑上的任何东西。",
  "externalAgents.unisolated.dangerConfirm": "我明白，同时开启",
  "externalAgents.unisolated.strict": "严格沙箱开着时不能不隔离运行。",
  "externalAgents.unisolated.openSettings": "打开权限设置",
  "externalAgents.unisolated.next": "下次开始对话时生效。",
  "externalAgents.unisolated.restart": "现在重启它",
  "externalAgents.unisolated.restartDone": "已结束当前 Agent 进程。下次对话会用新设置启动。",
  "errors.agent_unisolated_local_only": "只能在运行这个 Bot 的电脑上打开不隔离运行。",
  "errors.strict_sandbox_on": "严格沙箱开着时不能不隔离运行。",
  "errors.agent_unisolated_danger": "同时开启不隔离运行和不询问就执行，需要再确认一次。",
  "externalAgents.create.copilotMacLogin":
    "Copilot 的安全登录保存在 macOS 钥匙串中。Pi Bot 的沙箱无法只开放 Copilot 的登录项。",
  "externalAgents.unisolated.note":
    "直接在这台电脑上运行，不经 Pi Bot 的沙箱；第一次使用前要你确认，它要动手前仍会在 Pi Bot 里弹审批卡。",
  "externalAgents.commands.title": "{name} 的命令",
  "externalAgents.commands.noMatch": "{name} 没有匹配「{query}」的命令",
  "externalAgents.commands.none": "{name} 还没告诉 Pi Bot 它有哪些命令",
  "externalAgents.commands.noneHint": "第一次对话后这里会列出它自己的命令；也可以直接输入后发送。",
  "externalAgents.commands.hint": "接着输入：{hint}",
  "externalAgents.commands.more": "还有 {count} 个，继续输入可以缩小范围",
  "externalAgents.receipt.notReported": "{name} 不提供",
  "externalAgents.receipt.outputNote": "{name} 报告的输出，最多保留最后 600 个字符。",
  "externalAgents.receipt.steps": "{count} 步",
  "externalAgents.receipt.steps.one": "{count} 步",
  "externalAgents.receipt.tokens": "{count} tokens",
  "externalAgents.receipt.tokensMissing": "tokens：{name} 不提供",
  "externalAgents.receipt.costMissing": "费用：{name} 不提供",
  "externalAgents.receipt.sessionCost": "会话累计 {cost}",
  "externalAgents.receipt.title": "{name} 报告的用量",
  "externalAgents.receipt.time": "用时",
  "externalAgents.receipt.stepsLabel": "步骤",
  "externalAgents.receipt.commands": "命令",
  "externalAgents.receipt.edits": "改文件",
  "externalAgents.receipt.approvals": "审批",
  "externalAgents.receipt.approvalsValue": "请示 {asked} 次 · 允许 {allowed} · 拒绝 {denied}",
  "externalAgents.receipt.tokensLabel": "tokens",
  "externalAgents.receipt.tokenInput": "输入",
  "externalAgents.receipt.tokenOutput": "输出",
  "externalAgents.receipt.tokenCachedRead": "缓存读",
  "externalAgents.receipt.tokenCachedWrite": "缓存写",
  "externalAgents.receipt.tokenThought": "思考",
  "externalAgents.receipt.tokenTotal": "合计",
  "externalAgents.receipt.turnCost": "这一轮费用",
  "externalAgents.receipt.sessionCostLabel": "会话累计费用",
  "externalAgents.receipt.context": "上下文用量",
  "externalAgents.receipt.plan2": "计划",
  "externalAgents.receipt.thoughts": "思考过程",
  "externalAgents.receipt.toolOutput": "步骤输出",
  "externalAgents.receipt.locations": "涉及的路径",
  "externalAgents.receipt.billing": "费用由 {name} 账号承担",
  "externalAgents.receipt.billingCustom": "费用按 {name} 自己的设置计算，不经过 Pi Bot",
  "externalAgents.receipt.plan": "{name} 的计划",
  "errors.agent_unavailable":
    "这个外部 Agent 现在启动不了：程序、适配器或沙箱不可用。请到这个 Bot 资料的「Agent」标签查看。",
  "errors.agent_external_request":
    "这个外部 Agent 无法为受授权联系人的请求逐步审批。请选普通 Bot，或请主人在 Pi Bot 中发起。",
  "errors.agent_group_task_required":
    "这轮群聊没有分配任务。请在群聊中 @ 这个外部 Agent，或让统筹在计划里给它分配一个步骤。",
  "errors.agent_folder_required":
    "请选择可用的工作文件夹。只读参考不能与可写文件夹相同或包含它。只有在 macOS 的沙箱中，只读参考才可以放在可写文件夹内。",
  "errors.agent_wsl_path_unsupported":
    "WSL 里的外部 Agent 只能访问本机本地盘符上的文件夹，不支持网络共享或映射盘。请改选本地盘符上的工作文件夹。",
  "errors.agent_login_required":
    "这个外部 Agent 还没登录。请在终端运行它自己的登录命令（用你自己的账号或 API Key），登录好后再发一次。",
  "errors.agent_spoken_message":
    "用语音请人发消息时，不能交给不隔离运行的外部 Agent：它发出前可能不会先问你。请直接让 Pi Bot 的 Bot 用操作电脑的步骤来发，或打字告诉这个 Agent。",
  "errors.agent_unconfirmed":
    "在 Windows 上使用前，请先在这个 Bot 资料的「Agent」标签确认不隔离运行。",
  "errors.agent_auth_failed":
    "外部 Agent 的登录或凭据已失效。请在终端运行它自己的登录命令（如 opencode auth login、codex login、claude /login、agy 或 dsh web），然后再试。",
  "errors.agent_quota": "外部 Agent 的账号额度或套餐已用尽。请升级套餐、充值或更换账号后再试。",
  "errors.agent_rate_limited":
    "外部 Agent 请求过于频繁，服务商正在限流。请稍后再试，不会自动重复发送这一轮。",
  "errors.agent_model_unavailable":
    "外部 Agent 当前无法使用所选模型。请在它自己的设置中更换可用模型后再试。",
  "errors.agent_failed":
    "外部 Agent 意外停止了。可以再发一次；如果反复出现，请检查它在终端里能否正常运行。",
  "errors.agent_steer_unsupported": "外部 Agent 不支持中途补充，请等这一轮结束后再发。",
  "errors.adapter_network":
    "连接组件没下载下来（连不上 npm）。检查网络，或在设置的「网络代理」里设好代理后再试一次。",
  "errors.adapter_checksum": "下载的连接组件校验没通过，已丢弃。请再试一次。",
  "errors.adapter_archive": "下载的连接组件解不开，已丢弃。请再试一次。",
  "errors.adapter_unsupported": "这台电脑的系统或芯片暂时不支持这个 Agent 的连接组件。",
  "externalAgents.startupNotice": "{agent} 启动提示：{text}",
  "externalAgents.wsl.promptTitle": "看看 WSL 里装了哪些 Agent",
  "externalAgents.wsl.promptBody":
    "这台电脑上有 WSL 发行版（{distros}）。同意后，Pi Bot 会在检测外部 Agent 时只读查看里面装了哪些编程助手（路径和版本）；检查已停止的发行版会先唤醒它。Pi Bot 不会修改你的发行版，也不读里面的账号或对话。",
  "externalAgents.wsl.allow": "查看 WSL 里的 Agent",
  "externalAgents.wsl.disable": "停止检查 WSL",
  "externalAgents.wsl.enabledHint": "已开启 WSL 检查（{distros}）",
  "externalAgents.wsl.badge": "WSL · {distro}",
  "externalAgents.wsl.createSubtitle": "使用 WSL（{distro}）里已安装的 {program}",
  "externalAgents.wsl.sandboxHint":
    "在 Pi Bot 的 WSL2 隔离沙箱里运行（{distro}）：只能改这个话题的工作文件夹、只能连上面列出的网站，无法调用 Windows 程序或访问其他盘符；要动手前会在 Pi Bot 里弹审批卡。",
  "externalAgents.wsl.unisolatedHint":
    "这个 WSL 发行版（{distro}）不是 Pi Bot 的隔离沙箱：它会在该发行版里直接运行（不隔离）；要动手前仍会在 Pi Bot 里弹审批卡。",
  "externalAgents.wsl.nodeMissing":
    "在 WSL（{distro}）里运行 {name} 需要 Linux 版 Node.js，请先在该发行版里安装 Node.js 后重新检测。",
  "externalAgents.wsl.loginCommand": "wsl -d {distro} -- {command}",
} as const;

export const externalAgentsEn: { [K in keyof typeof externalAgentsZh]: string } = {
  "externalAgents.memory.share": "Send memories about you to this agent",
  "externalAgents.memory.note":
    "Sends memory notes about you, excluding private Bot, group and project memories, to this agent program and then its model provider. Off by default. Turning it off stops future sharing but cannot recall notes already sent.",
  "externalAgents.memory.scopedShare": "Share relevant memories of this Bot and topic",
  "externalAgents.memory.scopedNote":
    "Sends relevant notes of this Bot, the current group and the current project to the agent and its model provider. Never shares other Bots' or groups' notes. Off by default; turning it off cannot recall notes already sent.",
  "externalAgents.memory.extractionNote":
    "Uses Pi Bot's configured memory model to propose notes from chats saved in Pi Bot. Notes require confirmation. Does not read the external agent's conversation history. Off by default.",
  "externalAgents.category": "External agents",
  "externalAgents.categoryHint":
    "External agents are coding assistants already installed on your computer, used as Bots in Pi Bot.",
  "externalAgents.detectAgain": "Detect again",
  "externalAgents.detecting": "Checking what is installed on this computer…",
  "externalAgents.detectFailed": "Could not check the programs on this computer. Try again later.",
  "externalAgents.retry": "Try again",
  "externalAgents.privacyNote":
    "Pi Bot checks whether these programs are installed (their paths and versions only) shortly after it starts and when you open this category. It never reads their accounts or chats.",
  "externalAgents.installed": "Installed",
  "externalAgents.notInstalled": "Not installed",
  "externalAgents.installHelp": "How to install",
  "externalAgents.notFound": "Not found on this computer",
  "externalAgents.preview": "Preview",
  "externalAgents.agentNote.dsh":
    "DeepSeek still calls DeepSeek Harness a developer preview: versions may not work with each other, so update to the latest one first if something goes wrong. Before the first use, run dsh web in a terminal, open Settings → Models and enter the API key for each provider you use (such as DeepSeek or OpenRouter), then click Apply. A key kept only in the terminal's environment variables cannot be seen by the DeepSeek Harness that Pi Bot starts. Pi Bot never reads or stores these keys.",
  "externalAgents.agentSandboxNote.dsh":
    "Runs in Pi Bot's sandbox without asking before each step: it can only change this topic's working folder and reach the websites listed above. When the sandbox blocks one of its commands, Pi Bot shows an approval card asking whether to run it for the agent. Everything it changes shows under Changes; its global settings and other launch profiles are read-only in the sandbox",
  "externalAgents.localProgram": "{vendor} · installed {version}",
  "externalAgents.localProgramNoVersion": "{vendor} · found on this computer",
  "externalAgents.custom": "Other",
  "externalAgents.customHint": "Choose a community preset or enter your own ACP command",
  "externalAgents.customFill": "Custom ACP",
  "externalAgents.vendor.custom": "Custom",
  "externalAgents.create.title": "Add {name} as a Bot",
  "externalAgents.create.subtitle": "Uses the {program} installed on your computer",
  "externalAgents.create.programMissing":
    "Could not find {program} on this computer. Install it first, or click Back to check the command path.",
  "externalAgents.create.unavailable":
    "Could not find {program}, or its adapter or sandbox is unavailable. Click Back to check the command path, or make sure it is installed and try again.",
  "externalAgents.create.account": "Account and billing",
  "externalAgents.create.accountValue":
    "{name}'s own sign-in, billed by {vendor}; Pi Bot never reads or stores its tokens",
  "externalAgents.create.accountValueCustom":
    "Its own sign-in and billing; Pi Bot never reads or stores its tokens",
  "externalAgents.create.trustd":
    "system certificate service (trustd: it fetches intermediate certificates outside the sandbox from addresses in the certificate, which the domain list above does not limit)",
  "externalAgents.create.write": "Where it can write",
  "externalAgents.create.writeValue": "Only the topic's working folder",
  "externalAgents.create.network": "Network it can reach",
  "externalAgents.create.networkNone": "No network (a custom command can list domains below)",
  "externalAgents.create.allow": "Also allowed",
  "externalAgents.create.allowNone": "Nothing",
  "externalAgents.create.run": "How it runs",
  "externalAgents.create.modeSandbox": "In Pi Bot’s sandbox",
  "externalAgents.create.modeWindows": "Run without isolation",
  "externalAgents.create.chooseUnisolated":
    "Pi Bot has no sandbox here. To create this Bot, first choose to run it without isolation and confirm.",
  "externalAgents.create.runSandbox":
    "Inside Pi Bot's sandbox; before it acts it asks in Pi Bot with an approval card; what it changed shows in Changes. Its hooks, permission rules, plugin settings and the project's .git hooks are read-only there",
  "externalAgents.create.runWindows":
    "Windows has no command sandbox: it runs directly on this computer, guarded only by its own approvals; it still asks in Pi Bot before it acts",
  "externalAgents.create.keychain": "keychain file (read-only)",
  "externalAgents.create.readOnlyPath": "{path} (read-only)",
  "externalAgents.create.dnsSocket":
    "system DNS channel (it resolves names itself; code in the sandbox could use it to look names up)",
  "externalAgents.create.localPorts":
    "local ports (it talks to itself over a local port; code in the sandbox can also reach other local services on this computer)",
  "externalAgents.create.pty":
    "terminal devices (it runs every command in a pseudo-terminal; code in the sandbox can also open the devices of your other terminal windows on this computer)",
  "externalAgents.codexCommandApprovals":
    "In Pi Bot sandbox mode, {name} sends commands to Pi Bot for approval before running them, unless a Codex rule already allows them. You can allow a command once, allow similar actions for this round, or use auto-approve (YOLO) for eligible commands.",
  "externalAgents.create.adapter":
    "First use downloads {name}'s ACP adapter {package} {version} ({size}, pinned version, checked after download).",
  "externalAgents.create.footnote":
    "You can change the name and avatar later; the avatar is {name}'s logo by default.",
  "externalAgents.create.footnoteCustom": "You can change the name and avatar later.",
  "externalAgents.create.downloadAndCreate": "Download and create",
  "externalAgents.create.create": "Create",
  "externalAgents.create.confirmWindows": "I understand, continue",
  "externalAgents.create.failed": "Could not create it: {reason}",
  "externalAgents.custom.title": "Custom ACP",
  "externalAgents.custom.plainCli":
    "This is the {name} command line. Use the built-in {name} setup to connect it over ACP.",
  "externalAgents.custom.useBuiltIn": "Use built-in {name}",
  "externalAgents.custom.geminiCli":
    "Gemini CLI is set to start in interactive mode. Switch to ACP mode to connect it to Pi Bot.",
  "externalAgents.custom.useGeminiAcp": "Use Gemini ACP",
  "externalAgents.presets.label": "Community preset",
  "externalAgents.presets.manual": "Enter a command",
  "externalAgents.presets.review": "Review configuration",
  "externalAgents.presets.ampAdapter":
    "Pi Bot needs a separate ACP adapter for Amp. The link shows how to install the official Amp CLI.",
  "externalAgents.presets.disclaimer":
    "Community configuration. Pi Bot hasn’t tested every preset.",
  "externalAgents.presets.install": "Install {name}",
  "externalAgents.presets.installHint":
    "Follow the official instructions in your terminal, then check again here.",
  "externalAgents.presets.installLink": "Open official installation instructions",
  "externalAgents.presets.copyFailed":
    "Couldn’t copy the command. You can select and copy it yourself.",
  "externalAgents.presets.back": "Back to editing",
  "externalAgents.custom.name": "Name",
  "externalAgents.custom.command": "Program",
  "externalAgents.custom.commandHint":
    "Full path of the program, or a command name on PATH; no shell",
  "externalAgents.custom.args": "Arguments",
  "externalAgents.create.capabilities": "What it can do",
  "externalAgents.custom.addEntry": "Add",
  "externalAgents.custom.program": "Program",
  "externalAgents.custom.required": "Enter a name and program.",
  "externalAgents.custom.access": "What it can access",
  "externalAgents.custom.useBuiltinHint":
    "This is the {name} command-line program. Pi Bot already has a setup for starting it with the right permissions.",
  "externalAgents.custom.useBuiltin": "Use the {name} setup",
  "externalAgents.custom.systemShell":
    "This is the Windows Command Prompt. To add Command Code, use the setup below.",
  "externalAgents.custom.shellScript":
    "Choose the program itself. A PowerShell or batch script cannot start the agent here.",
  "externalAgents.custom.needsAcpFlag":
    "Add --acp to start ACP mode. The program treats acp on its own as a message.",
  "externalAgents.custom.requiresBuiltinAdapter":
    "This CLI does not speak ACP directly and needs Pi Bot’s built-in adapter. Click the button below to use the built-in setup instead.",
  "externalAgents.errors.start.program":
    "The program could not start. Check its path, or choose the program itself instead of a launcher script.",
  "externalAgents.errors.start.arguments":
    "The program did not recognize its launch arguments. Check how it starts in ACP mode.",
  "externalAgents.custom.argsHint": "Enter one supported launch argument per line",
  "externalAgents.custom.folders": "Its own data folders",
  "externalAgents.custom.foldersHint":
    "One per line, relative to your home folder, for example .config/goose; protected folders cannot be opened",
  "externalAgents.custom.domains": "Domains it can reach",
  "externalAgents.custom.domainsHint": "One per line, for example api.example.com or *.example.com",
  "externalAgents.custom.invalid": "Check the name, program, folders and domains.",
  "externalAgents.windows.title": "Run {name} without isolation on Windows?",
  "externalAgents.windows.body":
    "Pi Bot has no command sandbox on Windows. {name} will read and write files and run commands directly on this computer as you, guarded only by its own approvals.",
  "externalAgents.windows.advice":
    "Use it only in project folders you trust; it still asks in Pi Bot before it acts.",
  "externalAgents.windows.band":
    "Windows has no command sandbox: external agents run directly on this computer, guarded only by their own approvals. Each agent needs your confirmation before its first use.",
  "externalAgents.settings.added": "Added",
  "externalAgents.settings.available": "Also on this computer",
  "externalAgents.settings.allowances": "Sandbox allowances",
  "externalAgents.settings.adapters": "ACP adapters",
  "externalAgents.settings.none": "No external agents added yet.",
  "externalAgents.settings.sandboxed": "Runs in the sandbox",
  "externalAgents.settings.unisolated": "Confirmed to run unisolated",
  "externalAgents.settings.confirm": "Confirm to use",
  "externalAgents.settings.revoke": "Revoke",
  "externalAgents.settings.addAsBot": "Add as a Bot",
  "externalAgents.settings.add": "Add",
  "externalAgents.settings.programLine": "{version} · adapter {adapter}",
  "externalAgents.settings.nativeAcp": "{version} · built-in ACP",
  "externalAgents.settings.allowanceLine": "{paths} · {domains} domains",
  "externalAgents.settings.adapterInstalled": "Downloaded and checked",
  "externalAgents.settings.adapterMissing": "Not downloaded",
  "externalAgents.settings.download": "Download",
  "externalAgents.settings.remove": "Remove",
  "externalAgents.settings.adapterNote":
    "Adapters are downloaded at a pinned version and checked; a Pi Bot update brings newer ones.",
  "externalAgents.profile.kind": "External agent · {vendor}",
  "externalAgents.profile.program": "Program",
  "externalAgents.profile.account": "Account",
  "externalAgents.profile.accountValue": "{name}'s own sign-in",
  "externalAgents.profile.accountNote": "Billed by {vendor}; Pi Bot never reads its tokens",
  "externalAgents.profile.sandbox": "Sandbox",
  "externalAgents.profile.canWrite": "Can write",
  "externalAgents.profile.canReach": "Can reach",
  "externalAgents.profile.modelEndpoints": "Model address set in this agent",
  "externalAgents.profile.modelEndpointsNote":
    "Read from its own settings at every start and opened for it too: {list}",
  "externalAgents.profile.allowed": "Allowed",
  "externalAgents.profile.reachCount": "{count} domains",
  "externalAgents.profile.chooseProgram": "Installation to use",
  "externalAgents.profile.newestProgram": "Use the newest version automatically",
  "externalAgents.profile.programMissing": "Not found on this computer",
  "externalAgents.session.mode": "Mode",
  "externalAgents.session.model": "Model",
  "externalAgents.session.effort": "Reasoning effort",
  "externalAgents.session.speed": "Speed",
  "externalAgents.session.fast": "Fast",
  "externalAgents.session.title": "{name} settings",
  "externalAgents.session.open": "Agent settings: {summary}",
  "externalAgents.session.empty": "Settings",
  "externalAgents.session.topicHint":
    "Changes this topic and becomes the default for new topics; while the agent is working it applies from the next turn.",
  "externalAgents.session.botHint":
    "New topics start with these; topics already started keep their own choices.",
  "externalAgents.session.none":
    "{name} has not told Pi Bot its settings yet; they appear here after the first turn.",
  "externalAgents.session.failed": "That did not change. Try again in a moment.",
  "externalAgents.noAskMode.title": "Switch to {mode}?",
  "externalAgents.noAskMode.body":
    "In this mode {name} edits files and runs commands without asking Pi Bot first, so Pi Bot's permission rules and approval cards no longer stop them. Its commands and edits are still recorded in the audit log.",
  "externalAgents.noAskMode.sandbox":
    "It still runs in Pi Bot's sandbox: it can write only the folders allowed and reach only the sites allowed.",
  "externalAgents.noAskMode.windows":
    "Windows has no sandbox: it works directly on this computer's files and programs as you, and nothing stops it.",
  "externalAgents.noAskMode.undo": "You can switch the mode back here at any time.",
  "externalAgents.noAskMode.confirm": "I understand, switch",
  "externalAgents.noAskMode.reset":
    "The no-ask mode chosen earlier for {name} needs confirming again; the default mode is used for now. Choose it again above to keep using it.",
  "externalAgents.session.search": "Search {count}",
  "externalAgents.session.customModel": "Other model ID",
  "externalAgents.session.customModelHint":
    "For a model the list does not have, enter its own model ID; the agent decides whether it accepts it.",
  "externalAgents.session.customModelApply": "Use",
  "externalAgents.session.modelRefused":
    "{name} does not accept that model ID; it keeps the previous model.",
  "externalAgents.session.modelRefusedAtStart":
    "{name} did not accept model {id} when it started; it is using its own default.",
  "externalAgents.session.commands": "Its own commands",
  "externalAgents.session.commandsHint": "Start a message with /name and {name} runs it itself.",
  "externalAgents.profile.settings": "Agent settings",
  "externalAgents.status.login":
    "{name} needs you to sign in. Run {command} in a terminal, then select Check again.",
  "externalAgents.status.loginQwen":
    "{name} needs you to sign in. Run {command} in a terminal, then enter /auth. After signing in, select Check again.",
  "externalAgents.status.loginManual":
    "{name} needs you to sign in. Use its own sign-in flow, then select Check again.",
  "externalAgents.status.quota":
    "{name}'s account quota or plan is exhausted: upgrade, top up or change accounts, then check again. You can also change its model in the profile.",
  "externalAgents.status.loginBadge": "Sign in needed",
  "externalAgents.status.versionBadge": "Update needed",
  "externalAgents.status.minimum": "Update to {version} or later, then check again.",
  "externalAgents.status.qwenAuth": "Start Qwen Code in a terminal, then enter /auth to sign in.",
  "externalAgents.status.remoteLogin": "Sign in with a device code on a computer without a desktop",
  "externalAgents.status.version":
    "{name}'s connection protocol is incompatible. Follow the official update guide, then try again.",
  "externalAgents.status.updateGuide": "Open update guide",
  "errors.agent_version_incompatible":
    "The external agent's connection protocol is incompatible. Update it, then try again.",
  "externalAgents.status.quotaBadge": "Plan limited",
  "externalAgents.status.copy": "Copy command",
  "externalAgents.status.profile": "Open profile",
  "externalAgents.status.check": "Check again",
  "externalAgents.errors.launchDenied":
    'This Bot\'s permissions do not allow starting an external agent: its "run commands" or "edit files" is set to Never. Change it in the Bot\'s permissions and try again.',
  "externalAgents.errors.agentSaid": "{name} said: {detail}",
  "externalAgents.errors.codexModelRejected":
    "Codex can’t use {model} with this sign-in method or version.",
  "externalAgents.errors.codexPickAndRetry": "Use {model} and retry",
  "externalAgents.session.codexDefault": "Codex default",
  "externalAgents.session.codexDefaultValue": "Codex default: {model}",
  "externalAgents.session.codexModelUnknown": "This version of Codex may not recognize this model",
  "externalAgents.errors.notAcp":
    "This program did not start as an ACP agent. External agents need to speak ACP.",
  "externalAgents.errors.dshProviderKeyMissing":
    "{provider} has no API key saved in DeepSeek Harness. If it works in your terminal, that is because the key is in the terminal's environment variables, which the DeepSeek Harness that Pi Bot starts cannot see. In a terminal, run dsh web, open Settings → Models, click Edit next to {provider}, enter the key under API key and click Apply (this saves it inside DeepSeek Harness instead of relying on environment variables), then come back and send again.",
  "externalAgents.errors.providerKeyMissing":
    "The model provider {provider} has no API key saved in {agent}. If it works in your terminal, that is because the key is in the terminal's environment variables, which the {agent} that Pi Bot starts cannot see. Save the key in {agent}'s own settings, then come back and send again.",
  "externalAgents.panel.botDefaults": "This Bot's defaults",
  "externalAgents.panel.thisTopic": "This topic",
  "externalAgents.panel.signIn": "If it is not signed in, run {command} in a terminal",
  "externalAgents.panel.moved":
    "{name}'s model, mode, program and sandbox are in the Agent section below.",
  "externalAgents.session.fastOn": "On",
  "externalAgents.session.fastOff": "Off",
  "externalAgents.session.thinking": "Thinking",
  "externalAgents.session.loadingModels": "Loading models…",
  "externalAgents.session.modelValue": "Sent as:",
  "externalAgents.settings.update": "Update",
  "externalAgents.unisolated.badge": "Unisolated",
  "externalAgents.unisolated.hint":
    "This agent runs outside the Pi Bot sandbox. Its own settings determine what it can do.",
  "externalAgents.unisolated.auditLaunch": "Started the {name} process outside the sandbox",
  "externalAgents.unisolated.auditEnabled": "Allowed {name} to run outside the sandbox",
  "externalAgents.unisolated.auditRevoked":
    "Revoked permission for {name} to run outside the sandbox",
  "externalAgents.unisolated.auditDanger":
    "Confirmed that {name} can act outside the sandbox without asking",
  "externalAgents.unisolated.title": "Run {name} without isolation?",
  "externalAgents.unisolated.access":
    "{name} can read and change files on this computer, connect to the internet, and use your sign-ins and saved system credentials as you can.",
  "externalAgents.unisolated.controls":
    "Pi Bot still checks and records requests the agent sends it, and asks you when approval is needed. You can stop the agent at any time. Pi Bot keeps its own keys private and records each launch.",
  "externalAgents.unisolated.undo":
    "You can switch back to the sandbox in the Bot profile. The change takes effect the next time you start a conversation.",
  "externalAgents.unisolated.stay": "Stay in the sandbox",
  "externalAgents.unisolated.confirm": "I understand, run without isolation",
  "externalAgents.unisolated.dangerTitle": "Let {name} act outside the sandbox without asking?",
  "externalAgents.unisolated.dangerBody":
    "With both options on, {name} can change anything on your computer without asking you.",
  "externalAgents.unisolated.dangerConfirm": "I understand, enable both",
  "externalAgents.unisolated.strict": "Strict sandbox must be off to run without isolation.",
  "externalAgents.unisolated.openSettings": "Open permissions settings",
  "externalAgents.unisolated.next": "Applies the next time you start a conversation.",
  "externalAgents.unisolated.restart": "Restart agent now",
  "externalAgents.unisolated.restartDone":
    "The agent stopped. It will start with the new settings in the next conversation.",
  "errors.agent_unisolated_local_only":
    "You can turn off isolation only on the computer running this Bot.",
  "errors.strict_sandbox_on": "Strict sandbox must be off to run without isolation.",
  "errors.agent_unisolated_danger":
    "Confirm again to let this agent run outside the sandbox without asking.",
  "externalAgents.create.copilotMacLogin":
    "Copilot saves its secure sign-in in the macOS Keychain. Pi Bot’s sandbox cannot open just the Copilot sign-in item.",
  "externalAgents.unisolated.note":
    "Runs directly on this computer, outside Pi Bot's sandbox; you confirm it before its first use, and it still asks in Pi Bot before it acts.",
  "externalAgents.commands.title": "{name} commands",
  "externalAgents.commands.noMatch": "No {name} command matches “{query}”",
  "externalAgents.commands.none": "{name} has not listed its commands yet",
  "externalAgents.commands.noneHint":
    "Its own commands appear here after the first turn; you can also type one and send it.",
  "externalAgents.commands.hint": "Then type: {hint}",
  "externalAgents.commands.more": "{count} more; keep typing to narrow the list",
  "externalAgents.receipt.notReported": "Not reported by {name}",
  "externalAgents.receipt.outputNote":
    "Output as {name} reported it; the last 600 characters are kept.",
  "externalAgents.receipt.steps": "{count} steps",
  "externalAgents.receipt.steps.one": "{count} step",
  "externalAgents.receipt.tokens": "{count} tokens",
  "externalAgents.receipt.tokensMissing": "Tokens: not reported by {name}",
  "externalAgents.receipt.costMissing": "Cost: not reported by {name}",
  "externalAgents.receipt.sessionCost": "{cost} this session",
  "externalAgents.receipt.title": "Reported by {name}",
  "externalAgents.receipt.time": "Time",
  "externalAgents.receipt.stepsLabel": "Steps",
  "externalAgents.receipt.commands": "Commands",
  "externalAgents.receipt.edits": "File edits",
  "externalAgents.receipt.approvals": "Approvals",
  "externalAgents.receipt.approvalsValue": "Asked {asked} · allowed {allowed} · denied {denied}",
  "externalAgents.receipt.tokensLabel": "Tokens",
  "externalAgents.receipt.tokenInput": "input",
  "externalAgents.receipt.tokenOutput": "output",
  "externalAgents.receipt.tokenCachedRead": "cache read",
  "externalAgents.receipt.tokenCachedWrite": "cache write",
  "externalAgents.receipt.tokenThought": "thinking",
  "externalAgents.receipt.tokenTotal": "total",
  "externalAgents.receipt.turnCost": "Cost of this turn",
  "externalAgents.receipt.sessionCostLabel": "Session cost so far",
  "externalAgents.receipt.context": "Context used",
  "externalAgents.receipt.plan2": "Plan",
  "externalAgents.receipt.thoughts": "Thinking",
  "externalAgents.receipt.toolOutput": "Step output",
  "externalAgents.receipt.locations": "Paths involved",
  "externalAgents.receipt.billing": "Billed to your {name} account",
  "externalAgents.receipt.billingCustom": "Any cost follows {name}'s own setup, not Pi Bot",
  "externalAgents.receipt.plan": "{name}'s plan",
  "errors.agent_unavailable":
    "This external agent cannot start right now: its program, adapter or sandbox is unavailable. See the Agent tab of this Bot's panel.",
  "errors.agent_external_request":
    "This external agent cannot ask for approval on each action for an authorized contact. Choose a regular Bot or ask the owner to start it in Pi Bot.",
  "errors.agent_group_task_required":
    "This group turn had no assigned task. Mention the external agent in the group or have the coordinator assign it a plan step.",
  "errors.agent_folder_required":
    "Choose a usable working folder. A read-only reference cannot equal or contain a writable folder. It can sit inside one only in Pi Bot’s sandbox on macOS.",
  "errors.agent_wsl_path_unsupported":
    "External agents in WSL can only work in folders on a local Windows drive, not network shares or mapped drives. Choose a folder on a local drive.",
  "errors.agent_login_required":
    "This external agent is not signed in. Run its own sign-in command in a terminal (with your own account or API key), then send again.",
  "errors.agent_spoken_message":
    "A message you ask for by voice can't go to an external agent that runs without isolation: it might send without asking you first. Ask one of your Pi Bot Bots to send it with the computer steps, or type the request to this agent.",
  "errors.agent_unconfirmed":
    "On Windows, first confirm running it without isolation in the Agent tab of this Bot's panel.",
  "errors.agent_auth_failed":
    "The external agent's sign-in or credential is no longer valid. Run its own sign-in command in a terminal (such as opencode auth login, codex login, claude /login, agy or dsh web), then try again.",
  "errors.agent_quota":
    "The external agent's account quota or plan limit has been reached. Upgrade, add credit or switch accounts, then try again.",
  "errors.agent_rate_limited":
    "The external agent is being rate limited. Try again later; this turn will not be sent automatically again.",
  "errors.agent_model_unavailable":
    "The external agent cannot use the selected model right now. Choose an available model in its own settings, then try again.",
  "errors.agent_failed":
    "The external agent stopped unexpectedly. You can send again; if it keeps happening, check that it runs in a terminal.",
  "errors.agent_steer_unsupported":
    "External agents cannot take additions mid-turn; send again when this turn ends.",
  "errors.adapter_network":
    "The connector didn't download (npm couldn't be reached). Check your network, or set a proxy under Network proxy in Settings, then try again.",
  "errors.adapter_checksum":
    "The downloaded connector failed its check and was discarded. Please try again.",
  "errors.adapter_archive":
    "The downloaded connector couldn't be unpacked and was discarded. Please try again.",
  "errors.adapter_unsupported":
    "This agent's connector doesn't support this computer's system or chip yet.",
  "externalAgents.startupNotice": "{agent} startup notice: {text}",
  "externalAgents.wsl.promptTitle": "Look for agents installed inside WSL",
  "externalAgents.wsl.promptBody":
    "This computer has WSL distros ({distros}). With your permission, Pi Bot will inspect them read-only for installed coding agents (paths and versions only). Checking a stopped distro wakes it up. Pi Bot never modifies your distros or reads accounts or chats.",
  "externalAgents.wsl.allow": "Look inside WSL",
  "externalAgents.wsl.disable": "Stop checking WSL",
  "externalAgents.wsl.enabledHint": "Checking WSL ({distros})",
  "externalAgents.wsl.badge": "WSL · {distro}",
  "externalAgents.wsl.createSubtitle": "Uses {program} installed inside WSL ({distro})",
  "externalAgents.wsl.sandboxHint":
    "Runs inside Pi Bot's WSL2 isolation sandbox ({distro}): can only edit this topic's work folder and reach the listed sites, with Windows interop and other drives blocked. Asks in Pi Bot before acting.",
  "externalAgents.wsl.unisolatedHint":
    "This WSL distro ({distro}) is not Pi Bot's isolation sandbox: it runs directly inside that distro without sandbox isolation. It still asks in Pi Bot before acting.",
  "externalAgents.wsl.nodeMissing":
    "Running {name} inside WSL ({distro}) requires Linux Node.js in that distro. Install Node.js there and detect again.",
  "externalAgents.wsl.loginCommand": "wsl -d {distro} -- {command}",
};
