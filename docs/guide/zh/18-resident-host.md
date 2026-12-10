# 18 · 常驻主机（NAS 与树莓派）

不用让桌面电脑一直开机，也可以使用 Pi Bot。常驻主机将大脑放在你自己常开的 64 位 Linux 设备上，手机是操作界面。

| 部分 | 运行位置 | 负责什么 |
|---|---|---|
| 大脑 | NAS、树莓派或 Linux 服务器 | Bot、模型与密钥、聊天、群、例行任务、审批和数据 |
| 执行端 Runner | 可选的另一台电脑 | 在它自己的工作文件夹完成经过授权的任务，见[执行端](10-runners.md) |
| 手机 | Pi Bot App | 聊天、首次设置模型、审批和管理主机 |

执行端不是大脑：服务器上只安装 Runner 并不会建立一个 Bot 团队。常驻大脑也能在本机执行获准的任务。无需开着桌面 App，也不需要公网网页管理端口。

## Docker 安装

需要支持较新 Compose 的 Docker、出站网络、x86-64 或 ARM64 NAS/Linux 服务器，以及持久化存储。树莓派请使用 64 位系统，推荐至少 4 GB 内存，数据放 SSD，不放 SD 卡。两种 CPU 架构使用同一个镜像名称。

1. 从对应版本的源码下载 [docker-compose.yml](../../../docker/resident/docker-compose.yml)。稳定版镜像为 `ghcr.io/w01fb0ss/pibot:latest`；也可以把 `latest` 改为具体版本号，便于控制更新。
2. 创建安全、独立的加密口令，将它保存到 Compose 文件旁的 `brain-passphrase` 文件（建议使用安全的本地编辑工具，不留临时副本）。文件应只有容器 UID/GID 10001 能读取；在 Linux 上可执行 `sudo chown 10001:10001 brain-passphrase`、`sudo chmod 0400 brain-passphrase`。另行安全备份口令。本地 Compose 的文件型 secret 使用源文件属主和权限（不要依赖 Compose uid/gid/mode 覆盖）。主机启动时从 Docker secret 文件读取，不要把口令放在 Compose 内容或终端命令行里。
3. 在这个目录中运行：

   ```sh
   docker compose up -d
   docker compose logs -f brain
   ```

4. 等待输出配对二维码与配对码。如果过期，在终端运行 `docker compose exec brain pibot brain pair`。用 `docker compose exec brain pibot brain status` 查看模型设置、版本、配对设备数量及命令隔离状态。首次还没有设置模型时，健康检查可能显示 unhealthy。

命名卷 `brain-data` 挂载在 `/data`，保存大脑的持久化状态。若改为绑定挂载，主机目录须归 UID/GID 10001 所有且权限为 0700。Bot 需要工作的文件夹请单独挂载，例如 `./work:/work`，再在 Pi Bot 中授权给需要的 Bot。只挂载必要的目录，不挂载 Docker socket、宿主机根目录或整个个人主目录。

### 群晖 Synology Container Manager

- 在套件中心安装 **Container Manager**（NAS 型号须支持）。
- 在 File Station 新建专用项目目录，放入 Compose 文件与私有口令文件；按上述要求设置属主及权限（必要时通过 NAS 管理员 SSH 终端操作）。
- 在 Container Manager 中选择 **项目 → 新增**，选择该目录并导入 Compose 文件。启动项目后查看 brain 容器日志，获取配对码。
- Docker 卷使用持久化存储，或将有正确权限的独立数据目录绑定挂载。无需对外发布端口。

### 威联通 QNAP Container Station

- 在 App Center 安装 **Container Station**，用 Compose YAML 创建应用，使用专用项目目录保存数据与口令文件。如果 YAML 编辑器不支持 secret 语法，可将口令文件只读挂载到 `/run/secrets/brain_passphrase`，环境变量 `PIBOT_BRAIN_PASSPHRASE_FILE` 的值填写该路径，不直接填口令。
- 部署应用，查看日志并配对。若当前 Container Station 版本不能表达 Compose 的隔离参数或 secret 挂载，可使用 NAS 终端/SSH 执行 Compose。

