import type { OfflineDeps } from "../engine-types.ts";
import type { FallbackEnginePort } from "./engine-port.ts";
import {
  dueRuns,
  type FallbackVerdict,
  fill,
  reminderNotice,
  routineNotice,
  routineTools,
  runKey,
  upcoming,
} from "./runtime.ts";
import type { FallbackStore, PhoneRoutineRun } from "./store.ts";

export class FallbackRoutines {
  private routineTimer?: ReturnType<typeof setInterval>;
  constructor(
    private readonly port: Pick<
      FallbackEnginePort,
      "getSnapshot" | "patch" | "turn" | "isBusy" | "sync"
    >,
    private readonly deps: Pick<OfflineDeps, "host" | "notifier" | "text">,
    private readonly fallbackStore: FallbackStore,
    private readonly uuid: () => string,
    private readonly now: () => Date,
  ) {}

  stop() {
    clearInterval(this.routineTimer);
    this.routineTimer = undefined;
  }

  async addReminder(computerId: string, botId: string, input: { text: string; at: string }) {
    const id = this.uuid();
    await this.fallbackStore.updateReminders(computerId, (items) => [
      ...items,
      { id, botId, text: input.text, at: input.at, synced: false },
    ]);
    await this.deps.notifier
      ?.schedule(
        reminderNotice(id),
        { title: this.deps.text?.("fallbackReminderTitle") ?? "", body: input.text },
        new Date(input.at),
        { screen: "chat", kind: "bot", id: botId },
        computerId,
      )
      .catch(() => {
        // Without the system notice the reminder still becomes a dated to-do on sync.
      });
  }
  /**
   * No host is reachable: announce the routines due meanwhile with "tap to run" notices (a host
   * that is away cannot send its wake push), and run the ones already due while the app is open.
   */
  async standIn() {
    const computerId = this.port.getSnapshot().computerId;
    const notifier = this.deps.notifier;
    if (!computerId) return;
    if (notifier)
      for (const { routine, due } of upcoming(
        this.port.getSnapshot().fallback,
        this.now().getTime(),
      ))
        await notifier
          .schedule(
            routineNotice(routine.id, due),
            {
              title: this.deps.text?.("fallbackRoutineDueTitle", { name: routine.name }) ?? "",
              body: this.deps.text?.("fallbackRoutineDueBody") ?? "",
            },
            new Date(due),
            { screen: "chat", kind: "bot", id: routine.botId },
            computerId,
          )
          .catch(() => {
            // Opening the app still runs what is due; the notice only brings the person here.
          });
    clearInterval(this.routineTimer);
    this.routineTimer = setInterval(() => void this.runDue(), 60_000);
    void this.runDue();
  }
  standDown() {
    clearInterval(this.routineTimer);
    this.routineTimer = undefined;
    const computerId = this.port.getSnapshot().computerId;
    if (computerId) void this.cancelNotices(computerId, true);
  }
  /** Routine notices are only for while no host is there; reminders stay until they fire. */
  async cancelNotices(computerId: string, routinesOnly = false) {
    const notifier = this.deps.notifier;
    if (!notifier) return;
    const data = await this.fallbackStore.fallback(computerId).catch(() => undefined);
    const ids = [
      ...(data?.routines ?? []).flatMap((routine) =>
        routine.due.map((due) => routineNotice(routine.id, due)),
      ),
      ...(routinesOnly
        ? []
        : (await this.fallbackStore.reminders(computerId).catch(() => [])).map((row) =>
            reminderNotice(row.id),
          )),
    ];
    for (const id of ids)
      await notifier.cancel(id).catch(() => {
        // A notice that already fired or was never scheduled has nothing to cancel.
      });
  }
  /** One due routine at a time, never while another reply runs here. */
  private async runDue() {
    const computerId = this.port.getSnapshot().computerId;
    if (!computerId || !this.port.getSnapshot().unreachable || this.port.isBusy()) return;
    const runs = await this.fallbackStore.runs(computerId);
    // Due times after the last moment a host answered; earlier ones were the host's to run.
    const since = (await this.fallbackStore.lastOnline(computerId)) ?? this.now().getTime();
    const [next] = dueRuns(this.port.getSnapshot().fallback, runs, since, this.now().getTime());
    if (!next) return;
    const { routine, due } = next;
    const record = async (status: PhoneRoutineRun["status"], rerun?: PhoneRoutineRun["rerun"]) => {
      const phoneRuns = await this.fallbackStore.updateRuns(computerId, (items) => [
        ...items.filter((item) => item.key !== runKey(routine.id, due)),
        {
          key: runKey(routine.id, due),
          routineId: routine.id,
          botId: routine.botId,
          name: routine.name,
          due,
          ranAt: this.now().toISOString(),
          status,
          ...(rerun ? { rerun } : {}),
        },
      ]);
      if (this.port.getSnapshot().computerId === computerId) this.port.patch({ phoneRuns });
    };
    // A workflow, or a Bot that cannot answer here: missed, offered again once a host is back.
    if (routine.workflow || !this.port.getSnapshot().ready.includes(routine.botId)) {
      await record("missed", "offered");
      return;
    }
    const rules = this.port.getSnapshot().fallback?.rules;
    const queued = this.port.getSnapshot().queue.length;
    let verdict: FallbackVerdict["verdict"] | undefined;
    try {
      const reply = await this.port.turn({
        key: `routine:${routine.id}`,
        botId: routine.botId,
        text: this.deps.text?.("fallbackRoutineRunLabel", { name: routine.name }) ?? routine.name,
        mode: { kind: "routine", autoApprove: routine.autoApprove },
        judgeText: routine.instructions,
        onJudgment: (answer) => {
          verdict = answer;
        },
        joinTopicId: routine.topicId,
        extraSystem: `${fill(rules?.routine ?? "", { routine: routine.name })}\n\n${routine.instructions}`,
        toolFilter: routineTools,
        closeAfter: true,
      });
      if (verdict === "cannot" && reply.status === "done") await record("missed", "offered");
      else
        await record(
          reply.status !== "done"
            ? "failed"
            : this.port.getSnapshot().queue.length > queued
              ? "partial"
              : verdict === "partial"
                ? "failed"
                : "ran",
        );
    } catch {
      // Busy or no longer possible (a host came back): the next check tries again if still due.
    }
  }
  /** Missed workflow runs the person asked to run again, once a host is back. */
  async rerunMissed(computerId: string, signal: AbortSignal) {
    const runs = await this.fallbackStore.runs(computerId);
    for (const run of runs) {
      if (run.rerun !== "requested") continue;
      signal.throwIfAborted();
      if (!this.deps.host.runRoutine) return;
      await this.deps.host.runRoutine(run.routineId, signal);
      await this.fallbackStore.updateRuns(computerId, (items) =>
        items.map((item) => (item.key === run.key ? { ...item, rerun: "done" as const } : item)),
      );
    }
  }
  /** "Run it again when a host is back" on a missed routine. */
  async requestRerun(key: string) {
    const computerId = this.port.getSnapshot().computerId;
    if (!computerId) return;
    const phoneRuns = await this.fallbackStore.updateRuns(computerId, (items) =>
      items.map((item) =>
        item.key === key && item.rerun === "offered"
          ? { ...item, rerun: "requested" as const }
          : item,
      ),
    );
    this.port.patch({ phoneRuns });
    if (this.deps.host.getSnapshot().status === "online") void this.port.sync();
  }
}
