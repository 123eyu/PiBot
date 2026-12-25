# Pi Bot

**告诉 Pi 你要什么，一群 AI Bot 就在你自己的电脑上分工做完；有风险的步骤都等你点头，人在外面也能用手机批准。**
开源、本地优先，支持 macOS、Windows、Linux，另有安卓 App。agent 内核是 [pi](https://github.com/earendil-works/pi)。

- **默认安全**：命令在沙箱里跑，每次工具调用都经过同一个策略引擎，每处改动都列出来给你审查；macOS 上能从自动检查点回滚。
- **随时随地批准**：安卓 App 和电脑之间端到端加密连接。在手机上点一下批准，Bot 做完把结果发回来。
- **带上你的编程 agent**：Claude Code、Codex、Cursor、OpenCode、Antigravity 作为 Bot 加入，能私聊也能进群，同样经过审批。
- **数据是你的**：Apache-2.0 开源，没有遥测，可以用 Ollama 本地模型或自己的 API Key。

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <a href="https://github.com/pibotspace/PiBot/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/pibotspace/PiBot?include_prereleases"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Android-lightgrey">
  <a href="https://pibot.space"><img alt="Website" src="https://img.shields.io/badge/website-pibot.space-8b5cf6"></a>
  <a href="https://pibot.space/cn/guides/"><img alt="文档" src="https://img.shields.io/badge/docs-pibot.space%2Fcn%2Fguides-0ea5e9"></a>
</p>

<p align="center">
  <a href="docs/assets/pibot-intro-60s.mp4"><img src="docs/assets/pibot-intro-15s.gif" width="800" alt="15 秒看 Pi Bot（点开看 60 秒有声完整版）"></a>
</p>

<p align="center">▶ <a href="docs/assets/pibot-intro-60s.mp4">看 60 秒视频</a> · <a href="https://pibot.space">下载</a> · <a href="docs/guide/README.md">使用指南</a> · <a href="https://pibot.space/cn/guides/">在线文档</a></p>

[English](README.md) · [中文](README.zh-CN.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

Pi Bot 是一个桌面应用：一群有名字的 Bot 在你自己的电脑上干活。你可以和某个 Bot 私聊，也可以把几个 Bot
拉进群聊；给它们一个工作文件夹，它们会做计划、跑命令、改文件、互相交接，有风险的步骤都等你批准。
「大脑」也运行在你的电脑上：聊天、文件、记忆和密钥都留在本机，只有你选的模型服务商会看到你发出的提示。

官网与下载：<https://pibot.space> · 使用指南：[docs/guide](docs/guide/README.md) · 在线文档：<https://pibot.space/cn/guides/>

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

**v0.3.0**
- **少弹卡片，照样安全**：沙箱里能撤回的命令默认不再逐条问，只读查看工作文件夹外的文件也不问，但这条命令不能联网（Windows 用 WSL2 或 Windows 沙箱隔离命令）。命令要离开沙箱时，Pi Bot 先判断它要做什么，审批卡也会说清为什么问（#77）——装依赖、跑测试可以选「以后都允许」，对外发送、花钱、永久删除仍然每次都问。
- **界面重新排过**：文件夹、模型和思考强度移到输入框下方，要你处理的事集中在一处，设置改成可搜索的整页，头像颜色也能自己选。在任何应用里按 Option + Space（Windows / Linux 是 Alt + Space）就能快速提问，输入 @ 换 Bot，还能从菜单栏或托盘查看进度、暂停例行任务。
- **聊天和群聊**：可以让 Bot 重新回答、改了消息再发，排队的消息也能改，每条回复下方的一行收据写明看了什么、做了什么、花了多少。群聊可以从三种分工模板开始，某一步没通过时用一张卡决定怎么办，结束后汇总步骤、成员和文件。
- **更多工作位置**：新增 GitHub Copilot、Kimi Code、Qwen Code、Cline 和 Windows 上装在 WSL 里的外部 Agent，没有模型 Key 也能用，还能让 Bot 在 SSH 主机或 WSL 里干活。手机 App 改成五个标签，能直接开关例行任务，安卓官网版还可以让 Bot 操作手机（默认关闭）。
- **更多**：例行任务能接 Webhook，「先检查」减少了误报，待办、例行任务和记录三页重做，新增可选的判断模型 Jev（默认关闭），欢迎页和连接页更简单。高风险操作能在灵动岛上审批，撤回文件改动后短时间内还能恢复，另有多项稳定性修复和 Electron 44.9.1 的安全修复。

历史版本：[官网更新说明](https://pibot.space/cn/releases/) · [GitHub 全部版本](https://github.com/pibotspace/PiBot/releases)

## 能做什么

- **Bot 与角色**：给 Bot 起名字、选角色（开发、研究、写作、翻译……），各自的模型、技能、权限和记忆。
- **私聊和群聊**：群里有统筹 Bot 做计划、把步骤交给成员、汇总结果；计划经你确认后才执行。
- **工作文件夹与改动**：Bot 在你选的文件夹里工作，每处改动都列出来、可以审查；macOS 上还能从自动检查点恢复。
- **审批与权限**：每次工具调用都经过同一个策略引擎；命令在沙箱里运行
  （[`@anthropic-ai/sandbox-runtime`](https://github.com/anthropics/sandbox-runtime)），审批、命令和对外发送都写进审计日志。
- **例行任务与待办**：定时、文件夹触发、连接事件触发的任务。
- **连接**：应用、MCP 服务、技能和知识库。
- **模型**：Ollama 本地模型、OpenRouter、自带 API Key，以及支持的订阅登录。
- **更多设备（可选）**：Android 手机 App、其他电脑或服务器上的工作位置、可以自建的中继，以及通过 ACP 在编辑器里使用。
- **社区客户端**：[HarmonyOS NEXT](../../tree/community/harmony)（非官方，作者维护）

Pi Bot 支持 macOS 13 Ventura 及以上、Windows 10 / 11 和 64 位 Linux。没有遥测，Pi Bot 自己的服务器收不到你的聊天和文件。除了你选的模型服务商，只在检查更新、Bot 访问网站和搜索、以及你打开的功能（手机、工作位置、连接）时联网，打开前会说明。
每一项对外连接见 [docs/privacy](docs/privacy/zh/outbound-connections.md)。

## 安装

从 <https://pibot.space> 下载桌面版，然后看[安装与第一次使用](docs/guide/zh/01-getting-started.md)。

- **macOS**：从 0.2.1 起，官网的 DMG 安装包使用 Apple Developer ID 正式签名并经过 Apple 公证。已安装的 0.2.0 照常在应用内更新，数据都在。第一次以公证版运行时（用新 DMG 覆盖旧版，或之后某次应用内更新切换过来），如果系统询问是否允许访问钥匙串，请选「始终允许」，并在「设置 › 操作电脑」重新打开辅助功能和屏幕录制；如果系统设置里 Pi Bot 已经是打开的、Pi Bot 里却仍显示未开启，请在那个列表里选中 Pi Bot 点「−」移除，再点「+」加回来。
- **Windows**：暂未购买 Windows 代码签名证书，出现 SmartScreen 时点「更多信息 › 仍要运行」。Windows 和 Linux（AppImage）可以在应用里直接更新。

安卓版也在官网下载。iOS 版正在 TestFlight 公开测试：先在 iPhone 上安装 TestFlight，再打开 https://testflight.apple.com/join/uUHRmfsu ；有 Mac 和 Xcode 也可以[自己编译](apps/mobile/docs/ios-build.zh-CN.md)。

所有安装包都由 GitHub Actions 从本仓库构建，附 `SHA256SUMS` 可以校验。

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
| `apps/mobile` | Android App（React Native + Expo） |
| `apps/relay` | 手机和工作位置连接用的中继（Cloudflare Worker） |
| `apps/runner`、`apps/cli` | 无界面的工作位置程序（runner）和命令行入口 |
| `apps/plugins` | 内置插件（MCP 和 / 或技能） |
| `packages/teams/builtin` | 随应用打包、离线可用的角色和群；完整角色库在 [pibot-roles](https://github.com/pibotspace/pibot-roles) |
| `packages/*` | 大脑和各项能力，分五层，见 [AGENTS.md](AGENTS.md) |
| `docs/guide`、`docs/privacy` | 使用指南和对外连接说明 |
| `tests`、`tools` | 端到端验收、假模型和开发工具 |

agent 内核是 [pi](https://github.com/earendil-works/pi)，作为锁定版本的 npm 依赖，只在 `packages/agent`
里使用。大脑不依赖 Electron，同一份代码也能无界面运行。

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