### Unraid

- 在 **Docker** 页面启用 Docker，添加容器，镜像填写 `ghcr.io/w01fb0ss/pibot:latest`。
- 将选定应用数据存储中的独立私有目录读写挂载到 `/data`（UID/GID 10001、权限 0700）。将口令文件只读挂载到 `/run/secrets/brain_passphrase`；新增变量 `PIBOT_BRAIN_PASSPHRASE_FILE`，值填写 `/run/secrets/brain_passphrase`。
- 在高级设置中按 Docker Compose 示例配置隔离参数（若系统支持），默认使用桥接网络，不发布端口。开启自动启动，随后查看日志。也可以直接在主机终端使用 Compose。

较旧的 NAS 系统可能无法在界面配置所需参数；有条件时用主机终端运行 Compose 示例。不要用特权模式代替隔离参数。

### 普通 Linux 与树莓派（Docker）

按发行版说明安装 Docker Engine 和 Compose 插件。在树莓派上将 Docker 存储放到 SSD，或把命名卷改成 SSD 上的专用私有目录。按前面的通用步骤启动即可。

## Linux 与树莓派（不使用 Docker）

从 [GitHub Releases](https://github.com/w01fb0ss/PiBot/releases) 下载与 `uname -m` 对应的常驻 Linux 压缩包（`x86_64` 对应 x64，`aarch64` 对应 arm64），使用支持 glibc 的 64 位 Linux 和较新的内核。包自带 Node 和运行依赖，无需另行安装 Node。

对于 Debian 系统（包括 64 位 Raspberry Pi OS），安装系统依赖并解压（将 VERSION、ARCH 换成实际版本号及架构）：

```sh
sudo apt install bubblewrap socat git ca-certificates libstdc++6
sudo mkdir -p /opt/pibot-resident
sudo tar --no-same-owner -xzf PiBot-Resident-VERSION-linux-ARCH.tar.gz -C /opt/pibot-resident
mkdir -m 700 -p "$HOME/.local/share/pibot-brain"
/opt/pibot-resident/linux-ARCH/pibot brain serve --data "$HOME/.local/share/pibot-brain"
```

程序文件由 root 安装，运行用户不能修改；启动大脑请用普通专用用户，不使用 root。树莓派的数据路径请换成 SSD 上的私有目录。若没有指定口令来源，终端将不回显地询问加密口令。其他命令也要指定同一个数据目录。若希望重启后自动运行，可按安装位置调整包内的 `apps/cli/systemd/pibot-brain.service` 用户服务模板（程序、数据和口令文件路径），保存到 `~/.config/systemd/user/`，执行 `systemctl --user enable --now pibot-brain`。启用前请在 `~/.config/pibot-brain/` 创建仅运行用户可读的私有口令文件。文件方式仅接受该目录或 Linux 的 `/run/secrets/` 内文件：它们是硬保护路径。文件须归运行用户所有，无组及其他用户权限、无其他硬链接，且不能链接到保护目录以外。若需要用户退出登录后服务仍运行，由管理员为该专用用户启用 lingering。

## 配对并设置

1. 手机打开 Pi Bot，选「连接你的电脑」，扫描终端或容器日志中的二维码，也可输入配对码。若两端显示确认码，请核对一致。
2. 配对后进入「设置这台主机」，选择模型服务商、输入 API Key、测试连接、选择默认模型。密钥保存在主机上，详见[模型与密钥](09-models-and-keys.md)。
3. 如果你更习惯终端，在大脑运行时执行 `pibot brain setup --data <你的数据目录> --lang zh`（或 `docker compose exec brain pibot brain setup --lang zh`）。交互式向导复用手机设置的主机操作，输入 Key 不回显，可测试连接并选择默认模型，最后打印配对二维码和配对码。非交互终端只会提示从手机设置。
4. 后续可在手机管理设备、模型设置和审批。配对码及含配对码的日志不要分享。可在运行主机上用 `pibot brain pair` 生成新码、`pibot brain devices` 列出设备、`pibot brain revoke <ID 或名称>` 撤销设备；指定相同的数据目录。

## 命令隔离、网络与能力差异

Linux 通过 bubblewrap 隔离命令。Compose 示例删除了 Linux capabilities，并禁止提权。Docker 默认 seccomp 与 AppArmor 策略可能阻止 bubblewrap 创建嵌套的用户、挂载和网络 namespace，所以示例对容器取消这两项默认限制；Pi Bot 仍按自身的命令权限策略和沙箱运行。不要使用 `--privileged` 或添加宿主机 capabilities。若 NAS 内核不支持普通用户创建 user namespace，或容器策略阻止沙箱运行，状态中会明确显示「命令隔离不可用」。之后命令只能逐条批准，不能自动批准；请只批准你能理解的命令。操作系统沙箱不可用时，获批程序不受操作系统隔离；不要批准可能读取运行用户数据的任意代码。不要为了消除警告放宽宿主机安全策略。

大脑只需要出站网络，不需要路由器端口转发。支持的 Linux Docker 环境可按需启用示例里注释的 `network_mode: host`，此时容器共享主机网络 namespace 而非 Docker 桥接网络，用于局域网发现；否则使用正常的远程连接（能直连就直连，必要时经中继）。

常驻主机不支持操作电脑、Bot 浏览器、桌面通知、剪贴板及桌面专属界面能力。涉及网页时可使用获准的网页抓取，或使用另一台支持相关能力的电脑；Runner 不会把 NAS 本身变成桌面电脑。当前不包含无界面浏览器。

## 外部 Agent

默认镜像不打包任何第三方 Agent。一个人可以组织一群有名字的 Bot，其中部分 Bot 由外部 Agent 提供能力（如编程助手），并连接所需应用/MCP。例如：你给计划 Bot、文档 Bot 分配工作，将使用编程 Agent 的 Bot 只连接到它需要的项目及 MCP 工具。各层仍受各自权限和审批约束。

在主机上按 Agent 厂商的官方指引安装，或在容器中基于常驻镜像扩展。创建 Dockerfile，使用 `FROM ghcr.io/w01fb0ss/pibot:<版本>`，临时切换 `USER root` 执行厂商提供的安装步骤（安装的程序应在 UID 10001 的 PATH 上），最后恢复 `USER pibot`。将 Compose 改为构建/使用自定义镜像。若需保存 Agent 自己的设置，只将厂商所需的专用配置目录单独挂载为私有持久卷，不要把密钥打入镜像，也不要挂载整个原有主目录。

请用同一个运行用户在终端（容器中也一样）执行 Agent 自己的登录命令。向导与状态会显示已探测到的 Agent、安装状态、可确认的版本和登录状态；「登录状态未知」表示 Pi Bot 未能确认登录。向导可将探测到的 Agent 添加成 Bot，并在需要时提示 Agent 自己的登录命令。Pi Bot 不读取、保存它们的登录凭据。若 Agent 需要适配器，向导会先征得同意再下载固定版本适配器；其他厂商特有设置仍按厂商指引完成。

## 备份、更新与排查

- 先正常停止大脑，再完整备份 `/data` 数据卷（或非 Docker 数据目录）。原加密口令请另存于密码管理器；自定义 Agent 的状态需要另外备份。丢失原口令不能恢复加密密钥，只能新建数据目录，重新配对并填写 Key。
- Docker：备份后修改固定版本标签（若有），执行 `docker compose pull`、`docker compose up -d`。不想删除数据时不要运行 `docker compose down -v`。非 Docker：停止服务，解压对应架构的新压缩包到新的程序目录，必要时修改服务的程序路径，使用原数据和口令路径重启，再验证状态及手机连接。
- 找不到配对码？在运行主机上执行 `pibot brain pair`，确认网络通畅和数据目录权限。
- 启动失败？确认口令与以前一致，检查数据目录、口令文件属主和权限。不要擅自删除占用锁；请管理员确认旧进程已退出并安全恢复数据。
- 命令隔离不可用？查看状态，向 NAS/Linux 提供商确认内核及容器兼容性，此时仍必须逐条审批命令。

[返回指南目录](../README.md)
