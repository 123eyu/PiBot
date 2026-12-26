import { localDeadline } from "@pibot/client-core";
import {
  type MethodResults,
  type PersonalTodo,
  PersonalTodoColors,
  PersonalTodoStickers,
} from "@pibot/protocol";
import {
  BotAvatar,
  DateField,
  useAction,
  useNavigation,
  useRpc,
  useT,
  useWorkspace,
} from "@pibot/renderer-kit";
import { Button, Icon, OneLineText, StatusDot } from "@pibot/ui";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import styles from "./inbox.module.css";
import { type HandedOffInfo, PersonalTodoHandOff } from "./PersonalTodoHandOff.tsx";
import { dayDate, dayKey, dueIsPast, dueText, shiftDay } from "./personal-todo-calendar-date.ts";
import { quickDateChoices } from "./personal-todo-quick-parse.ts";
import {
  clearTodoRepeat,
  nextRepeatDueAt,
  type PersonalTodoRepeat,
  PersonalTodoRepeats,
  readTodoRepeat,
  subscribeTodoRepeat,
  writeTodoRepeat,
} from "./personal-todo-repeat.ts";
import { useCurrentDay } from "./use-current-day.ts";

export type TodoWithOrigin = MethodResults["personalTodos.list"][number];

export function PersonalTodoRow({
  todo,
  today: todayProp,
  editing,
  handedOff,
  onStartEdit,
  onStopEdit,
  onChanged,
  onDelete,
  onHandedOff,
  onReclaim,
  onMoveFocus,
  close,
}: {
  todo: TodoWithOrigin;
  today?: string;
  editing: boolean;
  handedOff?: HandedOffInfo;
  onStartEdit(): void;
  onStopEdit(): void;
  onChanged(): Promise<void>;
  onDelete(todo: TodoWithOrigin): void;
  onHandedOff(todoId: string, info: HandedOffInfo): void;
  onReclaim(todoId: string, info: HandedOffInfo): void;
  onMoveFocus?(todoId: string, delta: -1 | 1): void;
  close(): void;
}) {
  const t = useT();
  const { peer } = useRpc();
  const { navigate } = useNavigation();
  const { bots } = useWorkspace();
  const action = useAction();

  const [title, setTitle] = useState(todo.title);
  const [date, setDate] = useState(todo.dueAt?.slice(0, 10) ?? "");
  const [time, setTime] = useState(todo.dueAt?.slice(11, 16) ?? "");
  const [endAt, setEndAt] = useState(todo.endAt ?? "");
  const [color, setColor] = useState(todo.color ?? "apricot");
  const [sticker, setSticker] = useState<PersonalTodo["sticker"]>(todo.sticker ?? null);
  const [repeat, setRepeat] = useState<PersonalTodoRepeat>(() => readTodoRepeat(todo.id));
  const [savedRepeat, setSavedRepeat] = useState<PersonalTodoRepeat>(() => readTodoRepeat(todo.id));
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [handOffOpen, setHandOffOpen] = useState(false);

  const titleInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const sync = () => setSavedRepeat(readTodoRepeat(todo.id));
    sync();
    return subscribeTodoRepeat(sync);
  }, [todo.id]);

  const beginDraft = useEffectEvent(() => {
    setTitle(todo.title);
    setDate(todo.dueAt?.slice(0, 10) ?? "");
    setTime(todo.dueAt?.slice(11, 16) ?? "");
    setEndAt(todo.endAt ?? "");
    setColor(todo.color ?? "apricot");
    setSticker(todo.sticker ?? null);
    setRepeat(readTodoRepeat(todo.id));
    setShowDatePicker(false);
  });
  const stopDraft = useEffectEvent(() => onStopEdit());

  // A list refresh can replace the same row's props while the draft is open.
  useEffect(() => {
    if (!editing) return;
    beginDraft();
    queueMicrotask(() => titleInputRef.current?.focus());
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        stopDraft();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const liveToday = useCurrentDay(todayProp === undefined);
  const today = todayProp ?? liveToday;
  const choices = useMemo(() => quickDateChoices(dayDate(today)), [today]);
  const invalidEnd = !!endAt && (!date || endAt < date);
  const overdue = todo.status === "open" && !!todo.dueAt && dueIsPast(todo.dueAt, todo.endAt);
  const sourceBot = todo.sourceBotId ? bots.find((b) => b.id === todo.sourceBotId) : undefined;
  const sourceName = todo.origin?.botName ?? sourceBot?.name;
  const sourceTopic = todo.origin?.conversationTitle;

  const toggleStatus = () => {
    if (!peer || action.busy) return;
    const nextStatus = todo.status === "open" ? "done" : "open";
    const activeRepeat = readTodoRepeat(todo.id);
    void action.run(async (signal) => {
      await peer.call(
        "personalTodos.setStatus",
        { id: todo.id, status: nextStatus },
        { signal, timeoutMs: 15_000 },
      );
      if (nextStatus === "done" && activeRepeat !== "none") {
        const nextTodo = await peer.call(
          "personalTodos.create",
          {
            requestId: crypto.randomUUID(),
            title: todo.title,
            dueAt: nextRepeatDueAt(todo.dueAt, activeRepeat),
            color: todo.color ?? "apricot",
            sticker: todo.sticker ?? null,
            endAt: null,
          },
          { signal, timeoutMs: 15_000 },
        );
        clearTodoRepeat(todo.id);
        writeTodoRepeat(nextTodo.id, activeRepeat);
      }
      await onChanged();
    });
  };

  const saveEdit = () => {
    if (!peer || !title.trim() || invalidEnd || action.busy) return;
    void action.run(async (signal) => {
      const dueAt =
        date === (todo.dueAt?.slice(0, 10) ?? "") && time === (todo.dueAt?.slice(11, 16) ?? "")
          ? todo.dueAt
          : date && time
            ? localDeadline(date, time)
            : date || null;
      await peer.call(
        "personalTodos.update",
        {
          id: todo.id,
          title: title.trim(),
          dueAt,
          color,
          sticker,
          endAt: endAt || null,
        },
        { signal, timeoutMs: 15_000 },
      );
      writeTodoRepeat(todo.id, repeat);
      onStopEdit();
      await onChanged();
    });
  };

  const moveToTomorrow = () => {
    if (!peer || action.busy) return;
    const tomorrow = dayKey(shiftDay(new Date(), 1));
    const existingTime = todo.dueAt?.slice(11, 16) ?? "";
    const dueAt = existingTime ? localDeadline(tomorrow, existingTime) : tomorrow;
    setMenuOpen(false);
    void action.run(async (signal) => {
      await peer.call(
        "personalTodos.update",
        {
          id: todo.id,
          title: todo.title,
          dueAt,
          color: todo.color ?? "apricot",
          sticker: todo.sticker ?? null,
          endAt: null,
        },
        { signal, timeoutMs: 15_000 },
      );
      await onChanged();
    });
  };

  const openOriginChat = () => {
    if (!todo.sourceBotId) return;
    close();
    navigate({
      name: "chat",
      botId: todo.sourceBotId,
      ...(todo.sourceConversationId ? { topicId: todo.sourceConversationId } : {}),
    });
  };

  if (editing) {
    return (
      <form
        className={styles.todoRowEdit}
        data-todo-color={color}
        onSubmit={(event) => {
          event.preventDefault();
          saveEdit();
        }}
      >
        <div className={styles.todoEditTop}>
          <button
            type="button"
            className={styles.todoCheckbox}
            aria-pressed={todo.status === "done"}
            aria-label={t(
              todo.status === "open" ? "personalTodos.complete" : "personalTodos.reopen",
            )}
            onClick={toggleStatus}
          >
            {todo.status === "done" && <Icon name="check" size={12} />}
          </button>
          <input
            ref={titleInputRef}
            className={styles.todoEditTitle}
            aria-label={t("personalTodos.title")}
            maxLength={500}
            value={title}
            disabled={action.busy}
            onChange={(e) => setTitle(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                saveEdit();
              }
            }}
          />
        </div>

        <div className={styles.todoEditLine}>
          <span className={styles.todoEditLabel}>{t("personalTodos.whichDay")}</span>
          <div className={styles.todoQuickChips}>
            {(
              [
                { key: "today", value: choices.today, label: t("personalTodos.today") },
                { key: "tomorrow", value: choices.tomorrow, label: t("personalTodos.tomorrow") },
                {
                  key: "friday",
                  value: choices.friday,
                  label: `${t("personalTodos.friday")} ${choices.fridayShort}`,
                },
                {
                  key: "nextMonday",
                  value: choices.nextMonday,
                  label: t("personalTodos.nextMonday"),
                },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={styles.todoChip}
                aria-pressed={date === opt.value}
                onClick={() => {
                  // The Friday chip names its date, so it sets exactly that one.
                  setDate(opt.key === "friday" ? opt.value : quickDateChoices(new Date())[opt.key]);
                  setShowDatePicker(false);
                }}
              >
                {opt.label}
              </button>
            ))}
            <button
              type="button"
              className={styles.todoChip}
              aria-pressed={showDatePicker}
              onClick={() => setShowDatePicker((v) => !v)}
            >
              <Icon name="calendar" size={12} />
              {t("personalTodos.pickDate")}
            </button>
            <button
              type="button"
              className={styles.todoChip}
              aria-pressed={!date}
              onClick={() => {
                setDate("");
                setTime("");
                setEndAt("");
                setShowDatePicker(false);
              }}
            >
              {t("personalTodos.noDate")}
            </button>
          </div>
        </div>

        {showDatePicker && (
          <div className={styles.todoDateFields}>
            <label>
              <span>{t("personalTodos.date")}</span>
              <DateField
                label={t("personalTodos.date")}
                tone="amber"
                value={date}
                disabled={action.busy}
                onValueChange={setDate}
              />
            </label>
            <label>
              <span>{t("personalTodos.end")}</span>
              <DateField
                label={t("personalTodos.end")}
                tone="amber"
                value={endAt}
                disabled={action.busy}
                onValueChange={setEndAt}
              />
            </label>
          </div>
        )}

        <div className={styles.todoEditLine}>
          <span className={styles.todoEditLabel}>{t("personalTodos.whatTime")}</span>
          <div className={styles.todoTimeWrap}>
            <DateField
              mode="time"
              label={t("personalTodos.time")}
              tone="amber"
              value={time}
              clearable
              disabled={!date || action.busy}
              onValueChange={setTime}
            />
          </div>
          <span className={styles.todoEditLabel}>{t("personalTodos.color")}</span>
          <div className={styles.todoChoices}>
            {PersonalTodoColors.map((key) => (
              <button
                type="button"
                key={key}
                className={styles.todoSwatch}
                data-todo-color={key}
                aria-label={t(`personalTodos.color.${key}`)}
                aria-pressed={color === key}
                onClick={() => setColor(key)}
              />
            ))}
          </div>
          <span className={styles.todoEditLabel}>{t("personalTodos.repeat")}</span>
          <select
            className={styles.todoStickerSelect}
            aria-label={t("personalTodos.repeat")}
            value={repeat}
            onChange={(e) => setRepeat(e.currentTarget.value as PersonalTodoRepeat)}
          >
            {PersonalTodoRepeats.map((option) => (
              <option key={option} value={option}>
                {t(`personalTodos.repeat.${option}`)}
              </option>
            ))}
          </select>
          <span className={styles.todoEditLabel}>{t("personalTodos.sticker")}</span>
          <select
            className={styles.todoStickerSelect}
            aria-label={t("personalTodos.sticker")}
            value={sticker ?? ""}
            onChange={(e) => setSticker((e.currentTarget.value || null) as PersonalTodo["sticker"])}
          >
            <option value="">{t("personalTodos.none")}</option>
            {Object.entries(PersonalTodoStickers).map(([key, emoji]) => (
              <option key={key} value={key}>
                {emoji} {t(`personalTodos.sticker.${key as keyof typeof PersonalTodoStickers}`)}
              </option>
            ))}
          </select>
        </div>

        {invalidEnd && (
          <p className={styles.banner} role="alert">
            {t("personalTodos.invalidEnd")}
          </p>
        )}
        {action.error && (
          <p className={styles.banner} role="alert">
            {t(action.error)}
          </p>
        )}

        <div className={styles.todoEditFoot}>
          <span className={styles.todoHintOnce}>{t("personalTodos.note")}</span>
          <button
            type="button"
            className={styles.todoDeleteLink}
            onClick={() => {
              onStopEdit();
              onDelete(todo);
            }}
          >
            {t("personalTodos.deleteShort")}
          </button>
          <div className={styles.todoEditButtons}>
            <Button
              variant="secondary"
              disabled={!peer || action.busy}
              onClick={() => setHandOffOpen(true)}
            >
              <Icon name="bot" size={13} />
              <OneLineText>{t("personalTodos.handOff")}</OneLineText>
            </Button>
            <Button
              variant="primary"
              disabled={!peer || !title.trim() || invalidEnd}
              loading={action.busy}
              onClick={saveEdit}
            >
              <OneLineText>{`${t("personalTodos.doneButton")} ↵`}</OneLineText>
            </Button>
          </div>
        </div>
        {handOffOpen && (
          <PersonalTodoHandOff
            todo={todo}
            close={() => setHandOffOpen(false)}
            handedOff={(info) => {
              onHandedOff(todo.id, info);
              onStopEdit();
            }}
          />
        )}
      </form>
    );
  }

  return (
    <article
      className={styles.todoRow}
      data-done={todo.status === "done" || undefined}
      data-handed={handedOff ? "true" : undefined}
      data-todo-color={todo.color ?? "apricot"}
    >
      {handedOff ? (
        <span className={styles.todoHandedDot} aria-hidden="true">
          <StatusDot state="running" />
        </span>
      ) : (
        <button
          type="button"
          className={styles.todoCheckbox}
          aria-pressed={todo.status === "done"}
          aria-label={t(todo.status === "open" ? "personalTodos.complete" : "personalTodos.reopen")}
          disabled={!peer || action.busy}
          onClick={toggleStatus}
        >
          {todo.status === "done" && <Icon name="check" size={12} />}
        </button>
      )}

      <button
        type="button"
        className={styles.todoRowBody}
        data-todo-row={todo.id}
        onClick={onStartEdit}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            onMoveFocus?.(todo.id, 1);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            onMoveFocus?.(todo.id, -1);
          } else if (event.key === " ") {
            event.preventDefault();
            if (!handedOff) toggleStatus();
          } else if (event.key === "Backspace" || event.key === "Delete") {
            event.preventDefault();
            onDelete(todo);
          }
        }}
      >
        <span className={styles.todoRowTitleLine}>
          <span className={styles.todoDot} aria-hidden="true" />
          <strong className={todo.status === "done" ? styles.doneTitle : undefined}>
            {todo.title}
          </strong>
          {todo.sticker && (
            <span className={styles.todoRowSticker}>{PersonalTodoStickers[todo.sticker]}</span>
          )}
        </span>
        {(todo.dueAt || savedRepeat !== "none" || sourceName || handedOff) && (
          <span className={styles.todoRowMeta}>
            {todo.dueAt && (
              <span className={overdue ? styles.todoDueOverdue : styles.todoDue}>
                {todo.endAt ? `${dueText(todo.dueAt)} – ${todo.endAt}` : dueText(todo.dueAt)}
              </span>
            )}
            {savedRepeat !== "none" && (
              <span className={styles.todoRepeatBadge}>
                <Icon name="refresh" size={11} />
                <span>{t(`personalTodos.repeat.${savedRepeat}`)}</span>
              </span>
            )}
            {handedOff ? (
              <span>{t("personalTodos.handedOff", { name: handedOff.botName })}</span>
            ) : (
              sourceName && (
                <span className={styles.todoOriginMeta}>
                  {sourceBot && (
                    <BotAvatar bot={sourceBot} size={14} label={sourceName} state="idle" />
                  )}
                  <span>
                    {sourceTopic
                      ? t("personalTodos.fromBotTopic", { name: sourceName, topic: sourceTopic })
                      : t("personalTodos.fromBot", { name: sourceName })}
                  </span>
                </span>
              )
            )}
          </span>
        )}
      </button>

      {sourceName && todo.sourceBotId && !handedOff && (
        <button type="button" className={styles.inlineLink} onClick={openOriginChat}>
          {t("personalTodos.backToMessage")}
        </button>
      )}

      <div className={styles.todoRowActions}>
        {handedOff ? (
          <>
            <Button variant="ghost" onClick={() => onReclaim(todo.id, handedOff)}>
              <OneLineText>{t("personalTodos.reclaim")}</OneLineText>
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                close();
                navigate({
                  name: "chat",
                  botId: handedOff.botId,
                  ...(handedOff.conversationId ? { topicId: handedOff.conversationId } : {}),
                });
              }}
            >
              <OneLineText>{t("workspace.openChat")}</OneLineText>
              <Icon name="chevronRight" size={13} />
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="secondary"
              className={styles.todoHoverBtn}
              disabled={!peer || action.busy}
              onClick={() => setHandOffOpen((v) => !v)}
            >
              <Icon name="bot" size={13} />
              <OneLineText>{t("personalTodos.handOff")}</OneLineText>
            </Button>
            <div className={styles.todoMenuWrap} ref={menuRef}>
              <button
                type="button"
                className={styles.todoMoreBtn}
                aria-label={t("personalTodos.actions")}
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((v) => !v)}
              >
                <Icon name="more" size={15} />
              </button>
              {menuOpen && (
                <div className={styles.todoMenu} role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.todoMenuItem}
                    onClick={() => {
                      setMenuOpen(false);
                      onStartEdit();
                    }}
                  >
                    <Icon name="edit" size={13} />
                    {t("personalTodos.editShort")}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.todoMenuItem}
                    onClick={() => {
                      setMenuOpen(false);
                      setHandOffOpen(true);
                    }}
                  >
                    <Icon name="bot" size={13} />
                    {t("personalTodos.handOff")}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.todoMenuItem}
                    onClick={moveToTomorrow}
                  >
                    <Icon name="calendar" size={13} />
                    {t("personalTodos.moveToTomorrow")}
                  </button>
                  <hr className={styles.todoMenuDivider} />
                  <button
                    type="button"
                    role="menuitem"
                    className={`${styles.todoMenuItem} ${styles.todoMenuDanger}`}
                    onClick={() => {
                      setMenuOpen(false);
                      onDelete(todo);
                    }}
                  >
                    <Icon name="close" size={13} />
                    {t("personalTodos.deleteShort")}
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {handOffOpen && (
        <PersonalTodoHandOff
          todo={todo}
          close={() => setHandOffOpen(false)}
          handedOff={(info) => onHandedOff(todo.id, info)}
        />
      )}
    </article>
  );
}
