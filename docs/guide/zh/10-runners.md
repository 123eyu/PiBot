# 10 · 工作位置：在另一台电脑、服务器或 WSL 里干活

**工作位置**就是 Bot 干活的那台机器。默认是你正在用的这台电脑，也可以是另一台电脑、一台服务器，或者 Windows 里的 WSL。旧版本把它叫作「执行端」。

加了别的工作位置后，Bot 可以在那台机器的文件夹里读写文件、运行命令；模型调用、聊天记录和权限判定仍在你这台电脑上。

适合：代码和数据在一台常开的机器或服务器上，或者需要在另一种系统上跑命令。

本页内容：

- [选哪种方式](#选哪种方式)
- [添加 SSH 主机或 WSL](#添加-ssh-主机或-wsl)
- [在另一台机器上安装 Pi Bot Runner](#在另一台机器上安装-pi-bot-runner)
- [一条命令部署（Docker）](#一条命令部署docker)
- [配对](#配对)
- [让话题在工作位置的文件夹里工作](#让话题在工作位置的文件夹里工作)
- [命令和审批](#命令和审批)
- [管理和撤销](#管理和撤销)
- [命令行参考](#命令行参考)

## 选哪种方式

在电脑上打开 设置 › 远程访问 ›「添加设备」›「添加工作位置」：

| 选项 | 适合 | 怎么连 |
|---|---|---|
| 这台电脑 | 默认 | 不用添加，在聊天的输入框下方选文件夹 |
| WSL | Windows 上已装好自己的发行版；没检测到就不显示 | 选发行版，自动安装 |
| SSH 主机 | 能用 SSH 密钥登录的 Linux 或 macOS 机器 | 填地址，自动安装 |
| 其他设备 | 没有 SSH 的机器、Windows 电脑、Docker | 先装 Pi Bot Runner，再用配对码 |

## 添加 SSH 主机或 WSL

![添加 SSH 主机工作位置](../images/zh/devices-add-ssh.png)

1. 选「SSH 主机」，填「SSH 别名或用户@地址」，或从「SSH 配置里的主机」里选一台。用 WSL 时选一个发行版。
2. 点「连接并安装」。页面依次显示「正在检查登录…」「正在安装…」「正在连接…」，途中可以取消。
3. 第一次连一台 SSH 主机时会显示它的指纹。核对是你的机器后，点「信任此指纹」。

要知道的几点：

- **先配好密钥登录**。Pi Bot 用电脑自带的 SSH 程序连接，不在 Pi Bot 里输入密码，也不读你的私钥。需要密码、二次验证或密钥口令的主机，请先在终端里配好。
- 信任一台主机，会在 `~/.ssh/known_hosts` 里加一行。主机的指纹和记住的不一样时，Pi Bot 会拒绝连接，请在终端里核实。
- 安装包由这台电脑从 GitHub 下载并校验，再传到对方机器，装在对方用户目录的 `.pibot-runner` 下，不需要管理员权限。
- 对方机器不用开新的端口，也不经过中继，数据只在这两台机器之间走。
- 支持 64 位的 Linux 和 macOS。Windows 电脑本身不能用 SSH 方式添加，请用「其他设备」。
- 最多添加 16 个，只能在这台电脑的 Pi Bot 里添加，手机上不能。

## 在另一台机器上安装 Pi Bot Runner

**Pi Bot Runner** 是装在那台机器上的小程序，只有「其他设备」这种方式需要自己装。从官网 [pibot.space](https://pibot.space) 下载，版本号和桌面 Pi Bot 一致。

| 系统 | 形式 | 说明 |
|---|---|---|
| Windows | 安装程序 `.exe`（按用户安装，不需要管理员） | 托盘程序；把 `pibot` 命令加进用户 PATH；开始菜单有配对和状态入口；安装时可选「登录时自动启动」 |
| macOS | 托盘程序 | 菜单栏里可以看状态、配对、打开日志、退出 |
| Linux | `.deb` / `.rpm` | 命令行程序，装到 `/opt/pibot-runner`，命令为 `pibot`；需要 `bubblewrap` 和 `socat` |

Linux 上让它随用户登录常驻：

```sh
systemctl --user enable --now pibot-runner
```

## 一条命令部署（Docker）

在 64 位 Linux Docker 主机上，使用和[常驻大脑](18-resident-host.md)相同的镜像。在桌面 Pi Bot、手机端「设备 › 添加工作位置」，或在常驻大脑主机上运行 `pibot brain pair --runner` 获取一次性配对码，在私密终端里将 `PIBOT_RUNNER_PAIR_CODE` 设为该配对码，再运行下面的命令。

```sh
docker run -d --name pibot-runner --init --restart unless-stopped --stop-timeout 120 \
  --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
  --security-opt systempaths=unconfined --security-opt no-new-privileges --cap-drop ALL \
  -v runner-data:/data -v runner-secret:/run/secrets/pibot \
  -e PIBOT_RUNNER_PAIR_CODE "${PIBOT_IMAGE:-ghcr.io/pibotspace/pibot:latest}" runner
```

也可以使用[工作位置 Compose 文件](../../../docker/resident/docker-compose.runner.yml)。它需要独立的数据卷和口令卷。重建容器时请保留这两个卷，并省略配对码。运行 `docker exec pibot-runner pibot runner status --json` 查看连接状态。若命令隔离无法启动，请查看容器日志并使用上面的安全选项。

## 配对

「其他设备」用配对码添加。配对通过中继交换一次性配对码，之后两端端到端加密通信；能在同一局域网直连时会自动直连。

**在电脑上（Pi Bot）：**

1. 打开 设置 › 远程访问。
2. 打开「允许已配对设备连接」。开关下方说明了中继能看到什么（IP、连接时间、帧大小和在线状态，只转发端到端加密的数据，不保存聊天）。
3. 点「添加设备」›「添加工作位置」›「其他设备」。若大脑运行在常驻主机上，在手机端「设备」里点「添加工作位置」，或在主机终端运行 `pibot brain pair --runner --data <数据目录>`，生成一次性配对码。

![添加设备](../images/zh/devices-add-menu.png)

**在另一台机器上：**

4. 复制电脑显示的配对码。在 Pi Bot Runner 的图标菜单里点「配对…」后粘贴，或运行 `pibot runner pair "<配对码>"`。码 10 分钟有效，只能用一次；「换一个」或收起卡片会让旧码作废。可以加 `--name "构建机"` 起名。
5. 自建中继地址已包含在码的 `@` 后，另一台机器会自动使用并记住，无需另填。旧版 Pi Bot Runner 仍可运行 `pibot runner pair` 显示本机码，再在电脑上点「工作位置已经给了配对码？改为输入」。

![添加工作位置](../images/zh/devices-add-runner.png)

配对成功后，它出现在 设置 › 远程访问 的「工作位置」列表里，显示在线状态和连接方式（直连 · 局域网 / 直连 · 跨网络 / 经中继）。两端必须用同一个中继（默认是官方中继）。

## 让话题在工作位置的文件夹里工作

有两种方式：

- **自己选**：点输入框下方的文件夹名 ›「选择工作位置上的文件夹…」，逐级浏览那台机器的文件夹，点「用这个文件夹」。工作位置离线时这一项不可选。
- **Bot 提议**：Bot 发现要在别处做时，会发一张「… 提议换到工作位置上工作」的卡片，写明是哪个工作位置和文件夹。点「换过去」后，这个话题从下一条消息起在那个文件夹里工作（只读参考和追加的可写文件夹会清空）；点「不换」什么都不变。

请选对方本地磁盘上的项目文件夹。Pi Bot Runner 自己的数据目录、系统目录、磁盘根目录、映射盘和网络共享不能用。一个话题的主文件夹和只读参考必须在同一台设备上。群聊也可以把群的文件夹设到工作位置上。

## 命令和审批

Bot 在工作位置上跑命令、读写文件，和在本机一样经过你这台电脑上的权限判定和审批，审批卡会写明在哪里运行。

- **Linux / macOS**（包括 WSL 里的 Linux）：命令在那台机器的隔离环境里运行。Linux 需要 `bubblewrap` 和 `socat`；没装时会显示「需要隔离的命令已停用」并提示怎么装。
- **Windows**：没有可用的隔离时，确认只读的命令可以直接运行；开启自动批准模式并同意无隔离运行后，普通命令可以直接运行；危险或无法解析的命令仍会询问。

在别的工作位置上，Bot 不能写工作文件夹以外的地方，看文件夹外的文件也仍按原规则询问。

工作位置离线时，正在等它的步骤会失败并说明原因。连上后会自动恢复连接，再重试那一步，或改用本机文件夹。

## 管理和撤销

**SSH 主机和 WSL**：每一个都显示在线状态和上次连接时间，可以「断开」「重新连接」或「移除」。移除时可以勾选「同时从工作位置删除 Pi Bot 安装的文件」。

**用配对码添加的**：在 设置 › 远程访问 点它，可以改名、查看它能给 Bot 用的能力、「撤销配对」。

- 撤销后，它无法再连接。
- 如果它当时离线，撤销通知送不到，可以选「仍然移除」：本机信任立刻撤销，它无法再连接；那台机器上仍留着自己的配对信息，在图标菜单里点「解除配对…」，或运行 `pibot runner revoke` 清掉。

## Pi Bot Runner 的运行方式

**Windows / macOS（托盘）**：安装后托盘程序会自动启动；菜单里可以看状态、配对、打开日志、设置登录时启动、退出。退出时会先等正在运行的部分停下；已经不响应时，会核对进程后结束它，再退出。

**Linux（命令行）**：

```sh
pibot runner start                 # 前台运行，Ctrl+C 停止
pibot runner start --daemon        # 后台运行
pibot runner install-service       # 写入 systemd 用户服务（不立刻启动）
systemctl --user enable --now pibot-runner
loginctl enable-linger "$USER"     # 可选：退出登录后也保持运行
```

设备密钥优先存在系统的凭据存储里（macOS 钥匙串、Windows、Linux 的 Secret Service）。没有图形会话的 Linux 服务器上没有 Secret Service 时，改存成加密文件，需要一个口令：

- 交互运行时会提示输入口令。
- 后台或 systemd 运行时，把口令写进 `~/.config/pibot-runner/env`（权限设为 600）：

  ```sh
  mkdir -p ~/.config/pibot-runner
  printf 'PIBOT_RUNNER_PASSPHRASE=%s\n' '你的口令' > ~/.config/pibot-runner/env
  chmod 600 ~/.config/pibot-runner/env
  ```

  没给口令时程序会停在 `passphrase_required`。

服务器有固定地址时，可以用 `--listen <IP:端口>`（可重复）让桌面直接连过来，少走中继。

## 使用自建中继

电脑给码，粘贴即可。码里包含已校验的中继地址，配对后会记住。若显式传 `--relay` 且与码不同会报错；无后缀的码沿用 `--relay` / 环境变量 / 官方中继。旧方式可用 `pibot runner pair --relay wss://relay.example.com`。

## 状态、日志和常见问题

- `pibot runner status` 看是否在运行、是否已配对、连接方式；加 `--json` 给脚本用。
- 数据和日志目录：macOS `~/Library/Application Support/Pi Bot Runner`；Windows `%LOCALAPPDATA%\Pi Bot Runner`；Linux `~/.local/share/pibot-runner`（或 `$XDG_DATA_HOME/pibot-runner`）。日志在其中的 `logs/<日期>.log`，托盘菜单的「打开日志」直接打开这个文件夹。
- 电脑上显示工作位置离线：先确认两端用的是同一个中继；再看 Pi Bot Runner 日志里有没有 `connection_failed`。
- `passphrase_required`：见上面的口令说明。
- 想换到另一台电脑配对：先在原来的 Pi Bot 里移除，再在那台机器上运行 `pibot runner pair`。

## 从源码运行

开源仓库里可以不打包直接运行（需要 Node，版本见仓库的 `.nvmrc`，以及 pnpm）：

```sh
pnpm install
node apps/runner/bin/pibot.mjs runner pair --data-dir ./runner-data
node apps/runner/bin/pibot.mjs runner start --data-dir ./runner-data
pnpm runner:package               # 打出当前平台的安装包
```

## 命令行参考

```text
pibot runner start [--daemon] [--listen <IP:端口>]   启动（Linux 可用 --daemon 后台运行）
pibot runner stop                                   停止
pibot runner status [--json]                        查看状态
pibot runner pair [<code>] [--name <设备名>] [--relay <wss://…>]   生成一次性配对码
pibot runner revoke                                 删除本机的配对
pibot runner tray                                   启动托盘程序（Windows / macOS）
pibot runner install-service / uninstall-service    安装 / 卸载 Linux systemd 用户服务
pibot --version                                     版本号
```

环境变量：`PIBOT_RUNNER_PAIR_CODE` 在未配对时为前台 `runner start` 提供一次性配对码；`PIBOT_DATA_DIR` 指定数据目录；`PIBOT_RUNNER_RELAY` 指定中继（默认官方 `wss://relay.pibot.space`）；`PIBOT_RUNNER_PASSPHRASE` 用于无图形界面启动时解密本机凭据文件。
