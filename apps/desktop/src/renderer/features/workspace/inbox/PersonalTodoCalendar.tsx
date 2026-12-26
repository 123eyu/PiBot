import { todoOnDay as onDay, weekLanes } from "@pibot/client-core";
import { type MethodResults, PersonalTodoStickers } from "@pibot/protocol";
import { useAction, useRpc, useSettings } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { useEffect, useMemo, useState } from "react";
import styles from "./inbox.module.css";
import { PersonalTodoEditor } from "./PersonalTodoEditor.tsx";
import { PersonalTodoNote } from "./PersonalTodoNote.tsx";
import type { TodoWithOrigin } from "./PersonalTodoRow.tsx";
import { dayDate, dayKey, dueIsPast, shiftDay } from "./personal-todo-calendar-date.ts";
import { useCurrentDay } from "./use-current-day.ts";

type Todos = MethodResults["personalTodos.list"];
type Todo = Todos[number];

function overdue(todo: Todo) {
  return todo.status === "open" && !!todo.dueAt && dueIsPast(todo.dueAt, todo.endAt);
}

export function PersonalTodoCalendar({
  close,
  statuses,
  today: todayProp,
  selected,
  select,
  selectToday,
  created,
  onDeleteWithUndo,
  hiddenId,
}: {
  close(): void;
  statuses: readonly Todo["status"][];
  today?: string;
  selected: string;
  select(day: string): void;
  selectToday?(): void;
  created(): Promise<void>;
  onDeleteWithUndo?(todo: TodoWithOrigin): void;
  hiddenId?: string;
}) {
  const { peer } = useRpc();
  const { t, language } = useSettings();
  const action = useAction();
  const [creating, setCreating] = useState(false);
  const [editingTodo, setEditingTodo] = useState<Todo | null>(null);
  const [revision, refresh] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    peer: typeof peer;
    rows: Todos;
    undated: Todos;
  }>();
  const [failed, setFailed] = useState<string>();
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropDay, setDropDay] = useState<string | null>(null);
  const [moveMenuId, setMoveMenuId] = useState<string | null>(null);

  const liveToday = useCurrentDay(todayProp === undefined);
  const today = todayProp ?? liveToday;
  const tomorrow = dayKey(shiftDay(dayDate(today), 1));
  const month = selected.slice(0, 7);
  const first = dayDate(`${month}-01`);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0, 12);
  // Start calendar week on Monday to match design 11 (周一..周日).
  const mondayOffset = (first.getDay() + 6) % 7;
  const gridStart = shiftDay(first, -mondayOffset);
  const days = Array.from({ length: 7 * Math.ceil((mondayOffset + last.getDate()) / 7) }, (_, i) =>
    shiftDay(gridStart, i),
  );
  const from = dayKey(gridStart);
  const to = dayKey(days.at(-1) ?? last);
  const key = `${from}:${to}:${revision}`;

  useEffect(() => peer?.on("inbox.changed", () => refresh((n) => n + 1)), [peer]);
  useEffect(() => {
    if (!peer) return;
    const abort = new AbortController();
    const options = { signal: abort.signal, timeoutMs: 15_000 };
    const page = async (status: Todo["status"]) => {
      const rows: Todos = [];
      let before: string | undefined;
      for (;;) {
        abort.signal.throwIfAborted();
        const next: Todos = await peer.call(
          "personalTodos.list",
          { status, from, to, before, limit: 100 },
          options,
        );
        rows.push(...next);
        if (next.length < 100) return rows;
        const lastId = next.at(-1)?.id;
        if (!lastId || lastId === before) throw new Error("personal_todo_cursor_stalled");
        before = lastId;
      }
    };
    const loadUndated = async () => {
      const allOpen = await peer.call(
        "personalTodos.list",
        { status: "open", limit: 100 },
        options,
      );
      return allOpen.filter((todo) => !todo.dueAt);
    };
    void Promise.all([page("open"), page("done"), loadUndated()]).then(
      ([open, done, undated]) => {
        if (!abort.signal.aborted) setResult({ key, peer, rows: [...open, ...done], undated });
      },
      () => {
        if (!abort.signal.aborted) {
          setFailed(key);
          abort.abort();
        }
      },
    );
    return () => abort.abort();
  }, [peer, from, to, key]);

  const data = result?.key === key && result.peer === peer ? result : undefined;
  const rows = useMemo(
    () => (data?.rows ?? []).filter((todo) => todo.id !== hiddenId),
    [data?.rows, hiddenId],
  );
  const undated = useMemo(
    () => (data?.undated ?? []).filter((todo) => todo.id !== hiddenId),
    [data?.undated, hiddenId],
  );

  const visible = rows
    .filter((todo) => statuses.includes(todo.status))
    .sort((a, b) => Number(a.status === "done") - Number(b.status === "done"));
  const ordered = [...visible].sort((a, b) => Number(!!b.endAt) - Number(!!a.endAt));
  const placements = days.flatMap((_, index) =>
    index % 7 === 0 ? weekLanes(days.slice(index, index + 7).map(dayKey), ordered) : [],
  );

  const label = new Intl.DateTimeFormat(language, { dateStyle: "full" });
  const weekday = new Intl.DateTimeFormat(language, { weekday: "short" });
  const nextMonth = (delta: number) =>
    select(dayKey(new Date(first.getFullYear(), first.getMonth() + delta, 1, 12)));

  const assignDate = (todo: Todo, targetDate: string) => {
    if (!peer || action.busy) return;
    setMoveMenuId(null);
    void action.run(async (signal) => {
      await peer.call(
        "personalTodos.update",
        {
          id: todo.id,
          title: todo.title,
          dueAt: targetDate,
          color: todo.color ?? "apricot",
          sticker: todo.sticker ?? null,
          endAt: null,
        },
        { signal, timeoutMs: 15_000 },
      );
      select(targetDate);
      refresh((n) => n + 1);
      await created();
    });
  };

  const toggleTodoStatus = (todo: Todo) => {
    if (!peer || action.busy) return;
    void action.run(async (signal) => {
      await peer.call(
        "personalTodos.setStatus",
        { id: todo.id, status: todo.status === "open" ? "done" : "open" },
        { signal, timeoutMs: 15_000 },
      );
      refresh((n) => n + 1);
      await created();
    });
  };

  const selectedDayTodos = visible.filter((todo) => onDay(todo, selected));

  return (
    <div className={styles.todoCalendar}>
      <section className={styles.todoMonth}>
        <div className={styles.todoMonthHead}>
          <h2>
            {new Intl.DateTimeFormat(language, { month: "long", year: "numeric" }).format(first)}
          </h2>
          <div className={styles.todoChoices}>
            <Button
              variant="pill"
              aria-label={t("personalTodos.previous")}
              onClick={() => nextMonth(-1)}
            >
              ‹
            </Button>
            <Button
              variant="pill"
              onClick={() => (selectToday ? selectToday() : select(dayKey(new Date())))}
            >
              {t("personalTodos.today")}
            </Button>
            <Button
              variant="pill"
              aria-label={t("personalTodos.next")}
              onClick={() => nextMonth(1)}
            >
              ›
            </Button>
          </div>
        </div>
        {!peer || failed === key ? (
          <p role="alert">
            {t("workspace.failed")}{" "}
            <Button variant="ghost" onClick={() => refresh((n) => n + 1)}>
              {t("common.retry")}
            </Button>
          </p>
        ) : (
          !data && <p role="status">{t("common.loading")}</p>
        )}
        <div className={styles.todoGrid}>
          {days.slice(0, 7).map((day) => (
            <span className={styles.todoWeekday} data-weekday={day.getDay()} key={dayKey(day)}>
              {weekday.format(day)}
            </span>
          ))}
          {days.map((day, index) => {
            const date = dayKey(day);
            const placement = placements[index];
            const lanes = placement?.lanes ?? [];
            const overflow = (placement?.count ?? 0) - lanes.filter(Boolean).length;
            const sticker = lanes.find(
              (todo) => todo?.sticker && todo.dueAt?.slice(0, 10) === date,
            )?.sticker;
            const isDropTarget = dropDay === date && draggingId !== null;
            return (
              <button
                type="button"
                key={date}
                className={styles.todoDay}
                data-weekday={day.getDay()}
                data-out={!date.startsWith(month) || undefined}
                data-drop-target={isDropTarget || undefined}
                aria-pressed={date === selected}
                aria-label={label.format(day)}
                onClick={() => select(date)}
                onDoubleClick={() => {
                  select(date);
                  setCreating(true);
                }}
                onDragOver={(event) => {
                  if (!draggingId) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  if (dropDay !== date) setDropDay(date);
                }}
                onDragLeave={() => {
                  if (dropDay === date) setDropDay(null);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const droppedId = event.dataTransfer.getData("text/plain") || draggingId;
                  setDropDay(null);
                  setDraggingId(null);
                  const target = undated.find((item) => item.id === droppedId);
                  if (target) assignDate(target, date);
                }}
              >
                <span className={styles.todoDayNumber} data-today={date === today || undefined}>
                  {day.getDate() === 1 ? `${day.getMonth() + 1}/1` : day.getDate()}
                </span>
                {sticker && (
                  <span className={styles.todoDaySticker}>{PersonalTodoStickers[sticker]}</span>
                )}
                {isDropTarget && (
                  <span className={styles.todoDropHint}>{t("personalTodos.dropHere")}</span>
                )}
                {lanes.map((todo, lane) => {
                  if (!todo)
                    return (
                      // biome-ignore lint/suspicious/noArrayIndexKey: fixed lane positions.
                      <span key={`empty-${lane}`} className={styles.todoLane} aria-hidden="true" />
                    );
                  const start = todo.dueAt?.slice(0, 10);
                  const joinsLeft = day.getDay() !== 1 && !!start && date > start;
                  const joinsRight = day.getDay() !== 0 && !!todo.endAt && date < todo.endAt;
                  return (
                    <span
                      key={todo.id}
                      className={styles.todoLabel}
                      data-todo-color={todo.color ?? "apricot"}
                      data-left={joinsLeft || undefined}
                      data-right={joinsRight || undefined}
                      data-late={overdue(todo) || undefined}
                      data-done={todo.status === "done" || undefined}
                      title={todo.title}
                    >
                      {joinsLeft ? "\u00a0" : todo.title}
                    </span>
                  );
                })}
                {overflow > 0 && <span className={styles.todoMore}>+{overflow}</span>}
              </button>
            );
          })}
        </div>
      </section>

      <aside className={styles.todoCalendarSide}>
        <section
          className={styles.todoUndatedPanel}
          aria-label={t("personalTodos.undatedHeading", { count: undated.length })}
        >
          <h3 className={styles.todoSideHeading}>
            {t("personalTodos.undatedHeading", { count: undated.length })}
          </h3>
          {undated.length > 0 ? (
            <div className={styles.todoUndatedList}>
              {undated.map((todo) => (
                <article
                  key={todo.id}
                  className={styles.todoUndatedCard}
                  data-dragging={draggingId === todo.id || undefined}
                  draggable
                  onDragStart={(event) => {
                    setDraggingId(todo.id);
                    event.dataTransfer.setData("text/plain", todo.id);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => {
                    setDraggingId(null);
                    setDropDay(null);
                  }}
                >
                  <button
                    type="button"
                    className={styles.todoCheckbox}
                    aria-pressed={todo.status === "done"}
                    aria-label={t("personalTodos.complete")}
                    onClick={() => toggleTodoStatus(todo)}
                  />
                  <span className={styles.todoUndatedTitle}>{todo.title}</span>
                  <div className={styles.todoMenuWrap}>
                    <button
                      type="button"
                      className={styles.todoMoveBtn}
                      aria-label={t("personalTodos.moveToDay")}
                      aria-expanded={moveMenuId === todo.id}
                      onClick={() => setMoveMenuId(moveMenuId === todo.id ? null : todo.id)}
                    >
                      <Icon name="calendar" size={12} />
                    </button>
                    {moveMenuId === todo.id && (
                      <div className={styles.todoMenu} role="menu">
                        <button
                          type="button"
                          role="menuitem"
                          className={styles.todoMenuItem}
                          onClick={() => assignDate(todo, dayKey(new Date()))}
                        >
                          {t("personalTodos.today")}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className={styles.todoMenuItem}
                          onClick={() => assignDate(todo, dayKey(shiftDay(new Date(), 1)))}
                        >
                          {t("personalTodos.tomorrow")}
                        </button>
                        {selected !== today && selected !== tomorrow && (
                          <button
                            type="button"
                            role="menuitem"
                            className={styles.todoMenuItem}
                            onClick={() => assignDate(todo, selected)}
                          >
                            {selected}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              ))}
            </div>
          ) : null}
          <p className={styles.source}>{t("personalTodos.dragHint")}</p>
        </section>

        <section className={styles.todoDayPanel}>
          <div className={styles.todoDayPanelHead}>
            <h3>{label.format(dayDate(selected))}</h3>
            <Button variant="ghost" disabled={!peer} onClick={() => setCreating(true)}>
              <Icon name="plus" size={13} />
              {t("personalTodos.newDay")}
            </Button>
          </div>
          {data && selectedDayTodos.length === 0 && (
            <p className={styles.source}>{t("personalTodos.emptyDay")}</p>
          )}
          {selectedDayTodos.map((todo) => (
            <PersonalTodoNote
              key={todo.id}
              todo={todo}
              close={close}
              refresh={async () => {
                refresh((n) => n + 1);
                await created();
              }}
              onEdit={() => setEditingTodo(todo)}
              onDelete={onDeleteWithUndo ? () => onDeleteWithUndo(todo) : undefined}
            />
          ))}
        </section>
      </aside>

      {creating && (
        <PersonalTodoEditor
          initialDate={selected}
          close={() => setCreating(false)}
          saved={async () => {
            refresh((n) => n + 1);
            await created();
          }}
        />
      )}
      {editingTodo && (
        <PersonalTodoEditor
          todo={editingTodo}
          close={() => setEditingTodo(null)}
          saved={async () => {
            refresh((n) => n + 1);
            await created();
          }}
        />
      )}
    </div>
  );
}
