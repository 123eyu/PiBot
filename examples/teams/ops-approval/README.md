# 安全运维与远程审批 · Operations review

[下载模板 · Download template](ops-approval.pibot)

在 GitHub 打开文件后点 **Download raw file**，保留 `.pibot` 后缀。在 Pi Bot 点「＋」→「从 .pibot 文件导入」，核对权限和模型映射后确认导入。如需更换模型，在导入后为各 Bot 设置。打开新群，在输入框下方选择工作文件夹。

On GitHub, use **Download raw file** and keep the `.pibot` extension. In Pi Bot, choose **+ → Import a .pibot file**, check the permissions and model mappings, then confirm. You can change each Bot’s model after import. Open the group and select its working folder below the composer.

在工作文件夹里准备你自己的只读健康检查脚本。模板不带脚本，不授予额外权限。先配对 Android 手机或 iPhone（TestFlight 公测版），并在权限设置中检查命令和沙箱内命令的询问策略。只有 Pi Bot 实际发出的、允许远程处理的审批卡才能在手机上确认。需要电脑确认的操作仍在电脑处理。高危变更默认停在方案阶段，另行发起并按实际策略审批。

Provide an existing read-only health check in the selected folder. No scripts or additional grants are bundled. Pair an Android phone or iPhone (TestFlight beta) and review command and sandbox approval settings. Only eligible approval cards can be answered on the phone. Desktop-only actions stay on desktop. High-risk changes stop at a proposal and require a separate request under the configured policy.

> 先检查我指定的本地健康检查脚本是否只读。确认后按现有权限运行，汇报退出码和异常。只给出修复方案与回滚步骤，不改配置、不重启。
>
> Inspect my local health check for side effects. If read-only, run it under the current policy. Report its exit code, anomalies, proposed fixes and rollback steps. Do not change settings or restart services.

[手机配对与审批](../../../docs/guide/zh/11-phone-app.md) · [Phone and approvals](../../../docs/guide/en/11-phone-app.md)
