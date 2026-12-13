// To-dos tab (maintainers 2026-11-20). Colour, sticker and editor labels shared with the desktop
// come from @pibot/i18n (personalTodos.*).
export const todosZh = {
  todos: "待办",
  todoDayCount: "{date} · {count} 项",
  todoUndated: "未定日期 · {count} 项",
  todoUnsynced: "未同步",
  todoEmptyMonth: "这个月还没有待办。点 ＋ 在选中的那天新建一条。",
  todoOffline: "电脑离线，显示的是上次同步的待办。你的修改会先存在手机上，电脑上线后按顺序同步。",
  todoNeverSynced: "还没有从这台电脑同步过待办，电脑上线后会自动同步。",
  todoDroppedChanged:
    "{count} 条手机上的修改没有同步：电脑上之后又改过这些待办，已保留电脑上的版本。",
  "todoDroppedChanged.one":
    "{count} 条手机上的修改没有同步：电脑上之后又改过这些待办，已保留电脑上的版本。",
  todoDroppedFailed: "{count} 条手机上的修改电脑没有接受，已放弃。",
  "todoDroppedFailed.one": "{count} 条手机上的修改电脑没有接受，已放弃。",
  todoMerged:
    "{count} 条待办在手机和电脑上都改过，已逐项合并：同一项以后改的为准，另一边的值记在这条待办的「修改记录」里。",
  "todoMerged.one":
    "{count} 条待办在手机和电脑上都改过，已逐项合并：同一项以后改的为准，另一边的值记在这条待办的「修改记录」里。",
  todoHistory: "修改记录",
  todoHistoryPhone: "{field}：保留了手机上的修改，电脑上的是「{other}」",
  todoHistoryComputer: "{field}：保留了电脑上的修改，手机上的是「{other}」",
  todoQueueFull: "等待同步的修改太多了，请等电脑上线同步后再改。",
  todoNoDate: "不定日期",
  todoTimeHint: "如 09:30",
  todoTimeInvalid: "时间请写成 09:30 这样的格式。",
  todoNoEnd: "无",
  todoClear: "清除",
  todoSyncedAt: "上次同步 {time}",
  todosFoot: "和电脑上的「个人待办」是同一份。日期不会自动创建日历提醒。",
} as const;
export const todosEn: Record<keyof typeof todosZh, string> = {
  todos: "To-dos",
  todoDayCount: "{date} · {count}",
  todoUndated: "No date · {count}",
  todoUnsynced: "Not synced yet",
  todoEmptyMonth: "No to-dos this month. Tap + to add one on the selected day.",
  todoOffline:
    "Computer offline. Showing the last synced to-dos. Your changes stay on the phone and sync in order when it is back online.",
  todoNeverSynced:
    "To-dos have not been synced from this computer yet. They sync once it is online.",
  todoDroppedChanged:
    "{count} changes made on the phone were not synced: the to-do changed on the computer afterwards, so the computer's version was kept.",
  "todoDroppedChanged.one":
    "{count} change made on the phone was not synced: the to-do changed on the computer afterwards, so the computer's version was kept.",
  todoDroppedFailed: "{count} changes made on the phone were refused by the computer and dropped.",
  "todoDroppedFailed.one":
    "{count} change made on the phone was refused by the computer and dropped.",
  todoMerged:
    "{count} to-dos were changed on both the phone and the computer and were merged field by field: the later change of each field stays, and the other value is in that to-do's change record.",
  "todoMerged.one":
    "{count} to-do was changed on both the phone and the computer and was merged field by field: the later change of each field stays, and the other value is in that to-do's change record.",
  todoHistory: "Change record",
  todoHistoryPhone: "{field}: kept the phone's change; the computer had “{other}”",
  todoHistoryComputer: "{field}: kept the computer's change; the phone had “{other}”",
  todoQueueFull: "Too many changes are waiting to sync. Wait until the computer is online.",
  todoNoDate: "No date",
  todoTimeHint: "e.g. 09:30",
  todoTimeInvalid: "Write the time like 09:30.",
  todoNoEnd: "None",
  todoClear: "Clear",
  todoSyncedAt: "Last synced {time}",
  todosFoot:
    "The same list as Personal to-dos on the computer. Dates do not create calendar reminders.",
};
