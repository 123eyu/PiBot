# 18 · 常驻主机（NAS 与树莓派）

不用让桌面电脑一直开机，也可以使用 Pi Bot。常驻主机将大脑放在你自己常开的 64 位 Linux 设备上，手机是操作界面。

| 部分 | 运行位置 | 负责什么 |
|---|---|---|
| 大脑 | NAS、树莓派或 Linux 服务器 | Bot、模型与密钥、聊天、群、例行任务、审批和数据 |
| 工作位置 | 可选的另一台电脑或服务器 | 在它自己的工作文件夹完成经过授权的任务，见[工作位置](10-runners.md) |
| 手机 | Pi Bot App | 聊天、首次设置模型、审批和管理主机 |

工作位置不是大脑：服务器上只安装 Pi Bot Runner，不会得到一组 Bot。常驻大脑也能在本机执行获准的任务。无需开着桌面 App，也不需要公网网页管理端口。

## 一条命令部署（Docker）

在 64 位 Linux Docker 主机上，将 `PIBOT_IMAGE` 设为用此版本构建的镜像。镜像发布后，也可以直接使用默认标签。

```sh
docker run -d --name pibot-brain --init --restart unless-stopped --stop-timeout 120 \
  --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
  --security-opt systempaths=unconfined --security-opt no-new-privileges --cap-drop ALL \
  -v brain-data:/data -v brain-secret:/run/secrets/pibot \
  "${PIBOT_IMAGE:-ghcr.io/pibotspace/pibot:latest}"
```

也可以使用[大脑 Compose 文件](../../../docker/resident/docker-compose.yml)并运行 `docker compose up -d`。两种方式都无需启用特权模式。`systempaths=unconfined` 让 bubblewrap 在自己的沙箱里挂载新的 `/proc`。如果内核或容器配置仍然阻止命令隔离，启动会停止并给出处理提示。容器内的数据目录是 `/data`。如果绑定宿主机目录，请使用归 UID/GID 10001 所有且权限为 0700 的私有目录。

请在私密终端查看 `docker logs -f pibot-brain` 并扫描配对码。首次初始化成功时，Pi Bot 会显示一次自动生成的加密口令，并将其保存在单独的口令卷里。请立即将口令存入密码管理器，并妥善保管日志。重建容器时请保留两个卷。显式指定的现有口令或口令文件仍优先使用。

## 在 Linux 与树莓派上安装

需要出站网络、64 位 x86 或 ARM Linux 服务器/NAS，以及持久化存储。树莓派请使用 64 位系统（推荐至少 4 GB 内存），数据放 SSD，不放 SD 卡。

