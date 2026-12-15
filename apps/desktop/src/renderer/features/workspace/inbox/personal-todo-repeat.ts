import { localDeadline } from "@pibot/client-core";
import { dayKey, parseDay, shiftDay } from "./personal-todo-calendar-date.ts";

export const PersonalTodoRepeats = [
  "none",
  "daily",
  "weekdays",
  "weekly",
  "monthly",
  "yearly",
] as const;

export type PersonalTodoRepeat = (typeof PersonalTodoRepeats)[number];

const STORAGE_KEY = "pibot.personalTodos.repeat.v1";
const CHANGE_EVENT = "pibot:todo-repeat-changed";

function isRepeat(value: unknown): value is PersonalTodoRepeat {
  return typeof value === "string" && PersonalTodoRepeats.includes(value as PersonalTodoRepeat);
}

function readAll(): Record<string, PersonalTodoRepeat> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, PersonalTodoRepeat> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (isRepeat(value) && value !== "none") out[id] = value;
    }
    return out;
  } catch {
    // A blocked local storage should fall back to non-repeating items without breaking the list.
    return {};
  }
}

function writeAll(next: Record<string, PersonalTodoRepeat>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Optional local preference; ignore quota or restricted-storage errors.
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
}

export function readTodoRepeat(todoId: string): PersonalTodoRepeat {
  return readAll()[todoId] ?? "none";
}

export function writeTodoRepeat(todoId: string, repeat: PersonalTodoRepeat) {
  const map = readAll();
  if (repeat === "none") {
    if (!(todoId in map)) return;
    delete map[todoId];
  } else {
    map[todoId] = repeat;
  }
  writeAll(map);
}

export function clearTodoRepeat(todoId: string) {
  writeTodoRepeat(todoId, "none");
}

export function subscribeTodoRepeat(listener: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, listener);
  return () => window.removeEventListener(CHANGE_EVENT, listener);
}

function addMonthsClamped(base: Date, months: number): Date {
  const year = base.getFullYear();
  const month = base.getMonth() + months;
  const day = base.getDate();
  const lastDay = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(day, lastDay));
}

export function nextRepeatDueAt(dueAt: string | null, repeat: PersonalTodoRepeat): string | null {
  if (repeat === "none") return dueAt;
  const baseDate = dueAt ? (parseDay(dueAt.slice(0, 10)) ?? new Date()) : new Date();
  let nextDate: Date;
  if (repeat === "daily") {
    nextDate = shiftDay(baseDate, 1);
  } else if (repeat === "weekdays") {
    nextDate = shiftDay(baseDate, 1);
    while (nextDate.getDay() === 0 || nextDate.getDay() === 6) {
      nextDate = shiftDay(nextDate, 1);
    }
  } else if (repeat === "weekly") {
    nextDate = shiftDay(baseDate, 7);
  } else if (repeat === "monthly") {
    nextDate = addMonthsClamped(baseDate, 1);
  } else {
    nextDate = addMonthsClamped(baseDate, 12);
  }
  const nextDay = dayKey(nextDate);
  const timePart = dueAt && dueAt.length > 10 ? dueAt.slice(11, 16) : "";
  return timePart ? localDeadline(nextDay, timePart) : nextDay;
}
