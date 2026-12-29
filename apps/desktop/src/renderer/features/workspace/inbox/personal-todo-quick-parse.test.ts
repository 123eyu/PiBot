import { localDeadline } from "@pibot/client-core";
import { describe, expect, it } from "vitest";
import { parseQuickTodo, quickDateChoices } from "./personal-todo-quick-parse.ts";

// Thursday, Dec 24, 2026 at 10:00 local time.
const NOW = new Date(2026, 11, 24, 10, 0, 0);

describe("parseQuickTodo", () => {
  it("parses attached Chinese relative dates and weekdays with dayparts", () => {
    expect(parseQuickTodo("明天下午 3 点 开会", NOW)).toEqual({
      title: "开会",
      dueAt: localDeadline("2026-12-25", "15:00"),
    });
    expect(parseQuickTodo("明天 下午 3 点 开会", NOW)).toEqual({
      title: "开会",
      dueAt: localDeadline("2026-12-25", "15:00"),
    });
    expect(parseQuickTodo("下周一晚上 8 点 读书", NOW)).toEqual({
      title: "读书",
      dueAt: localDeadline("2026-12-28", "20:00"),
    });
    expect(parseQuickTodo("周五下午 3 点 交稿", NOW)).toEqual({
      title: "交稿",
      dueAt: localDeadline("2026-12-25", "15:00"),
    });
    expect(parseQuickTodo("后天上午 10 点半 复盘", NOW)).toEqual({
      title: "复盘",
      dueAt: localDeadline("2026-12-26", "10:30"),
    });
  });

  it("handles no-space Chinese times, minutes, colon times, and before suffixes", () => {
    expect(parseQuickTodo("明天 下午 3:30 开会", NOW)).toEqual({
      title: "开会",
      dueAt: localDeadline("2026-12-25", "15:30"),
    });
    expect(parseQuickTodo("明天下午3:30 开会", NOW)).toEqual({
      title: "开会",
      dueAt: localDeadline("2026-12-25", "15:30"),
    });
    expect(parseQuickTodo("下午 3 点 5 个人开会", NOW)).toEqual({
      title: "5 个人开会",
      dueAt: localDeadline("2026-12-24", "15:00"),
    });
  });

  it("handles contracted day+daypart and noon/midnight daypart semantics", () => {
    expect(parseQuickTodo("今晚 8 点 读书", NOW)).toEqual({
      title: "读书",
      dueAt: localDeadline("2026-12-24", "20:00"),
    });
    expect(parseQuickTodo("明早 9 点 晨会", NOW)).toEqual({
      title: "晨会",
      dueAt: localDeadline("2026-12-25", "09:00"),
    });
    expect(parseQuickTodo("明天中午 12 点 吃饭", NOW)).toEqual({
      title: "吃饭",
      dueAt: localDeadline("2026-12-25", "12:00"),
    });
    expect(parseQuickTodo("明天中午 1 点 咖啡", NOW)).toEqual({
      title: "咖啡",
      dueAt: localDeadline("2026-12-25", "13:00"),
    });
    expect(parseQuickTodo("明天凌晨 1 点 发版", NOW)).toEqual({
      title: "发版",
      dueAt: localDeadline("2026-12-25", "01:00"),
    });
    expect(parseQuickTodo("明天傍晚 6 点 跑步", NOW)).toEqual({
      title: "跑步",
      dueAt: localDeadline("2026-12-25", "18:00"),
    });
  });

  it("avoids false positives on ordinary Chinese prose and invalid times", () => {
    expect(parseQuickTodo("整理 下午3点的会议纪要", NOW)).toEqual({
      title: "整理 下午3点的会议纪要",
      dueAt: null,
    });
    expect(parseQuickTodo("下午3点建议", NOW)).toEqual({
      title: "下午3点建议",
      dueAt: null,
    });
    expect(parseQuickTodo("下午3点半年总结", NOW)).toEqual({
      title: "下午3点半年总结",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点半价活动", NOW)).toEqual({
      title: "明天下午3点半价活动",
      dueAt: null,
    });
    expect(parseQuickTodo("明晚8点20 份材料", NOW)).toEqual({
      title: "明晚8点20 份材料",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点3分熟牛排", NOW)).toEqual({
      title: "明天下午3点3分熟牛排",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点10分制讨论", NOW)).toEqual({
      title: "明天下午3点10分制讨论",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点到5点开会", NOW)).toEqual({
      title: "明天下午3点到5点开会",
      dueAt: null,
    });
    expect(parseQuickTodo("整理 下午3点的会议纪要", NOW)).toEqual({
      title: "整理 下午3点的会议纪要",
      dueAt: null,
    });
    expect(parseQuickTodo("下午3点建议", NOW)).toEqual({
      title: "下午3点建议",
      dueAt: null,
    });
    expect(parseQuickTodo("下午3点半年总结", NOW)).toEqual({
      title: "下午3点半年总结",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点半价活动", NOW)).toEqual({
      title: "明天下午3点半价活动",
      dueAt: null,
    });
    expect(parseQuickTodo("明晚8点20 份材料", NOW)).toEqual({
      title: "明晚8点20 份材料",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点3分熟牛排", NOW)).toEqual({
      title: "明天下午3点3分熟牛排",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点10分制讨论", NOW)).toEqual({
      title: "明天下午3点10分制讨论",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点到5点开会", NOW)).toEqual({
      title: "明天下午3点到5点开会",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午茶安排", NOW)).toEqual({
      title: "明天下午茶安排",
      dueAt: null,
    });
    expect(parseQuickTodo("今天晚上吃什么", NOW)).toEqual({
      title: "今天晚上吃什么",
      dueAt: null,
    });
    expect(parseQuickTodo("今天的3点建议", NOW)).toEqual({
      title: "今天的3点建议",
      dueAt: null,
    });
    expect(parseQuickTodo("讨论明天下午 3 点的会", NOW)).toEqual({
      title: "讨论明天下午 3 点的会",
      dueAt: null,
    });
    expect(parseQuickTodo("今晚吃什么", NOW)).toEqual({
      title: "今晚吃什么",
      dueAt: null,
    });
    expect(parseQuickTodo("下午茶计划", NOW)).toEqual({
      title: "下午茶计划",
      dueAt: null,
    });
    expect(parseQuickTodo("下午 25 点 开会", NOW)).toEqual({
      title: "下午 25 点 开会",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午25点 开会", NOW)).toEqual({
      title: "明天下午25点 开会",
      dueAt: null,
    });
    expect(parseQuickTodo("下周一晚上8:70 读书", NOW)).toEqual({
      title: "下周一晚上8:70 读书",
      dueAt: null,
    });
    expect(parseQuickTodo("明晚8点75分 看书", NOW)).toEqual({
      title: "明晚8点75分 看书",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3个人开会", NOW)).toEqual({
      title: "明天下午3个人开会",
      dueAt: null,
    });
    expect(parseQuickTodo("明晚8点750分 看书", NOW)).toEqual({
      title: "明晚8点750分 看书",
      dueAt: null,
    });
    expect(parseQuickTodo("明晚8点 750分 看书", NOW)).toEqual({
      title: "明晚8点 750分 看书",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点 750分 开会", NOW)).toEqual({
      title: "明天下午3点 750分 开会",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点75分分享会", NOW)).toEqual({
      title: "明天下午3点75分分享会",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点75分开会", NOW)).toEqual({
      title: "明天下午3点75分开会",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点75开会", NOW)).toEqual({
      title: "明天下午3点75开会",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点60之前 交稿", NOW)).toEqual({
      title: "明天下午3点60之前 交稿",
      dueAt: null,
    });
    expect(parseQuickTodo("明晚8点75看书", NOW)).toEqual({
      title: "明晚8点75看书",
      dueAt: null,
    });
  });

  it("preserves existing Chinese and English date/time behavior", () => {
    expect(parseQuickTodo("明天 开会 下午3点", NOW)).toEqual({
      title: "开会",
      dueAt: localDeadline("2026-12-25", "15:00"),
    });
    expect(parseQuickTodo("明天下午3点半岛酒店集合", NOW)).toEqual({
      title: "明天下午3点半岛酒店集合",
      dueAt: null,
    });
    expect(parseQuickTodo("明天下午3点前台集合", NOW)).toEqual({
      title: "明天下午3点前台集合",
      dueAt: null,
    });
    expect(parseQuickTodo("明天 10 点 发周报", NOW)).toEqual({
      title: "发周报",
      dueAt: localDeadline("2026-12-25", "10:00"),
    });
    expect(parseQuickTodo("明天 10点30 发周报", NOW)).toEqual({
      title: "发周报",
      dueAt: localDeadline("2026-12-25", "10:30"),
    });
    expect(parseQuickTodo("明天10点30 发周报", NOW)).toEqual({
      title: "发周报",
      dueAt: localDeadline("2026-12-25", "10:30"),
    });
    expect(parseQuickTodo("10点30 开会", NOW)).toEqual({
      title: "开会",
      dueAt: localDeadline("2026-12-24", "10:30"),
    });
    expect(parseQuickTodo("下午3点30 名单确认", NOW)).toEqual({
      title: "名单确认",
      dueAt: localDeadline("2026-12-24", "15:30"),
    });
    expect(parseQuickTodo("下午3点30 个税申报", NOW)).toEqual({
      title: "个税申报",
      dueAt: localDeadline("2026-12-24", "15:30"),
    });
    expect(parseQuickTodo("下午3点30 页面评审", NOW)).toEqual({
      title: "页面评审",
      dueAt: localDeadline("2026-12-24", "15:30"),
    });
    expect(parseQuickTodo("明天 10点30 元旦活动彩排", NOW)).toEqual({
      title: "元旦活动彩排",
      dueAt: localDeadline("2026-12-25", "10:30"),
    });
    expect(parseQuickTodo("明天 10点30 个人总结", NOW)).toEqual({
      title: "个人总结",
      dueAt: localDeadline("2026-12-25", "10:30"),
    });
    expect(parseQuickTodo("明天 10点5 个人所得税申报", NOW)).toEqual({
      title: "个人所得税申报",
      dueAt: localDeadline("2026-12-25", "10:05"),
    });
    expect(parseQuickTodo("下午3点5 个人总结", NOW)).toEqual({
      title: "个人总结",
      dueAt: localDeadline("2026-12-24", "15:05"),
    });
    expect(parseQuickTodo("10点30 名单核对", NOW)).toEqual({
      title: "名单核对",
      dueAt: localDeadline("2026-12-24", "10:30"),
    });
    expect(parseQuickTodo("周五前 交方案", NOW)).toEqual({
      title: "交方案",
      dueAt: "2026-12-25",
    });
    expect(parseQuickTodo("tomorrow 3pm standup", NOW)).toEqual({
      title: "standup",
      dueAt: localDeadline("2026-12-25", "15:00"),
    });
    expect(parseQuickTodo("next Monday 14:30 review", NOW)).toEqual({
      title: "review",
      dueAt: localDeadline("2026-12-28", "14:30"),
    });
    expect(parseQuickTodo("   ", NOW)).toEqual({ title: "", dueAt: null });
  });
});