从 [GitHub Releases](https://github.com/pibotspace/PiBot/releases) 下载与 `uname -m` 对应的常驻 Linux 压缩包（`x86_64` 对应 x64，`aarch64` 对应 arm64），使用支持 glibc 的 64 位 Linux 和较新的内核。包自带 Node 和运行依赖，无需另行安装 Node。

对于 Debian 系统（包括 64 位 Raspberry Pi OS），安装系统依赖并解压（将 VERSION、ARCH 换成实际版本号及架构）：

```sh
sudo apt install bubblewrap socat git ca-certificates libstdc++6 libatomic1 procps
sudo mkdir -p /opt/pibot-resident
sudo tar --no-same-owner -xzf PiBot-Resident-VERSION-linux-ARCH.tar.gz -C /opt/pibot-resident
mkdir -m 700 -p "$HOME/.local/share/pibot-brain"
/opt/pibot-resident/linux-ARCH/pibot brain serve --data "$HOME/.local/share/pibot-brain"
```

程序文件由 root 安装，运行用户不能修改；启动大脑请用普通专用用户，不使用 root。树莓派的数据路径请换成 SSD 上的私有目录。若没有指定口令来源，终端将不回显地询问加密口令。其他命令也要指定同一个数据目录。若希望重启后自动运行，可按安装位置调整包内的 `apps/cli/systemd/pibot-brain.service` 用户服务模板（程序、数据和口令文件路径），保存到 `~/.config/systemd/user/`，执行 `systemctl --user enable --now pibot-brain`。启用前请在 `~/.config/pibot-brain/` 创建仅运行用户可读的私有口令文件。文件方式仅接受该目录或 Linux 的 `/run/secrets/` 内文件：它们是硬保护路径。文件须归运行用户所有，无组及其他用户权限、无其他硬链接，且不能链接到保护目录以外。若需要用户退出登录后服务仍运行，由管理员为该专用用户启用 lingering。

## 配对并设置

1. 手机打开 Pi Bot，选「连接你的电脑」，扫描终端中的二维码，也可输入配对码。若两端显示确认码，请核对一致。
2. 配对后进入「设置这台主机」，选择模型服务商、输入 API Key、测试连接、选择默认模型。密钥保存在主机上，详见[模型与密钥](09-models-and-keys.md)。
3. 如果你更习惯终端，在大脑运行时执行 `pibot brain setup --data <你的数据目录> --lang zh`。交互式向导复用手机设置的主机操作，输入 Key 不回显，可测试连接并选择默认模型，最后打印配对二维码和配对码。非交互终端只会提示从手机设置。
4. 后续可在手机管理设备、模型设置和审批，也可在「设备 › 这台主机 › 添加工作位置」确认后生成一次性工作位置配对码。配对码及含配对码的日志不要分享。可在运行主机上用 `pibot brain pair` 生成手机配对码、`pibot brain pair --runner` 生成工作位置配对码、`pibot brain devices` 列出设备、`pibot brain revoke <ID 或名称>` 撤销设备；指定相同的数据目录。
5. 查看运行状态：`pibot brain status --json` 检查就绪状态（已配置模型且配对可用时 `ready: true`，退出码为 0）；`pibot brain status --json --live` 检查存活状态（只要大脑正常响应控制套接字即退出码 0，Docker `HEALTHCHECK` 使用该模式，因此首次启动尚未配置模型时容器仍保持健康）。

## 命令隔离、网络与能力差异

Linux 通过 bubblewrap 隔离命令，Pi Bot 同时按自身的命令权限策略审批。大脑用普通专用用户运行，不需要 root 或额外权限。若内核不支持普通用户创建 user namespace，或系统安全策略（如 AppArmor）阻止沙箱运行，状态中会明确显示「命令隔离不可用」。此时命令不能自动批准，也不会悄悄绕过沙箱。需要隔离的命令须在隔离恢复后再执行。不要为了消除警告放宽宿主机安全策略。

大脑只需要出站网络，不需要路由器端口转发；手机通过正常的远程连接访问它（能直连就直连，必要时经中继）。

常驻主机上的 Bot 浏览器以无界面方式运行：首次使用时优先用主机上已安装的 Chromium；没有时会先在手机上征得你同意，再下载固定版本并校验 SHA-256 的 Chromium。常驻主机不支持操作电脑、桌面通知、剪贴板及桌面专属界面能力；需要这些能力时请使用另一台支持相关能力的电脑，添加工作位置不会把 NAS 本身变成桌面电脑。

## 外部 Agent

常驻安装包不打包任何第三方 Agent。一个人可以组织一群有名字的 Bot，其中部分 Bot 由外部 Agent 提供能力（如编程助手），并连接所需应用/MCP。例如：你给计划 Bot、文档 Bot 分配工作，将使用编程 Agent 的 Bot 只连接到它需要的项目及 MCP 工具。各层仍受各自权限和审批约束。

在主机上按 Agent 厂商的官方指引安装，确保安装的程序在运行大脑的专用用户的 PATH 上。

请用同一个运行用户在终端执行 Agent 自己的登录命令。向导与状态会显示已探测到的 Agent、安装状态、可确认的版本和登录状态；「登录状态未知」表示 Pi Bot 未能确认登录。向导可将探测到的 Agent 添加成 Bot，并在需要时提示 Agent 自己的登录命令。Pi Bot 不读取、保存它们的登录凭据。若 Agent 需要适配器，向导会先征得同意再下载固定版本适配器；其他厂商特有设置仍按厂商指引完成。

## 备份、更新与排查

- 先正常停止大脑，再完整备份数据目录。原加密口令请另存于密码管理器；不要把口令文件和数据目录放进同一份备份，除非你接受拿到这份备份的人可以解密数据。自定义 Agent 的状态需要另外备份。丢失原口令不能恢复加密密钥，只能新建数据目录，重新配对并填写 Key。
- 更新：停止服务，解压对应架构的新压缩包到新的程序目录，必要时修改服务的程序路径，使用原数据和口令路径重启，再验证状态及手机连接。
- 找不到配对码？在运行主机上执行 `pibot brain pair`，确认网络通畅和数据目录权限。
- 启动失败？确认口令与以前一致，检查数据目录、口令文件属主和权限。不要擅自删除占用锁；请管理员确认旧进程已退出并安全恢复数据。
- 命令隔离不可用？查看状态，向 NAS/Linux 提供商确认内核是否支持普通用户的 user namespace；需要隔离的命令须在隔离恢复后再执行。

[返回指南目录](../README.md)
