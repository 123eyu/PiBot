import { inboxGroupCount, inboxTotal } from "@pibot/client-core";
import type { MethodResults } from "@pibot/protocol";
import { useNavigation, useRpc, useT } from "@pibot/renderer-kit";
import { Button, CloseButton, Icon, IconTile, PageHeading, pageTone, StatusDot } from "@pibot/ui";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { InboxCard } from "./InboxCard.tsx";
import { InboxHandledHistory } from "./InboxHandledHistory.tsx";
import styles from "./inbox.module.css";
import { NowView } from "./NowView.tsx";
import { PersonalTodoList } from "./PersonalTodoList.tsx";
import { type InboxKind, useInbox } from "./use-inbox.ts";

const kinds = [undefined, "confirmation", "action", "routines"] as const;
const views = ["pending", "now", "personal_todo"] as const;
function kindLabel(value: InboxKind | undefined) {
  return value === "confirmation"
    ? "workspace.inboxConfirmation"
    : value === "action"
      ? "workspace.inboxActionRequired"
      : value === "routines"
        ? "workspace.inboxRoutines"
        : "workspace.inboxAll";
}

/** A row of tabs with arrow / Home / End keys; the segmented and chip strips share it. */
function TabStrip<T extends string | undefined>({
  label,
  className,
  tabClassName,
  values,
  selected,
  firstRef,
  select,
  render,
}: {
  label: string;
  className?: string;
  tabClassName?: string;
  values: readonly T[];
  selected: T;
  firstRef?: RefObject<HTMLButtonElement | null>;
  select(value: T): void;
  render(value: T): ReactNode;
}) {
  const index = Math.max(0, values.indexOf(selected));
  return (
    <div
      role="tablist"
      aria-label={label}
      className={className}
      style={{ "--seg-count": values.length, "--seg-index": index } as CSSProperties}
    >
      {values.map((value, position) => (
        <button
          key={value ?? "all"}
          ref={position === 0 ? firstRef : undefined}
          type="button"
          role="tab"
          aria-selected={value === selected}
          tabIndex={value === selected ? 0 : -1}
          className={tabClassName}
          onClick={() => select(value)}
          onKeyDown={(event) => {
            const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? values.length - 1
                  : direction
                    ? (position + direction + values.length) % values.length
                    : undefined;
            if (next === undefined) return;
            event.preventDefault();
            select(values[next] as T);
            event.currentTarget.parentElement
              ?.querySelectorAll<HTMLButtonElement>("button")
              [next]?.focus();
          }}
        >
          {render(value)}
        </button>
      ))}
    </div>
  );
}

