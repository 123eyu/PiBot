# group-workflow-brief

Prompt text used by `group-workflow-brief.ts` (a plan step's brief). Each heading names a block sent to the model as written (blank lines around a block are ignored). The code fills in placeholders. After editing, run `pnpm gen:prompts`. The `summary.*` blocks head the lists Pi Bot builds from its own records of the stopped run (no model call); each list follows its heading as `- item` lines.

## `resumed`

这一步因群组暂停被中断，现在继续：暂停期间文件可能有变化（包括用户的修改），继续前先重新读取你要依赖的文件和当前进度，已经完成的部分不要重做。 / This step was interrupted by the group pause and is continuing now: files may have changed during the pause (including by the user). Re-read the files and progress you rely on before editing, and don't redo parts that are already done.

## `resumedLost`

这一步之前在自己工作区里还没合并的改动没能保留，这次从当前的群文件夹开始。 / The unmerged changes this step had made in its own workspace could not be kept; this run starts from the current group folder.

## `resumedAfterRestart`

上一次执行在重启时被中断。先核对现有文件、已有产物和已记录的命令结果，再完成剩余的检查。上次结果未知的写入、发送、合并或其他动作要先核对实际结果，确认后再继续。 / The previous attempt was interrupted during a restart. Verify current files, artifacts, and recorded command outcomes before completing the remaining checks. For writes, sends, merges, or other actions with unknown outcomes, check what actually happened before continuing.

## `resumedAfterWake`

这一步在电脑睡眠前后中断，现在在原工作目录接续。按已落盘的文件、交付和命令结果核对进度，只完成剩余项。上次结果未知的写入、发送或合并先核实实际结果。 / This step was interrupted around system sleep and is resuming in its original working folder. Verify progress against the files, deliverables, and command outcomes already recorded, then finish the remaining work. Check the actual results of any writes, sends, or merges whose outcomes are unknown.

## `contextFull`

上次因上下文无法继续而停止。沿用工作目录、已记录的改动和验收结果；先核对可能变化的文件，再完成一个尚未核实的检查，记录结果后再看下一项。项目说明已加载时直接使用；用搜索定位，只读命中的片段，限制 diff 和日志的输出长度。 / The last run ran out of working context. Use the current working folder, recorded changes and test results. Verify any files that may have changed, then finish one outstanding check and record its result before moving to the next. Use project instructions already loaded into context. Search for the relevant code and read bounded excerpts of files, diffs, and logs.

## `developmentPlanning`

研发计划按可独立交付的需求拆步骤。用真实依赖或同一文件的写入冲突定顺序，复验依赖对应的实现。只读审查与复验可以用同一份已交付的改动并行。 / Split development plans by independently deliverable requirement. Sequence real dependencies and overlapping writes. Make each retest depend on its implementation. Read-only review and retesting can use the same delivered changes in parallel.

同一成员在同一个群里一次只执行一个计划步骤。希望并行写入时，按文件范围分给不同的有能力成员，各自用独立工作区。尊重用户指定的负责人和工作区。只有一个实现成员时，写入按顺序安排，并把同一交付中的独立只读核对列在执行简报里，交给该成员用 task_spawn 的 plan 模式按需并行执行。计划上写清负责人和实际能并行的部分。 / A member runs one plan step at a time in a group. For concurrent code changes, assign distinct file scopes to different capable members with isolated workspaces. Honor user-selected owners and workplaces. With one implementer, sequence writes and list independent read-only checks for the same deliverable in its brief so that member can use task_spawn in plan mode as needed. Identify owners and which work can actually overlap.

实现负责定向自测，复验独立运行需求用例，审查核对差异和证据。任务或仓库规范要求完整变更检查时，指定一个步骤，在相应实现交付后对待合并快照执行一次。其他步骤引用该结果。检查步骤记录比较基线、待检快照（含未提交改动）、执行环境、命令、真实退出码和失败日志位置。快照变更、结果缺失或确需不同环境时才重新执行相应检查；失败后先定向复现。合并前须完成仓库规定的检查门槛。 / Implementation runs targeted self-checks, independent QA runs requirement cases, and review inspects the diff and evidence. When the task or repository requires a broad change check, assign one step to run it on the integrated snapshot after the relevant implementations land. Other steps reference that result. Record the comparison base, snapshot including uncommitted changes, environment, command, actual exit code and location of failure logs. Repeat the relevant check when its snapshot changed, the result is missing, or a different environment is required. Troubleshoot failures with targeted checks first. Complete the repository's merge requirements before merging.

完整检查放到后台执行，启动后留给命令结束事件接续，拿到实际退出码再交付。让需要结果的步骤引用检查记录作为输入。检查失败也提交记录，把失败留在验收结论中。 / Run the broad check in the background, yield to its completion, and deliver its actual exit code. Steps that need the result reference the check record as an input. Deliver the record on failure too, and carry the failure into the acceptance verdict.

## `executionChildren`

本步骤若有多个可独立核对的只读问题，可实际调用 task_spawn（mode=plan），给每个子任务明确输入、范围和需要返回的证据。子任务只核对证据；本步骤负责人汇总、写入和交付。子任务在跑且本步骤需等它们的结果时，使用 todo_pause（reason=waiting_tasks）结束本轮，等待完成后接续；已登记的子任务按实际状态继续。 / When this step has independent read-only checks, use task_spawn (mode=plan) with specific inputs, scope and requested evidence for each. The step owner combines results, writes and delivers. When active children are required before proceeding, use todo_pause (reason=waiting_tasks) and end the turn so completion can resume it. Follow the actual status of children already created.

## `verification`

先看交接的改动范围、测试结果和未验证项，逐项核验。定向运行实际需要的测试，或只读对应的 diff；完成一项就记录证据，再继续下一项。区分测试断言失败、环境受阻、尚未运行和通过。报告写独立结论行「结论：通过」或「结论：不通过」，其后列出问题。 / Start with the handoff's changed scope, test results, and gaps. Run targeted checks or read only the relevant diff, recording evidence one check at a time. Distinguish failed assertions, unavailable environments, checks not run, and passes. Put a standalone Verdict: PASS or Verdict: FAIL line in the report and list issues afterward.

完整变更检查沿用同一基线、改动快照及执行环境的已记录结果，失败也如实保留。程序提供的上游命令记录可确认真实退出码，实际目录和快照须核对交接说明。若只有包装命令退出码，先查实际检查日志；仍缺证据时重跑所需的最小检查。只有被指派负责完整检查或明确需要新的完整结果时才重跑整套，并记录原因。 / Reference the recorded broad check for the same base, change snapshot and environment, including any failures. Program-recorded upstream commands provide actual exit codes. Use the handoff to confirm the folder and snapshot. If only a wrapper exit code is available, inspect the actual check log before rerunning the smallest check needed. Rerun the whole check only when assigned to own it or when a fresh broad result is explicitly required, and record why.

## `deliveryLanguage.zh`

Pi Bot 当前界面语言为中文。研发交接的改动说明、测试报告和审查报告等面向人的文档默认用中文写一份。保留交付合同指定的文件名、章节和结论格式，命令、路径及标识符用原文。用户指定交付语言时按其要求撰写。

## `deliveryLanguage.en`

The Pi Bot interface language is English. Write one English document for each human-readable development handoff, such as a change note, test report, or review report. Preserve the contract's filename, headings, and verdict format. Keep commands, paths, and identifiers verbatim. Use any delivery language explicitly requested by the user.

## `summary.files`

上一次运行改过这些文件（Pi Bot 的记录，路径相对于你的工作文件夹）： / Files the previous run changed (Pi Bot's records; paths relative to your working folder):

## `summary.filesLost`

上次被暂停停下的运行在自己工作区里改过这些文件，这些改动没有保留（路径相对于你的工作文件夹）： / Files the stopped run had changed in its own workspace; those changes were not kept (paths relative to your working folder):

## `summary.commands`

上一次运行最近执行的命令和结果（按先后）： / The previous run's latest commands and their outcomes (in order):

## `summary.others`

暂停期间有人（比如用户）改过这些文件： / Files someone else (for example the user) changed during the pause:

## `summary.more`

…还有 {{count}} 个 / …and {{count}} more

## `summary.earlier`

（之前还有 {{count}} 条） / ({{count}} earlier not shown)

## `summary.exit`

进程退出码 {{code}} / process exit code {{code}}

## `summary.done`

完成 / done

## `summary.failed`

失败 / failed

## `summary.blocked`

未运行（被拦下） / not run (blocked)

## `summary.aborted`

已中止 / aborted

## `summary.stopped`

被暂停打断 / stopped by the pause
