# 代码双审开发团队 · Code review

[下载模板 · Download template](code-review.pibot)

在 GitHub 打开文件后点 **Download raw file**，保留 `.pibot` 后缀。在 Pi Bot 点「＋」→「从 .pibot 文件导入」，核对权限和模型映射后确认导入。如需更换模型，在导入后为各 Bot 设置。打开新群，在输入框下方选择工作文件夹。

On GitHub, use **Download raw file** and keep the `.pibot` extension. In Pi Bot, choose **+ → Import a .pibot file**, check the permissions and model mappings, then confirm. You can change each Bot’s model after import. Open the group and select its working folder below the composer.

## 接入 Claude Code 和 Codex · Connect the agents

模板导入的是统筹和两个普通 Bot，能先体验分工。文件不能绑定本机外部 Agent。要由真实工具执行，先在「＋」新建 Bot 时选「外部 Agent」，添加 Claude Code（界面可能显示 Claude Agent）与 Codex。在群设置的「成员」里先加这两位，再移出「实现席」和「复核席」，保留研发统筹。确认两个工具都能访问同一项目。外部 Agent 沿用各自的账号和权限。

The file creates a lead and two ordinary Bots. To use the actual tools, add Claude Code (shown as Claude Agent in some versions) and Codex as external agents. Add both to the group before removing Builder and Reviewer. Keep the lead and check that both agents can access the same project. Each uses its own account and access settings.

> 请先列出验收条件。让 Claude Code 修复搜索框清空后仍显示旧结果的问题并运行相关测试，让 Codex 独立检查空输入和请求乱序。修复后再复核，不提交。
>
> Have Claude Code fix stale search results after clearing the input and run the relevant tests. Ask Codex to review empty queries and out-of-order responses independently, then recheck fixes. Do not commit.

[外部 Agent](../../../docs/guide/zh/02-bots-and-roles.md) · [Group members](../../../docs/guide/en/06-groups.md)