export function Inbox({ close }: { close(): void }) {
  const t = useT();
  const { peer } = useRpc();
  const { view } = useNavigation();
  const [now, setNow] = useState(false);
  const [handledOpen, setHandledOpen] = useState(false);
  const [kind, setKind] = useState<InboxKind>();
  const [pendingOpenTodo, setPendingOpenTodo] = useState(false);
  const [runningPreview, setRunningPreview] = useState<MethodResults["inbox.now"]["running"]>([]);
  const allTab = useRef<HTMLButtonElement>(null);
  const list = useInbox(kind);
  const focused = useRef<HTMLDivElement>(null);
  const requested = view.inboxCursor ?? view.approvalFocus?.id;
  useEffect(() => {
    if (!requested) return;
    setNow(false);
    setKind(undefined);
  }, [requested]);
  useEffect(() => {
    if (!requested || list.loading) return;
    focused.current?.scrollIntoView({ block: "nearest" });
    focused.current?.focus({ preventScroll: true });
  }, [requested, list.loading]);
  const refresh = useCallback(async () => list.reload(), [list.reload]);
  const total = inboxTotal(list.counts);
  const count = (value: InboxKind | undefined) =>
    value ? inboxGroupCount(value, list.counts) : total;

  // Lightweight live snapshot of running Bots for the "In progress" tab badge and empty-state bar.
  // biome-ignore lint/correctness/useExhaustiveDependencies: list.revision re-fetches running preview on inbox changes.
  useEffect(() => {
    if (!peer) return;
    const abort = new AbortController();
    void peer.call("inbox.now", { limit: 5 }, { signal: abort.signal, timeoutMs: 8000 }).then(
      (res) => {
        if (!abort.signal.aborted) setRunningPreview(res.running);
      },
      () => {
        // Non-critical preview; NowView handles its own retries.
      },
    );
    return () => abort.abort();
  }, [peer, list.revision]);

  const emptySelection =
    !now &&
    !handledOpen &&
    kind !== undefined &&
    kind !== "personal_todo" &&
    count(kind) === 0 &&
    !list.loading &&
    !list.error;
  useEffect(() => {
    if (emptySelection) {
      setKind(undefined);
      allTab.current?.focus();
    }
  }, [emptySelection]);

  const pendingKinds = kinds.filter((value) => value === undefined || count(value) > 0);
  const lastPending = useRef<InboxKind>(undefined);
  if (kind !== "personal_todo") lastPending.current = kind;
  const pending = count(kind);
  const personalCount = Math.max(0, count("personal_todo") - Number(pendingOpenTodo));
  const runningCount = runningPreview.length;

  const openHandled = useCallback(() => {
    setNow(false);
    setKind(lastPending.current);
    setHandledOpen(true);
  }, []);

  return (
    <main className={styles.main} style={pageTone("amber")}>
      <header className={styles.header}>
        <div className={styles.title}>
          <PageHeading icon="inbox" tone="amber">
            {t("workspace.inboxShort")}
          </PageHeading>
          <span className={styles.note}>{t("workspace.inboxNote")}</span>
        </div>
        {view.name !== "inbox" && <CloseButton label={t("workspace.close")} onClick={close} />}
      </header>

      <div className={styles.segmentRow}>
        <TabStrip
          label={t("workspace.inboxView")}
          className={styles.segments}
          tabClassName={styles.segment}
          values={views}
          selected={now ? "now" : kind === "personal_todo" ? "personal_todo" : "pending"}
          select={(value) => {
            setHandledOpen(false);
            setNow(value === "now");
            if (value !== "now")
              setKind(value === "personal_todo" ? "personal_todo" : lastPending.current);
          }}
          render={(value) => {
            if (value === "pending") {
              return (
                <span className={styles.segmentContent}>
                  <span>{t("workspace.inboxPending")}</span>
                  {total > 0 && <span className={styles.segCountAmber}>{total}</span>}
                </span>
              );
            }
            if (value === "now") {
              return (
                <span className={styles.segmentContent}>
                  <span>{t("nowView.tab")}</span>
                  {runningCount > 0 && <span className={styles.segCountMuted}>{runningCount}</span>}
                </span>
              );
            }
            return (
              <span className={styles.segmentContent}>
                <span>{t("personalTodos.tab")}</span>
                {personalCount > 0 && <span className={styles.segCountMuted}>{personalCount}</span>}
              </span>
            );
          }}
        />
      </div>

      {!now && !handledOpen && kind !== "personal_todo" && (
        <div className={styles.filters}>
          <TabStrip<InboxKind | undefined>
            label={t("workspace.inboxKinds")}
            className={styles.chips}
            tabClassName={styles.chip}
            values={pendingKinds}
            selected={kind}
            firstRef={allTab}
            select={setKind}
            render={(value) => `${t(kindLabel(value))} ${count(value)}`}
          />
          <button type="button" className={styles.handledLinkBtn} onClick={openHandled}>
            {t("workspace.inboxHandledLink")} <Icon name="chevronRight" size={13} />
          </button>
        </div>
      )}

      <div className={styles.scroll}>
        <div
          className={styles.cards}
          data-personal-todo={(!now && !handledOpen && kind === "personal_todo") || undefined}
          role="tabpanel"
          aria-label={t(now ? "nowView.tab" : "workspace.inbox")}
        >
          {now ? (
            <NowView
              close={close}
              openHandled={openHandled}
              onRunningCount={(n) => {
                if (n !== runningPreview.length) {
                  setRunningPreview((old) => old.slice(0, n));
                }
              }}
            />
          ) : handledOpen ? (
            <InboxHandledHistory back={() => setHandledOpen(false)} />
          ) : kind === "personal_todo" ? (
            <PersonalTodoList close={close} onPendingOpenTodo={setPendingOpenTodo} />
          ) : (
            <>
              {list.loading && (
                <p className={styles.status} role="status">
                  {t("common.loading")}
                </p>
              )}
              {list.error && (
                <p className={styles.banner} role="alert">
                  {t("workspace.unavailable")}{" "}
                  <Button variant="pill" onClick={list.reload}>
                    {t("common.retry")}
                  </Button>
                </p>
              )}
              {!list.loading && !list.error && pending === 0 && (
                <>
                  <div className={styles.empty} role="status">
                    <IconTile icon="check" tone="green" size="lg" className={styles.emptyMark} />
                    <strong>{t(kind ? "workspace.inboxDone" : "workspace.inboxEmpty")}</strong>
                    <span className={styles.emptyNote}>{t("workspace.inboxEmptyNote")}</span>
                    <button type="button" className={styles.inlineLink} onClick={openHandled}>
                      {t("workspace.inboxHandledLink")} ›
                    </button>
                  </div>
                  {runningPreview[0] && (
                    <button
                      type="button"
                      className={styles.runningStrip}
                      onClick={() => setNow(true)}
                    >
                      <StatusDot state="running" />
                      <span className={styles.runningStripText}>
                        {t("workspace.inboxRunningSummary", {
                          bot: runningPreview[0].botName,
                          title:
                            runningPreview[0].title ?? t(`nowView.kind.${runningPreview[0].kind}`),
                        })}
                      </span>
                      <span className={styles.runningStripLink}>
                        {t("workspace.inboxGoDoing")} ›
                      </span>
                    </button>
                  )}
                </>
              )}
              {list.items.map((item) => {
                const selected =
                  requested &&
                  (item.cursor === requested ||
                    (item.kind === "approval" && item.approval.id === requested));
                const card = (
                  <InboxCard
                    key={item.cursor}
                    item={item}
                    close={close}
                    refresh={refresh}
                    record={list.record}
                    forget={list.forget}
                  />
                );
                return selected ? (
                  <div key={item.cursor} ref={focused} tabIndex={-1}>
                    {card}
                  </div>
                ) : (
                  card
                );
              })}
              {list.more && (
                <Button variant="pill" loading={list.loading} onClick={() => void list.loadMore()}>
                  {t("workspace.more")}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}
