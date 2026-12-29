import { localDeadline } from "@pibot/client-core";
import { dayKey, shiftDay } from "./personal-todo-calendar-date.ts";

export interface ParsedQuickTodo {
  title: string;
  dueAt: string | null;
}

const ZH_WEEKDAYS: Readonly<Record<string, number>> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};

const EN_WEEKDAYS: Readonly<Record<string, number>> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

function nextWeekdayDate(now: Date, targetDay: number, forceNextWeek: boolean): Date {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  const current = today.getDay();
  let diff = (targetDay - current + 7) % 7;
  if (diff === 0) diff = 7;
  if (forceNextWeek) {
    // Next week's Monday..Sunday starts after the coming Sunday.
    const daysUntilNextMonday = (1 - current + 7) % 7 || 7;
    const mondayOffset = targetDay === 0 ? 6 : targetDay - 1;
    diff = daysUntilNextMonday + mondayOffset;
  }
  return shiftDay(today, diff);
}

/** Quick-pick date options used by the inline to-do editor ("今天 / 明天 / 周五 / 下周一"). */
export function quickDateChoices(now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  const tomorrow = shiftDay(today, 1);
  const friday = nextWeekdayDate(today, 5, false);
  const nextMonday = nextWeekdayDate(today, 1, true);
  return {
    today: dayKey(today),
    tomorrow: dayKey(tomorrow),
    friday: dayKey(friday),
    fridayShort: `${friday.getMonth() + 1}/${friday.getDate()}`,
    nextMonday: dayKey(nextMonday),
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

// The words a to-do goes on with right behind the time ("下午3:00开会"). A list of what
// counts, not of what doesn't: "3点的会", "3点建议", "半价" and "半岛" stay in the title.
const ZH_TODO_VERB =
  "(?:开会|开始|见面|见客户|出发|出门|集合|面试|上课|上班|下班|看(?![法到见])|去|交(?![通易])|吃|跑步|读|爬山|打(?!折)|接(?!到)|送(?!到)|睡觉|回(?![放顾忆])|参加|约见|发(?![现生])|做(?!法)|写|练|听|喝|买|取(?!消)|抢|聚餐|体检|复盘|前往|拜访|提交|完成|提醒|汇报|彩排|值班|签|付|支付|还款|寄|拿|带|陪|订|预约|联系|给|叫|登机|起飞|起床)";
const ZH_TIME_END = `(?=[\\s，,。；;]|$|${ZH_TODO_VERB})`;
/** A part of the day with a time at a token boundary ("明天下午3:00开会", "今晚 8 点半"). */
const ZH_DAYPART_TIME = new RegExp(
  "(?:^|[\\s，,。；;])(?:(?:(?:(今天|明天|后天)|(下)?(?:周|星期)([日天一二三四五六]))\\s*)?" +
    "(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上)|(今|明|后)(早|晚))\\s*(\\d{1,2})" +
    "(?:[:：](\\d{2})|\\s*[点时](?:钟|(半)|(\\d{1,2})分|(\\d{2}))?)" +
    `${ZH_TIME_END}`,
  "u",
);
// Any number, day, "before", "after", change or 的 behind it: the line is read as before.
const ZH_MORE_BEHIND =
  /^\s*分|[\p{Nd}零〇一二三四五六七八九十两半前后的改]|今[天早晚]|明[天早晚]|昨天|周[日天]|星期|延|推迟|提前|提醒|左右|还是|或|^[\s，,。；;]*(?:[到至](?=\s*(?:\d|[零一二三四五六七八九十两]|上午|下午|晚上))|[-~～—–])|\b(?:today|tomorrow|mon|tue|wed|thu|fri|sat|sun)|(?:^|[^a-z])(?:am|pm)\b/iu;

function hourOfDaypart(part: string, hour: number): number | null {
  if (part === "凌晨") return hour <= 5 ? hour : null;
  if (part === "早上" || part === "早晨" || part === "早" || part === "上午")
    return hour >= 1 && hour <= 11 ? hour : null;
  if (part === "中午")
    return hour === 11 || hour === 12 ? hour : hour <= 2 && hour ? hour + 12 : null;
  if (part === "下午")
    return hour >= 12 && hour <= 18 ? hour : hour && hour <= 7 ? hour + 12 : null;
  if (part === "傍晚")
    return hour >= 16 && hour <= 19 ? hour : hour >= 4 && hour <= 7 ? hour + 12 : null;
  return hour >= 17 && hour <= 23 ? hour : hour >= 5 && hour <= 11 ? hour + 12 : null;
}

/** The clear cases only. Anything doubtful returns null and is read as before. */
function parseZhDaypartTime(original: string, today: Date, now: Date): ParsedQuickTodo | null {
  const m = original.match(ZH_DAYPART_TIME);
  if (!m) return null;
  const start = m.index ?? 0;
  const before = original.slice(0, start);
  const after = original.slice(start + m[0].length);
  // Leave a separate date/time in charge ("明天 开会 下午3点"). Use the
  // same token boundaries as the fallback, including for English dates.
  if (before && parseSeparate(before, today).dueAt) return null;
  // Without a minute unit, keep the existing token boundary requirement:
  // an attached number may be a quantity ("明晚8点20 份材料").
  if (m[11] && !parseSeparate(original, today).dueAt) return null;
  if (ZH_MORE_BEHIND.test(after)) return null;
  const hour = hourOfDaypart(m[4] ?? m[6] ?? "", Number(m[7]));
  const minute = m[9] ? 30 : Number(m[8] ?? m[10] ?? m[11] ?? 0);
  if (hour === null || minute > 59) return null;
  const weekday = m[3] === undefined ? undefined : ZH_WEEKDAYS[m[3]];
  // On a Thursday, "周四" may be today or next week.
  if (weekday === today.getDay() && !m[2]) return null;
  // No day named and the time is over: which day is meant isn't clear.
  if (!m[1] && !m[3] && !m[5] && hour * 60 + minute < now.getHours() * 60 + now.getMinutes())
    return null;
  const near = m[1] ?? (m[5] ? `${m[5]}天` : "今天");
  const day =
    weekday === undefined
      ? shiftDay(today, near === "今天" ? 0 : near === "明天" ? 1 : 2)
      : nextWeekdayDate(today, weekday, Boolean(m[2]));
  const title = [before, after.replace(/^[\s，,。；;]+/u, "")]
    .join(" ")
    .replace(/\s+/gu, " ")
    .trim();
  return {
    title: title || original,
    dueAt: localDeadline(dayKey(day), `${pad2(hour)}:${pad2(minute)}`),
  };
}

// An earlier occurrence of the same text may have failed a boundary check.
function removeMatch(text: string, match: RegExpMatchArray): string {
  const start = match.index ?? 0;
  return `${text.slice(0, start)} ${text.slice(start + match[0].length)}`;
}

/**
 * Parses a quick-add to-do line for common Chinese/English date and time phrases ("明天 10 点",
 * "周五前", "tomorrow 3pm", "next Monday") without stripping the entire title if no extra words
 * remain.
 */
export function parseQuickTodo(raw: string, now = new Date()): ParsedQuickTodo {
  const original = raw.trim();
  if (!original) return { title: "", dueAt: null };
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  // Parse the entire day + daypart + time before the fallback can detach
  // the hour, or miss it altogether when there are no spaces.
  const combined = parseZhDaypartTime(original, today, now);
  return combined ?? parseSeparate(original, today);
}

function parseSeparate(original: string, today: Date): ParsedQuickTodo {
  let dateStr: string | null = null;
  let timeStr: string | null = null;
  let rest = original;

  // Extract date phrase first (Chinese or English).
  const zhRelative = rest.match(/(?:^|\s)(今天|明天|后天)(?:前|之前)?(?=\s|$|\d)/u);
  if (zhRelative?.[1]) {
    const offset = zhRelative[1] === "今天" ? 0 : zhRelative[1] === "明天" ? 1 : 2;
    dateStr = dayKey(shiftDay(today, offset));
    rest = removeMatch(rest, zhRelative);
  } else {
    const zhWeek = rest.match(
      /(?:^|\s)(下)?(?:周|星期)([日天一二三四五六])(?:前|之前)?(?=\s|$|\d)/u,
    );
    if (zhWeek?.[2]) {
      const target = ZH_WEEKDAYS[zhWeek[2]];
      if (target !== undefined) {
        dateStr = dayKey(nextWeekdayDate(today, target, Boolean(zhWeek[1])));
        rest = removeMatch(rest, zhWeek);
      }
    } else {
      const enRelative = rest.match(/\b(today|tomorrow)\b/iu);
      if (enRelative?.[1]) {
        const offset = enRelative[1].toLowerCase() === "today" ? 0 : 1;
        dateStr = dayKey(shiftDay(today, offset));
        rest = removeMatch(rest, enRelative);
      } else {
        const enWeek = rest.match(
          /\b(next\s+)?(mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/iu,
        );
        if (enWeek?.[2]) {
          const target = EN_WEEKDAYS[enWeek[2].toLowerCase()];
          if (target !== undefined) {
            dateStr = dayKey(nextWeekdayDate(today, target, Boolean(enWeek[1])));
            rest = removeMatch(rest, enWeek);
          }
        }
      }
    }
  }

  // Extract optional time phrase (e.g. "10 点", "14:30", "3pm", "3:30 pm").
  const zhTime = rest.match(
    /(?:^|\s)(上午|下午|晚上)?\s*(\d{1,2})\s*[点时](?:(\d{1,2})\s*分?|半)?(?=\s|$)/u,
  );
  if (zhTime?.[2]) {
    let hour = Number(zhTime[2]);
    const minute = zhTime[0].includes("半") ? 30 : Number(zhTime[3] ?? 0);
    if ((zhTime[1] === "下午" || zhTime[1] === "晚上") && hour >= 1 && hour < 12) hour += 12;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      timeStr = `${pad2(hour)}:${pad2(minute)}`;
      rest = removeMatch(rest, zhTime);
    }
  } else {
    const enTime = rest.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/iu);
    if (enTime?.[1]) {
      let hour = Number(enTime[1]);
      const minute = Number(enTime[2] ?? 0);
      const meridiem = enTime[3]?.toLowerCase();
      if (meridiem === "pm" && hour >= 1 && hour < 12) hour += 12;
      if (meridiem === "am" && hour === 12) hour = 0;
      if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
        timeStr = `${pad2(hour)}:${pad2(minute)}`;
        rest = removeMatch(rest, enTime);
      }
    } else {
      const clock = rest.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/u);
      if (clock?.[1] && clock[2]) {
        timeStr = `${pad2(Number(clock[1]))}:${clock[2]}`;
        rest = removeMatch(rest, clock);
      }
    }
  }

  if (!dateStr && timeStr) dateStr = dayKey(today);
  const cleaned = rest.replace(/\s+/gu, " ").trim();
  const title = cleaned || original;
  const dueAt = dateStr ? (timeStr ? localDeadline(dateStr, timeStr) : dateStr) : null;
  return { title, dueAt };
}
