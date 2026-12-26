import type { MethodResults, PersonalTodo } from "@pibot/protocol";
import { LayoutHint, useAction, useRpc, useSettings } from "@pibot/renderer-kit";
import { Button, formatShortcut, Icon, IconTile } from "@pibot/ui";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import styles from "./inbox.module.css";
import { PersonalTodoCalendar } from "./PersonalTodoCalendar.tsx";
import type { HandedOffInfo } from "./PersonalTodoHandOff.tsx";
import { PersonalTodoRow, type TodoWithOrigin } from "./PersonalTodoRow.tsx";
import { parseQuickTodo } from "./personal-todo-quick-parse.ts";
import { clearTodoRepeat, nextRepeatDueAt, readTodoRepeat } from "./personal-todo-repeat.ts";
import { useCurrentDay } from "./use-current-day.ts";

type Rows = MethodResults["personalTodos.list"];
const PAGE = 50;
const UNDO_MS = 5500;

interface PendingDelete {
  todo: TodoWithOrigin;
  timer: ReturnType<typeof setTimeout>;
}

/** Personal to-dos with quick-add date parsing, inline editing, hand-off, calendar drag, and undo delete. */
export function PersonalTodoList({
  close,
  onPendingOpenTodo,
}: {
  close(): void;
  onPendingOpenTodo(hidden: boolean): void;
}) {
  const { t, settings, update } = useSettings();
  const { peer } = useRpc();
  const action = useAction();
  const view = settings?.personalTodoView ?? "list";
  const viewAction = useAction();
  const today = useCurrentDay();
  const [manualSelected, setManualSelected] = useState<string | null>(null);
  const selected = manualSelected ?? today;
  const select = useCallback((day: string) => setManualSelected(day), []);
  const selectToday = useCallback(() => setManualSelected(null), []);

  const [quickText, setQuickText] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);
  const quickInputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const [openRows, setOpenRows] = useState<Rows>([]);
  const [doneRows, setDoneRows] = useState<Rows>([]);
  const [doneExpanded, setDoneExpanded] = useState(false);
  const [doneCursor, setDoneCursor] = useState<string | undefined>();
  const [openCursor, setOpenCursor] = useState<string | undefined>();
  const [counts, setCounts] = useState<MethodResults["personalTodos.counts"]>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, refresh] = useState(0);
  const [editingId, setEditingId] = useState<string>();
  const [handedOffById, setHandedOffById] = useState<Record<string, HandedOffInfo>>({});

  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const pendingDeleteRef = useRef<PendingDelete | null>(null);
  pendingDeleteRef.current = pendingDelete;
  const [announcement, setAnnouncement] = useState("");

  const undoShortcut = useMemo(
    () => formatShortcut({ key: "z", mod: true }, window.pibot?.platform),
    [],
  );

  const flushDelete = useCallback(
    async (pending: PendingDelete | null) => {
      if (!pending) return;
      clearTimeout(pending.timer);
      if (pendingDeleteRef.current?.todo.id === pending.todo.id) {
        setPendingDelete(null);
      }
      if (!peer) return;
      try {
        await peer.call(
          "personalTodos.delete",
          { id: pending.todo.id, confirmed: true },
          { timeoutMs: 15_000 },
        );
        clearTodoRepeat(pending.todo.id);
      } catch {
        // Reload restores the item if deletion failed over the transport.
        refresh((n) => n + 1);
      }
    },
    [peer],
  );

  // Flush any pending undoable delete on unmount so navigating away persists the removal.
  useEffect(() => {
    return () => {
      const active = pendingDeleteRef.current;
      if (active) void flushDelete(active);
    };
  }, [flushDelete]);

  useEffect(() => peer?.on("inbox.changed", () => refresh((n) => n + 1)), [peer]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: revision re-reads totals after any change.
  useEffect(() => {
    if (!peer) return;
    const abort = new AbortController();
    void peer
      .call("personalTodos.counts", undefined, { signal: abort.signal, timeoutMs: 15_000 })
      .then(
        (next) => {
          if (!abort.signal.aborted) setCounts(next);
        },
        () => {
          // Counts are supplementary; list errors are shown separately.
        },
      );
    return () => abort.abort();
  }, [peer, revision]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: revision reloads open and done pages.
  useEffect(() => {
    if (view !== "list") return;
    if (!peer) {
      setLoading(false);
      setFailed(true);
      return;
    }
    const abort = new AbortController();
    setLoading(true);
    setFailed(false);
    void Promise.all([
      peer.call(
        "personalTodos.list",
        { status: "open", limit: PAGE },
        { signal: abort.signal, timeoutMs: 15_000 },
      ),
      peer.call(
        "personalTodos.list",
        { status: "done", limit: PAGE },
        { signal: abort.signal, timeoutMs: 15_000 },
      ),
    ])
      .then(
        ([open, done]) => {
          if (abort.signal.aborted) return;
          setOpenRows(open);
          setDoneRows(done);
          setOpenCursor(open.length === PAGE ? open.at(-1)?.id : undefined);
          setDoneCursor(done.length === PAGE ? done.at(-1)?.id : undefined);
        },
        () => {
          if (!abort.signal.aborted) setFailed(true);
        },
      )
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [peer, revision, view]);

  const reload = useCallback(async () => {
    refresh((n) => n + 1);
  }, []);

  const submitQuickAdd = async (textOverride?: string) => {
    const raw = (textOverride ?? quickText).trim();
    if (!peer || !raw || quickBusy) return;
    setQuickBusy(true);
    try {
      const parsed = parseQuickTodo(raw);
      await peer.call(
        "personalTodos.create",
        {
          requestId: crypto.randomUUID(),
          title: parsed.title,
          dueAt: parsed.dueAt,
          color: "apricot",
          sticker: null,
          endAt: null,
        },
        { timeoutMs: 15_000 },
      );
      setQuickText("");
      await reload();
    } catch {
      setFailed(true);
    } finally {
      setQuickBusy(false);
    }
  };

  const handleDeleteWithUndo = useCallback(
    (todo: TodoWithOrigin) => {
      // Flush any earlier pending delete before starting a new undo window.
      if (pendingDeleteRef.current) {
        void flushDelete(pendingDeleteRef.current);
      }
      const timer = setTimeout(() => {
        void flushDelete(pendingDeleteRef.current);
      }, UNDO_MS);
      setPendingDelete({ todo, timer });
      setAnnouncement(
        t("personalTodos.deletedAnnounce", { title: todo.title, shortcut: undoShortcut }),
      );
    },
    [flushDelete, t, undoShortcut],
  );

  // A repeating to-do asks which occurrences go: the whole series cannot be brought back.
  const [repeatDelete, setRepeatDelete] = useState<TodoWithOrigin | null>(null);
  const repeatAction = useAction();
  const requestDelete = useCallback(
    (todo: TodoWithOrigin) => {
      if (todo.status === "open" && readTodoRepeat(todo.id) !== "none") setRepeatDelete(todo);
      else handleDeleteWithUndo(todo);
    },
    [handleDeleteWithUndo],
  );
  // Each occurrence is the same row moved forward on completion, so skipping one moves it on.
  const skipOccurrence = (todo: TodoWithOrigin) => {
    if (!peer) return;
    void repeatAction.run(async (signal) => {
      await peer.call(
        "personalTodos.update",
        {
          id: todo.id,
          title: todo.title,
          dueAt: nextRepeatDueAt(todo.dueAt, readTodoRepeat(todo.id)),
          color: todo.color ?? "apricot",
          sticker: todo.sticker ?? null,
          endAt: null,
        },
        { signal, timeoutMs: 15_000 },
      );
      setRepeatDelete(null);
      refresh((n) => n + 1);
    });
  };
  const deleteSeries = (todo: TodoWithOrigin) => {
    if (!peer) return;
    void repeatAction.run(async (signal) => {
      await peer.call(
        "personalTodos.delete",
        { id: todo.id, confirmed: true },
        { signal, timeoutMs: 15_000 },
      );
      clearTodoRepeat(todo.id);
      setRepeatDelete(null);
      refresh((n) => n + 1);
    });
  };

  const handleUndo = useCallback(() => {
    const active = pendingDeleteRef.current;
    if (!active) return;
    clearTimeout(active.timer);
    setPendingDelete(null);
    setAnnouncement("");
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = window.pibot?.platform === "darwin" ? event.metaKey : event.ctrlKey;
      if (mod && event.key.toLowerCase() === "z" && !event.shiftKey && pendingDeleteRef.current) {
        event.preventDefault();
        handleUndo();
        return;
      }
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (event.key.toLowerCase() === "n" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        quickInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndo]);

  const pendingOpenTodo = pendingDelete?.todo.status === "open";
  useLayoutEffect(() => {
    onPendingOpenTodo(pendingOpenTodo);
    return () => onPendingOpenTodo(false);
  }, [onPendingOpenTodo, pendingOpenTodo]);

  const hiddenId = pendingDelete?.todo.id;
  const visibleOpen = useMemo(
    () => openRows.filter((row) => row.id !== hiddenId),
    [openRows, hiddenId],
  );
  const visibleDone = useMemo(
    () => doneRows.filter((row) => row.id !== hiddenId),
    [doneRows, hiddenId],
  );
  const doneCount = Math.max(
    0,
    (counts?.done ?? visibleDone.length) - (pendingDelete?.todo.status === "done" ? 1 : 0),
  );

  const handleReclaim = useCallback(
    (todoId: string, info: HandedOffInfo) => {
      setHandedOffById((old) => {
        const next = { ...old };
        delete next[todoId];
        return next;
      });
      if (peer && info.runId) {
        void peer.call("chat.abort", { runId: info.runId }).catch(() => {
          // Run may already have settled; clearing the local handoff badge is still safe.
        });
      }
    },
    [peer],
  );

  const loadMore = async (status: PersonalTodo["status"], before: string) => {
    if (!peer) return;
    await action.run(async (signal) => {
      const next = await peer.call(
        "personalTodos.list",
        { status, before, limit: PAGE },
        { signal, timeoutMs: 15_000 },
      );
      if (status === "open") {
        setOpenRows((old) => [...old, ...next]);
        setOpenCursor(next.length === PAGE ? next.at(-1)?.id : undefined);
      } else {
        setDoneRows((old) => [...old, ...next]);
        setDoneCursor(next.length === PAGE ? next.at(-1)?.id : undefined);
      }
    });
  };

  const handleMoveFocus = useCallback((todoId: string, delta: -1 | 1) => {
    const rows = [
      ...(containerRef.current?.querySelectorAll<HTMLButtonElement>("[data-todo-row]") ?? []),
    ];
    const index = rows.findIndex((el) => el.dataset.todoRow === todoId);
    if (index === -1) return;
    const target = rows[index + delta];
    target?.focus();
  }, []);

  return (
    <div ref={containerRef} className={styles.todoContainer}>
      <div className={styles.todoTopBar}>
        <form
          className={styles.quickAddForm}
          onSubmit={(event) => {
            event.preventDefault();
            void submitQuickAdd();
          }}
        >
          <Icon name="plus" size={14} className={styles.quickAddIcon} />
          <input
            ref={quickInputRef}
            className={styles.quickAddInput}
            aria-label={t("personalTodos.new")}
            placeholder={t("personalTodos.quickPlaceholder")}
            maxLength={500}
            value={quickText}
            disabled={!peer || quickBusy}
            onChange={(e) => setQuickText(e.currentTarget.value)}
          />
          {quickText.trim() && (
            <Button type="submit" variant="primary" disabled={!peer} loading={quickBusy}>
              {t("personalTodos.doneButton")}
            </Button>
          )}
        </form>

        <div className={styles.todoStatus} data-done={view === "calendar" || undefined}>
          {(["list", "calendar"] as const).map((option) => (
            <Button
              key={option}
              variant="pill"
              aria-pressed={view === option}
              disabled={!settings || viewAction.busy}
              onClick={() => {
                void viewAction.run(() => update({ personalTodoView: option }));
              }}
            >
              {t(`personalTodos.${option}`)}
            </Button>
          ))}
        </div>
      </div>

      {viewAction.error && (
        <p className={styles.banner} role="alert">
          {t(viewAction.error)}
        </p>
      )}

      {view === "calendar" ? (
        <PersonalTodoCalendar
          close={close}
          statuses={["open", "done"]}
          today={today}
          selected={selected}
          select={select}
          selectToday={selectToday}
          created={reload}
          onDeleteWithUndo={requestDelete}
          hiddenId={hiddenId}
        />
      ) : (
        <>
          {loading && !visibleOpen.length && !visibleDone.length && (
            <p className={styles.status} role="status">
              {t("common.loading")}
            </p>
          )}
          {(failed || action.error) && (
            <p className={styles.banner} role="alert">
              {t("workspace.failed")}{" "}
              <Button variant="ghost" onClick={() => void reload()}>
                {t("common.retry")}
              </Button>
            </p>
          )}

          {!loading && !failed && !visibleOpen.length && doneCount === 0 && (
            <div className={styles.empty}>
              <IconTile icon="check" tone="amber" size="lg" className={styles.emptyMark} />
              <strong>{t("personalTodos.emptyTitle")}</strong>
              <span className={styles.emptyNote}>{t("personalTodos.emptyHint")}</span>
              <div className={styles.todoExamples}>
                {(
                  [
                    "personalTodos.example1",
                    "personalTodos.example2",
                    "personalTodos.example3",
                  ] as const
                ).map((key) => {
                  const example = t(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      className={styles.todoExamplePill}
                      onClick={() => {
                        setQuickText(example);
                        quickInputRef.current?.focus();
                      }}
                    >
                      {example}
                    </button>
                  );
                })}
              </div>
              <span className={styles.emptyNote}>{t("personalTodos.emptyBotHint")}</span>
            </div>
          )}

          {visibleOpen.length > 0 && <LayoutHint kind="todoCheckbox" />}
          {visibleOpen.length > 0 && (
            <section className={styles.todoCardGroup} aria-label={t("personalTodos.open")}>
              {visibleOpen.map((todo) => (
                <PersonalTodoRow
                  key={todo.id}
                  todo={todo}
                  today={today}
                  editing={editingId === todo.id}
                  handedOff={handedOffById[todo.id]}
                  onStartEdit={() => setEditingId(todo.id)}
                  onStopEdit={() => setEditingId(undefined)}
                  onChanged={reload}
                  onDelete={requestDelete}
                  onHandedOff={(todoId, info) =>
                    setHandedOffById((old) => ({ ...old, [todoId]: info }))
                  }
                  onReclaim={handleReclaim}
                  onMoveFocus={handleMoveFocus}
                  close={close}
                />
              ))}
            </section>
          )}

          {openCursor && (
            <Button
              variant="pill"
              loading={action.busy}
              onClick={() => void loadMore("open", openCursor)}
            >
              {t("workspace.more")}
            </Button>
          )}

          {doneCount > 0 && (
            <div className={styles.todoDoneGroup}>
              <button
                type="button"
                className={styles.todoDoneToggle}
                aria-expanded={doneExpanded}
                onClick={() => setDoneExpanded((v) => !v)}
              >
                <span>{t("personalTodos.doneCollapse", { count: doneCount })}</span>
                <Icon
                  name="chevron"
                  size={13}
                  style={{ transform: doneExpanded ? "rotate(180deg)" : undefined }}
                />
              </button>
              {doneExpanded && visibleDone.length > 0 && (
                <section className={styles.todoCardGroup} aria-label={t("personalTodos.done")}>
                  {visibleDone.map((todo) => (
                    <PersonalTodoRow
                      key={todo.id}
                      todo={todo}
                      today={today}
                      editing={editingId === todo.id}
                      handedOff={handedOffById[todo.id]}
                      onStartEdit={() => setEditingId(todo.id)}
                      onStopEdit={() => setEditingId(undefined)}
                      onChanged={reload}
                      onDelete={requestDelete}
                      onHandedOff={(todoId, info) =>
                        setHandedOffById((old) => ({ ...old, [todoId]: info }))
                      }
                      onReclaim={handleReclaim}
                      onMoveFocus={handleMoveFocus}
                      close={close}
                    />
                  ))}
                </section>
              )}
              {doneExpanded && doneCursor && (
                <Button
                  variant="pill"
                  loading={action.busy}
                  onClick={() => void loadMore("done", doneCursor)}
                >
                  {t("workspace.more")}
                </Button>
              )}
            </div>
          )}
        </>
      )}

      {repeatDelete && (
        <fieldset className={styles.repeatDelete} aria-label={t("personalTodos.delete")}>
          <p>{t("personalTodos.repeatDeleteTitle", { title: repeatDelete.title })}</p>
          {repeatAction.error && (
            <p role="alert" className={styles.repeatDeleteError}>
              {t(repeatAction.error)}
            </p>
          )}
          <div className={styles.repeatDeleteActions}>
            <Button
              variant="ghost"
              disabled={repeatAction.busy}
              onClick={() => setRepeatDelete(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="secondary"
              disabled={repeatAction.busy}
              onClick={() => skipOccurrence(repeatDelete)}
            >
              {t("personalTodos.deleteThisOne")}
            </Button>
            <Button
              variant="primary"
              className={styles.repeatDeleteAll}
              loading={repeatAction.busy}
              onClick={() => deleteSeries(repeatDelete)}
            >
              {t("personalTodos.deleteAllFuture")}
            </Button>
          </div>
        </fieldset>
      )}
      {pendingDelete && (
        <div className={styles.undoToast} role="status" aria-live="polite">
          <span className={styles.undoToastText}>
            {t("personalTodos.deletedToast", { title: pendingDelete.todo.title })}
          </span>
          <button type="button" className={styles.undoToastAction} onClick={handleUndo}>
            {t("personalTodos.undo")}
          </button>
          <kbd className={styles.undoToastKey}>{undoShortcut}</kbd>
        </div>
      )}
      <span className={styles.srOnly} aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}
