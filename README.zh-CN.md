# Pi Bot

**Pi Bot 是一个让多个 AI Bot 在你电脑上分工协作的开源桌面应用。** 比如，让群里的 Claude Code 或 Codex 改代码，另一个 Bot 跑测试。你先确认计划，离开电脑后也能用 Android 或 iOS（TestFlight 公测版）远程审批。

**[下载 Pi Bot](https://pibot.space)** · [GitHub Releases](https://github.com/pibotspace/PiBot/releases) · [安装与第一次使用](docs/guide/zh/01-getting-started.md)

已经在用 [pi](https://pi.dev)？运行 `pi install npm:pibot-desktop`，然后在 pi 里输入 `/pibot` 打开。

[English](README.md) · [中文](README.zh-CN.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <a href="https://github.com/pibotspace/PiBot/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/pibotspace/PiBot?include_prereleases"></a>
  <a href="https://www.npmjs.com/package/pibot-desktop"><img alt="pibot-desktop 每月下载量" src="https://img.shields.io/npm/dm/pibot-desktop?label=npm&amp;logo=npm&amp;color=cb3837"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Android%20%7C%20iOS-lightgrey">
  <a href="https://pibot.space"><img alt="Website" src="https://img.shields.io/badge/website-pibot.space-8b5cf6"></a>
  <a href="https://pibot.space/cn/guides/"><img alt="文档" src="https://img.shields.io/badge/docs-pibot.space%2Fcn%2Fguides-0ea5e9"></a>
</p>

<p align="center">
  <a href="docs/assets/pibot-intro-60s.mp4"><img src="docs/assets/pibot-intro-15s.gif" width="800" alt="15 秒看 Pi Bot（点开看 60 秒有声完整版）"></a>
</p>

<p align="center">▶ <a href="docs/assets/pibot-intro-60s.mp4">看 60 秒视频</a> · <a href="docs/guide/README.md">使用指南</a> · <a href="https://pibot.space/cn/guides/">在线文档</a></p>

## 赞助商

<a href="https://modelgo.ai/?utm_source=pibot&amp;utm_medium=sponsorship&amp;utm_content=readme&amp;campaign_id=pibot&amp;ad_group_id=readme" target="_blank" rel="noopener noreferrer">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/modelgo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/sponsors/modelgo-light.svg" />
    <img src="docs/assets/sponsors/modelgo-light.svg" alt="ModelGo" height="36" />
  </picture>
</a>

一个 API key，调用全球大模型

## 最近更新

**v0.4.0** · [查看 GitHub Releases](https://github.com/pibotspace/PiBot/releases)

- **后台操作电脑。** 在 macOS、Windows 和 Linux X11 上，Bot 会尽量在后台操作应用，少占用你的鼠标和键盘。
- **本机语音与对话模式。** 语音在本机转写，切到其他应用也能说「等一下」「继续」或「停」。
- **手机审批与消息排队。** 你可以在 Android 或 iOS 上远程审批，外部 Agent 忙时，后续消息会排队按顺序处理。

<details>
<summary>展开 v0.4.0 完整更新与已知限制</summary>

**v0.4.0**
- **操作电脑更少打扰你。** 在 macOS、Windows 和使用 X11 的 Linux 上，Bot 可以在后台干活，它的小头像会跟在指针旁边。需要用你的鼠标或键盘时，通常会先问你，用完尽量切回你原来的窗口。填表、保存文件、在访达和 Windows 文件资源管理器里改名时，也会检查结果。
- **本机语音输入。** 在「设置 › 语音」打开并下载模型。按 ⌘⇧M（Windows 和 Linux 是 Ctrl+Shift+M）就能在聊天里听写。两个模型都装好后，默认边说边出字，停顿时校正。选「仅准确识别」则说完才出字。录音留在本机。
- **对话模式。** Bot 干活时，随时可以和它说话，在别的应用里也行。说「停」结束任务，说「等一下」暂停，说「继续」接着做，说「退下」关闭对话模式。第一句话发送前会短暂停留，可以撤销，先叫 Bot 的名字可以跳过等待。Bot 能用中文和英文出声回答。每次启动 Pi Bot，对话模式都是关闭的。打开后会一直收音，直到你静音或关掉它。
- **选择和审批。** 说出选项的名字就能选择。说「不行」可以拒绝审批，高风险操作也一样。要同意，请在灵动岛或 Pi Bot 窗口点「允许」。灵动岛上的高风险审批还要再点一次「确定允许」。
- **每次发送都问一次。** 你让 Bot 发消息或邮件时，打字和语音一样：Pi Bot 认出是发送，每次都先问你一次，定时发送和 YOLO 也一样。卡片会直接展开详情。你自己的例行任务照旧。
- **「停止」会结束整个任务。** 操作电脑时，点灵动岛上的「停止」，现在会结束任务和它启动的后台命令。
- **更谨慎地使用文件。** 列出或搜索整个主目录或磁盘根目录前，Pi Bot 会先问你，YOLO 也一样。读「桌面」「文稿」「下载」里你没提过的文件，也可能需要确认。以前给过的授权和你自己的例行任务会影响是否询问。
- **外部 Agent 忙时也能接着说。** Claude Code、Codex、Antigravity 等外部 Agent 忙的时候，你可以接着打字或说话。消息会排队，等它这一轮结束后按顺序处理。
- **更多模型。** 支持 Claude Opus 5.6 和 Sonnet 5.6。Apple 芯片的 Mac 可以用 oMLX 运行本机模型。用本机模型时，任务中途加载新工具不用再从头读一遍，等待更短；长对话压缩后，也不用重读工具列表。
- **手机补发消息。** 手机给正在忙的 Bot 补发消息时断网，重连后不再重复执行。

**已知限制**
- 对话模式不认人，旁边的人说话和视频里的对白都可能被当成指令。Bot 运行的命令如果列出了已安装的程序，程序名称可能传给模型。
- 如果用到的浏览器没有连接 Pi Bot 扩展，用语音让 Bot 在网页里搜索、再打开或播放内容，可能很慢，也可能做不完。建议连接扩展，或者打字交代任务。
- 要结束任务，请点「停止」。只移动鼠标或打字，任务可能继续。已经发出的点击或粘贴仍可能生效。在你自己的浏览器里，等 Pi Bot 扩展 0.0.4.7 上架后请更新：停止会更及时，也能避免少数情况下点击或上传被发送两次。
- 任务结束超过 2 秒后再停止，它留下的后台命令会继续运行。
- 发送卡不一定能写出收件人，藏在脚本里的发送可能认不出。在 Thunderbird 邮件里输入换行会被拒绝。
- 用 0.4.0 连接微信后，就不能再退回 0.3.0。
- 手机断网时，如果电脑上的 Pi Bot 恰好重启，补发给正在忙的 Bot 的消息仍可能执行两次。
- Linux 操作电脑需要 X11，暂不支持 Wayland。Windows 和 Linux 的 ARM 版本没有在真机上测试。

历史版本：[官网更新说明](https://pibot.space/cn/releases/) · [GitHub 全部版本](https://github.com/pibotspace/PiBot/releases)

</details>

## 能做什么

你可以把 Claude Code、Codex 等命令行助手拉进群，让多个 Bot 在你的电脑上分工协作，无需搭建云端工作区。

| 常&#8288;见&#8288;做&#8288;法 | 用 Pi Bot |
|---|---|
| 单个助手 | 你在群里确认计划，统筹 Bot 分派开发和测试任务，再汇总结果。 |
| 打字对话 | **本地语音对话**。说出任务、接着追问，或让 Pi 读出回复。说「停」可打断任务。 |
| 手动操作 | 经你允许，Bot 借助开源引擎 [PiBot Skydive](https://github.com/pibotspace/pibot-skydive) 尽量在后台操作桌面应用。 |
| 云端模型 | 可用 Ollama 在本机运行模型，也可自带 API Key。Pi Bot 按 Apache-2.0 开源，无遥测。 |
| 分开授权 | 各 Bot 的工具调用由同一套策略检查，命令默认在[沙箱](https://github.com/anthropics/sandbox-runtime)里运行。 |
| 电脑审批 | 用 Android 或 iOS 手机批准、拒绝或查看结果，手机与电脑之间端到端加密。 |

<details>
<summary>了解角色、文件、连接和隐私设置</summary>

- **角色分工**　每个 Bot 可单独设置角色、模型、技能、权限和记忆。可以私聊，也能邀请 Claude Code、Codex、Cursor、OpenCode 和 Antigravity 加入群聊。
- **接管电脑**　你接手键鼠时，Bot 通常会停止输入。
- **文件与记录**　可以逐项审查所选文件夹里的改动，macOS 还支持从自动检查点恢复。审批、命令和对外发送均有审计记录。
- **例行任务与待办**　可以定时执行，也能由文件夹变化或连接事件触发。
- **连接与模型**　可接入应用、MCP 服务、技能和知识库。模型还支持 OpenRouter 和部分订阅账号登录。
- **其他设备**　可把工作位置设在其他电脑或服务器上，自建中继，或通过 ACP 在编辑器里使用。
- **社区客户端**　[HarmonyOS NEXT](../../tree/community/harmony) 为非官方客户端，由作者维护。

Pi Bot 支持 macOS 13 Ventura 及以上、Windows 10 / 11 和 64 位 Linux。没有遥测，Pi Bot 自己的服务器收不到你的聊天和文件。除了你选的模型服务商，只在检查更新、Bot 访问网站和搜索、以及你打开的功能（手机、工作位置、连接）时联网，打开前会说明。
每一项对外连接见 [docs/privacy](docs/privacy/zh/outbound-connections.md)。

</details>

## 安装

从 <https://pibot.space> 下载桌面版，然后看[安装与第一次使用](docs/guide/zh/01-getting-started.md)。

- **macOS**：从 0.2.1 起，官网的 DMG 安装包使用 Apple Developer ID 正式签名并经过 Apple 公证。已安装的 0.2.0 照常在应用内更新，数据都在。第一次以公证版运行时（用新 DMG 覆盖旧版，或之后某次应用内更新切换过来），如果系统询问是否允许访问钥匙串，请选「始终允许」，并在「设置 › 操作电脑」重新打开辅助功能和屏幕录制；如果系统设置里 Pi Bot 已经是打开的、Pi Bot 里却仍显示未开启，请在那个列表里选中 Pi Bot 点「−」移除，再点「+」加回来。
- **Windows**：暂未购买 Windows 代码签名证书，出现 SmartScreen 时点「更多信息 › 仍要运行」。Windows 和 Linux（AppImage）可以在应用里直接更新。

安卓版也在官网下载。iOS 版正在 TestFlight 公开测试：先在 iPhone 上安装 TestFlight，再打开 https://testflight.apple.com/join/uUHRmfsu ；有 Mac 和 Xcode 也可以[自己编译](apps/mobile/docs/ios-build.zh-CN.md)。

所有安装包都由 GitHub Actions 从本仓库构建，附 `SHA256SUMS` 可以校验。

## 试用团队模板

- [代码双审开发团队](examples/teams/code-review/) — 由统筹分工，按指南接入 Claude Code 实现、Codex 独立复核。
- [本地研究与资料整理](examples/teams/local-research/) — 检索工作目录里的资料，生成标明出处的报告。
- [安全运维与远程审批](examples/teams/ops-approval/) — 运行指定的只读检查，在手机上处理支持远程确认的审批。

## 从源码构建

需要 [`.nvmrc`](.nvmrc) 里的 Node 版本和 pnpm 12。

```sh
git clone https://github.com/pibotspace/PiBot.git
cd PiBot
nvm use
pnpm install
pnpm dev        # 开发模式启动桌面应用
```

设置 `PIBOT_DATA_DIR` 可以让开发数据和已安装的 Pi Bot 分开。其他命令：

| 命令 | 用途 |
|---|---|
| `pnpm check` | 冻结安装、类型检查、lint、策略矩阵和测试 |
| `pnpm check:changed [base]` | 同样的检查，只查改动的部分 |
| `pnpm verify` | `check`、构建、界面启动检查和端到端验收 |
| `pnpm build` | electron-vite 构建（不打安装包） |

## 仓库结构

| 路径 | 内容 |
|---|---|
| `apps/desktop` | Electron 应用（主进程、界面、打包） |
| `apps/mobile` | Android 和 iOS 客户端（React Native + Expo） |
| `apps/relay` | 手机和工作位置连接用的中继（Cloudflare Worker） |
| `apps/runner`、`apps/cli` | 无界面的工作位置程序（runner）和命令行入口 |
| `apps/plugins` | 内置插件（MCP 和 / 或技能） |
| `packages/teams/builtin` | 随应用打包、离线可用的角色和群；完整角色库在 [pibot-roles](https://github.com/pibotspace/pibot-roles) |
| `packages/*` | 大脑和各项能力，分五层，见 [AGENTS.md](AGENTS.md) |
| `docs/guide`、`docs/privacy` | 使用指南和对外连接说明 |
| `tests`、`tools` | 端到端验收、假模型和开发工具 |

agent 内核是 [pi](https://github.com/earendil-works/pi)，作为锁定版本的 npm 依赖，只在 `packages/agent`
里使用。大脑不依赖 Electron，同一份代码也能无界面运行。操作电脑用的原生引擎在单独的仓库
[pibot-skydive](https://github.com/pibotspace/pibot-skydive)（Rust），正式安装包里带的是锁定的版本。

## 交流群

欢迎加入 Pi Bot 的 Telegram 群：提问、分享你的 Bot 在做什么，第一时间看到新版本。[t.me/+zzEe3q-8QflkOTJl](https://t.me/+zzEe3q-8QflkOTJl)

## 社区致谢

感谢 [LINUX DO](https://linux.do/) 社区对开源项目的支持，为大家提供了交流和分享的平台。

## 参与贡献

欢迎提 Issue 和 PR。请先读 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [AGENTS.md](AGENTS.md) 里的规则；
安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要发公开 Issue。

## Star 趋势

<a href="https://www.star-history.com/#pibotspace/PiBot&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=pibotspace/PiBot&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=pibotspace/PiBot&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=pibotspace/PiBot&type=Date" />
  </picture>
</a>

## 许可

[Apache License 2.0](LICENSE)。署名见 [NOTICE](NOTICE) 和 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)。

---

**[下载 Pi Bot](https://pibot.space)** · [GitHub Releases](https://github.com/pibotspace/PiBot/releases) · [安装与第一次使用](docs/guide/zh/01-getting-started.md)

喜欢 Pi Bot？在仓库顶部点 **Star**，方便以后再找到它。
