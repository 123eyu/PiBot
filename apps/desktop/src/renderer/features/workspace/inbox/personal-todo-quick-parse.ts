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

/**
 * Parses a quick-add to-do line for common Chinese/English date and time phrases ("明天 10 点",
 * "周五前", "tomorrow 3pm", "next Monday") without stripping the entire title if no extra words
 * remain.
 */
export function parseQuickTodo(raw: string, now = new Date()): ParsedQuickTodo {
  const original = raw.trim();
  if (!original) return { title: "", dueAt: null };
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  let dateStr: string | null = null;
  let timeStr: string | null = null;
  let rest = original;

  // Extract date phrase first (Chinese or English).
  const zhRelative = rest.match(/(?:^|\s)(今天|明天|后天)(?:前|之前)?(?=\s|$|\d)/u);
  if (zhRelative?.[1]) {
    const offset = zhRelative[1] === "今天" ? 0 : zhRelative[1] === "明天" ? 1 : 2;
    dateStr = dayKey(shiftDay(today, offset));
    rest = rest.replace(zhRelative[0], " ");
  } else {
    const zhWeek = rest.match(
      /(?:^|\s)(下)?(?:周|星期)([日天一二三四五六])(?:前|之前)?(?=\s|$|\d)/u,
    );
    if (zhWeek?.[2]) {
      const target = ZH_WEEKDAYS[zhWeek[2]];
      if (target !== undefined) {
        dateStr = dayKey(nextWeekdayDate(today, target, Boolean(zhWeek[1])));
        rest = rest.replace(zhWeek[0], " ");
      }
    } else {
      const enRelative = rest.match(/\b(today|tomorrow)\b/iu);
      if (enRelative?.[1]) {
        const offset = enRelative[1].toLowerCase() === "today" ? 0 : 1;
        dateStr = dayKey(shiftDay(today, offset));
        rest = rest.replace(enRelative[0], " ");
      } else {
        const enWeek = rest.match(
          /\b(next\s+)?(mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/iu,
        );
        if (enWeek?.[2]) {
          const target = EN_WEEKDAYS[enWeek[2].toLowerCase()];
          if (target !== undefined) {
            dateStr = dayKey(nextWeekdayDate(today, target, Boolean(enWeek[1])));
            rest = rest.replace(enWeek[0], " ");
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
      rest = rest.replace(zhTime[0], " ");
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
        rest = rest.replace(enTime[0], " ");
      }
    } else {
      const clock = rest.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/u);
      if (clock?.[1] && clock[2]) {
        timeStr = `${pad2(Number(clock[1]))}:${clock[2]}`;
        rest = rest.replace(clock[0], " ");
      }
    }
  }

  if (!dateStr && timeStr) dateStr = dayKey(today);
  const cleaned = rest.replace(/\s+/gu, " ").trim();
  const title = cleaned || original;
  const dueAt = dateStr ? (timeStr ? localDeadline(dateStr, timeStr) : dateStr) : null;
  return { title, dueAt };
}