describe("quickDateChoices", () => {
  it("computes relative dates from the provided clock", () => {
    expect(quickDateChoices(new Date(2026, 11, 31, 23, 59))).toEqual({
      today: "2026-12-31",
      tomorrow: "2027-01-01",
      friday: "2027-01-01",
      fridayShort: "1/1",
      nextMonday: "2027-01-04",
    });
    expect(quickDateChoices(new Date(2027, 0, 1, 0, 1))).toEqual({
      today: "2027-01-01",
      tomorrow: "2027-01-02",
      friday: "2027-01-08",
      fridayShort: "1/8",
      nextMonday: "2027-01-04",
    });
  });
});

describe("quick-add dates inside a title (#96)", () => {
  it.each([
    ["开会 明天下午 3 点", "开会", "2026-12-25", "15:00"],
    ["开会 明天 下午 3 点", "开会", "2026-12-25", "15:00"],
    ["开会 明天下午3点", "开会", "2026-12-25", "15:00"],
    ["备料，明天下午3：30", "备料", "2026-12-25", "15:30"],
    ["排练 后天傍晚 6 点半 到场", "排练 到场", "2026-12-26", "18:30"],
    ["读书 下周一晚上 8 点", "读书", "2026-12-28", "20:00"],
    ["跑步 明早7点", "跑步", "2026-12-25", "07:00"],
    ["核对 明天下午茶菜单 明天下午 3 点 备料", "核对 明天下午茶菜单 备料", "2026-12-25", "15:00"],
    ["讨论 周五活动方案 周五下午3点 交稿", "讨论 周五活动方案 交稿", "2026-12-25", "15:00"],
    ["review tomorrowland tomorrow 3pm", "review tomorrowland", "2026-12-25", "15:00"],
    ["check 14:300 ticket 14:30 review", "check 14:300 ticket review", "2026-12-24", "14:30"],
  ])("keeps the title around %s", (input, title, day, time) => {
    expect(parseQuickTodo(input, NOW)).toEqual({ title, dueAt: localDeadline(day, time) });
  });

  it("removes only the occurrence that passed the boundary checks", () => {
    expect(parseQuickTodo("核对 明天下午茶菜单 明天 备料", NOW)).toEqual({
      title: "核对 明天下午茶菜单 备料",
      dueAt: "2026-12-25",
    });
    expect(parseQuickTodo("讨论 周五活动方案 周五 交稿", NOW)).toEqual({
      title: "讨论 周五活动方案 交稿",
      dueAt: "2026-12-25",
    });
  });
  it.each([
    "讨论 明天下午茶菜单",
    "阅读 下周一晚上8点的记录",
    "门店 明天下午3点半价活动",
    "开会 明天下午3点到5点",
    "核对 明晚8点75分 列表",
  ])("leaves prose and invalid times alone: %s", (title) => {
    expect(parseQuickTodo(title, NOW)).toEqual({ title, dueAt: null });
  });
});
