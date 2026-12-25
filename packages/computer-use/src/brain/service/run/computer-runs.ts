import { randomUUID } from "node:crypto";
import type { ComputerRunContext } from "@pibot/brain/kit";
import { auditText, resolvePersonaLanguage } from "@pibot/brain/kit";
import {
  type ComputerApp,
  type ComputerFailure,
  type ComputerGuardAction,
  type ComputerGuardEntry,
  type ComputerState,
  type ComputerWindowVisibility,
  RpcError,
  sameAppId,
} from "@pibot/computer-use-contract/full";
import {
  AppBlocklistRepo,
  BotsRepo,
  ChatAdditionsRepo,
  ComputerSettingsRepo,
  ConversationsRepo,
  SettingsRepo,
} from "@pibot/storage";

import type { ComputerContext } from "../../context.ts";
import { delay, ForegroundLock } from "../grants/computer-foreground.ts";
import { evaluateComputerCall } from "../grants/computer-grants-checks.ts";
import { coversApps, type RunGrant } from "../grants/computer-grants-issue.ts";
import { ComputerGuardSync } from "../grants/computer-guard-sync.ts";
import { forPerson } from "./time-limit.ts";

// A foreground step may last one driver call (15 s budget) before another Bot gets its turn.
const FOREGROUND_LEASE_MS = 20_000;
/**
 * Whether showing an app the person asked to see, with no input to it, needs the same OK as a
 * foreground step. Without it, `raisesUnasked` says for which runs and how often.
 */
const RAISE_NEEDS_OK: boolean = true;
/** Work the person does not follow in their own chat: there an app never comes forward unasked. */
export const raiseAlwaysAsks = (context: ComputerRunContext): boolean =>
  !!(
    context.externalRequest ||
    context.routineRunId ||
    context.routineSource ||
    context.delegatedHumanApproval ||
    context.executionTaskId ||
    context.groupId
  );
const IDLE_SECONDS = 3;
/**
 * The window ends a hold for speech after 30 s. One that closed or crashed cannot, and a task must
 * not hang on it.
 */
const TALK_MAX_MS = 40_000;
/** A hold this long ended by a limit more likely than because the words were understood. */
const TALK_UNCLEAR_MS = 25_000;
const TALK_POLL_MS = 50;
const ACTIVITY_POLL_MS = 250;
// Brief green "done" banner on the Live Island after a computer-use run finishes cleanly.
const DONE_BANNER_MS = 3_000;

/** Per-window bring-to-front recovery state shared within one run to avoid duplicate cards. */
export interface VisibilityRecoveryState {
  status: "pending" | "brought" | "skipped" | "failed";
  reason: ComputerWindowVisibility;
  failure: ComputerFailure;
  window?: string;
  promise?: Promise<VisibilityRecoveryState>;
}

/** In-memory view of one run that has asked to operate the computer. */
export interface ComputerRun {
  botId: string;
  runId: string;
  context: ComputerRunContext;
  grant?: RunGrant;
  hadGrant: boolean;
  closed: boolean;
  /** True only when the user actively stopped computer use (button, Esc shortcut, stop RPC). */
  stoppedByUser: boolean;
  /** Aborted together with it. */
  stop: AbortController;
  paused: boolean;
  /** The pause came from the person starting to talk (conversation mode), not a button. */
  pausedByVoice: boolean;
  /** The last hold for speech ended without knowing what was said; the next step says so. */
  unclear: boolean;
  /** When the person said something that this task was not given (`missedWords`). */
  missed?: number;
  /** A step was held back for them; the island says so. */
  heldForWords?: boolean;
  pausedBy: "activity" | "locked" | null;
  pausedAt: number | null;
  app: ComputerApp | null;
  step: string | null;
  stepCount: number;
  /** Where a running plan is; set by the plan itself. */
  plan?: { step: number; of: number };
  foreground: ComputerForeground | null;
  visibility: Map<string, VisibilityRecoveryState>;
  /** Apps for which the user chose "don't ask again in this app" during this run. */
  skipAskApps: Set<string>;
  /** Apps this run has brought forward without asking. */
  raised: Set<string>;
  confirm?: {
    requestId: string;
    action: string;
    appId: string;
    appName: string;
    expiresAt: string;
    canSkipFutureAsk: boolean;
    settle(
      allow: boolean,
      actor?: "user" | "automatic",
      fromDesktop?: boolean,
      skipFutureAsk?: boolean,
    ): void;
  };
  resume: Set<() => void>;
  userActive: boolean;
  screenLocked: boolean;
  expiry?: ReturnType<typeof setTimeout>;
  lastState?: string;
}

type ComputerForeground = NonNullable<ComputerState["foreground"]>;

const clean = (value: string, max: number, fallback: string) =>
  value
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .trim()
    .slice(0, max) || fallback;

/**
 * Runtime protections: user pause, stop (button, shortcut, RPC), the foreground
 * lock with "Allow / Skip" and the idle / unlocked wait, the indicator mirror and the
 * `computer.state` events. Grants themselves are issued by `ComputerGrantService`.
 */
export class ComputerRuns {
  readonly map = new Map<string, ComputerRun>();
  /** Bots whose person is talking right now: a run that starts meanwhile is held as well. */
  private readonly talking = new Map<
    string,
    { since: number; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly doneBanners = new Map<
    string,
    { entry: ComputerGuardEntry; timer: ReturnType<typeof setTimeout> }
  >();
  readonly lock = new ForegroundLock(FOREGROUND_LEASE_MS, () => this.changedAll());
  readonly guard: ComputerGuardSync;

  constructor(
    private readonly local: ComputerContext,
    private readonly stopRun: (runId: string, actor: "user" | "shortcut") => Promise<void>,
  ) {
    this.guard = new ComputerGuardSync({
      host: () => local.deps.host.computerGuard,
      // The indicator is app chrome: it follows the interface language setting, not the
      // language the user happened to write this run's message in.
      snapshot: () => ({
        language: this.language(),
        entries: this.entries(),
        stopKey: new ComputerSettingsRepo(local.deps.db).get().stopKey,
      }),
      onAction: (action) => this.onAction(action),
      logger: local.deps.logger,
      shutdown: local.shutdown.signal,
    });
  }

  private language() {
    return resolvePersonaLanguage(
      new SettingsRepo(this.local.deps.db).get().language,
      Intl.DateTimeFormat().resolvedOptions().locale,
    );
  }

  ensure(context: ComputerRunContext): ComputerRun {
    let run = this.map.get(context.runId);
    if (!run) {
      run = {
        botId: context.botId,
        runId: context.runId,
        context,
        hadGrant: false,
        closed: false,
        stoppedByUser: false,
        stop: new AbortController(),
        paused: this.talking.has(context.botId),
        pausedByVoice: this.talking.has(context.botId),
        unclear: false,
        pausedBy: null,
        pausedAt: null,
        app: null,
        step: null,
        stepCount: 0,
        foreground: null,
        visibility: new Map(),
        skipAskApps: new Set(),
        raised: new Set(),
        resume: new Set(),
        userActive: false,
        screenLocked: false,
      };
      this.map.set(context.runId, run);
    }
    run.context = context;
    return run;
  }

  valid(run: ComputerRun | undefined): RunGrant | undefined {
    return run && !run.closed && run.grant && run.grant.expiresAt > Date.now()
      ? run.grant
      : undefined;
  }

  ofBot(botId: string): ComputerRun[] {
    return [...this.map.values()].filter((run) => run.botId === botId);
  }

  /** Waits while the user has paused this Bot from the indicator or the app. */
  async whilePaused(run: ComputerRun, signal: AbortSignal): Promise<void> {
    if (run.paused) run.context.executionClock?.pause("computer_paused");
    try {
      while (run.paused && !run.closed) {
        await new Promise<void>((resolve, reject) => {
          const done = () => {
            signal.removeEventListener("abort", abort);
            run.resume.delete(done);
            resolve();
          };
          const abort = () => {
            run.resume.delete(done);
            reject(signal.reason);
          };
          signal.throwIfAborted();
          signal.addEventListener("abort", abort, { once: true });
          run.resume.add(done);
        });
      }
    } finally {
      run.context.executionClock?.resume("computer_paused");
    }
  }

  /**
   * Whether a step may act, asked right before it does. Waits while the person is talking; then
   * "added": they said or typed something the model has not read, so the step is out of date;
   * "unclear": the wait ended without knowing what they said; "paused": they asked to wait.
   */
  async heard(
    run: ComputerRun,
    signal: AbortSignal,
  ): Promise<"added" | "unclear" | "paused" | undefined> {
    const talking = () => run.paused && run.pausedByVoice && !run.closed;
    if (talking())
      await forPerson(run.runId, async () => {
        while (talking()) await delay(TALK_POLL_MS, signal);
      });
    signal.throwIfAborted();
    const unclear = run.unclear;
    run.unclear = false;
    if (new ChatAdditionsRepo(this.local.deps.db).steering(run.runId)) return "added";
    if (run.paused) return "paused";
    return unclear ? "unclear" : undefined;
  }

  /**
   * Whether the person said something that could not be added to this task, and has neither added
   * anything since nor told it to go on. It may have been the correction of the very form that
   * goes out next.
   */
  missedWords(run: ComputerRun): boolean {
    if (
      run.missed !== undefined &&
      new ChatAdditionsRepo(this.local.deps.db).steeredSince(run.runId, run.missed)
    )
      this.wordsRead(run);
    return run.missed !== undefined;
  }

  private wordsRead(run: ComputerRun) {
    run.missed = undefined;
    if (!run.heldForWords) return;
    run.heldForWords = false;
    this.changed(run);
  }

  /** Whether this step has to wait for such words; then the person is shown why. */
  holdForWords(run: ComputerRun, outward: () => boolean): boolean {
    if (!this.missedWords(run) || !outward()) return false;
    run.heldForWords = true;
    this.changed(run);
    return true;
  }

  /** Notes that the person started or stopped talking; true when a stop came too late to trust. */
  private talk(botId: string, on: boolean): boolean {
    const now = this.talking.get(botId);
    clearTimeout(now?.timer);
    if (!on) {
      this.talking.delete(botId);
      return !!now && Date.now() - now.since >= TALK_UNCLEAR_MS;
    }
    const timer = setTimeout(() => this.pause(botId, false, "voice"), TALK_MAX_MS);
    timer.unref();
    this.talking.set(botId, { since: now?.since ?? Date.now(), timer });
    return false;
  }

  /** The person takes over: a list the run left open is not theirs to clear away. */
  private closeLists(run: ComputerRun): void {
    const { runId } = run.context;
    void this.local
      .computerHost(run.context)
      ?.call("host.computer.closeLists", { runId }, AbortSignal.timeout(3000))
      .catch(() => {});
  }

  pause(botId: string, paused: boolean, by?: "voice", said = false): void {
    const since = this.talking.get(botId)?.since ?? Date.now() - TALK_MAX_MS;
    const unclear = by === "voice" && this.talk(botId, paused);
    for (const run of this.ofBot(botId)) {
      if (!paused && !by) this.wordsRead(run);
      if (!paused && said) {
        run.missed = since;
        this.missedWords(run);
      }
      // Speech can start before the first step has its permission.
      if (by !== "voice" && !this.valid(run)) continue;
      if (unclear && run.pausedByVoice) run.unclear = true;
      // The end of an utterance releases only its own hold, never a pause the person asked for.
      if (!paused && by === "voice" && run.paused && !run.pausedByVoice) continue;
      // Talking does not turn an asked-for pause into a hold; asking for one does replace a hold.
      run.pausedByVoice = paused && by === "voice" && (!run.paused || run.pausedByVoice);
      run.paused = paused;
      // Being heard is not taking over: a cough must not close the list of the step that waits.
      if (paused && by !== "voice") this.closeLists(run);
      if (paused) run.pausedAt ??= Date.now();
      else if (!run.pausedBy) run.pausedAt = null;
      if (!paused) for (const resume of [...run.resume]) resume();
      this.changed(run);
    }
  }

  /** Whether a foreground step in the app would go ahead without asking the person. */
  mayForeground(context: ComputerRunContext, app: string): boolean {
    if (context.runWorkplace?.boundary.location?.target.startsWith("runner:")) return false;
    const run = this.map.get(context.runId);
    const grant = this.valid(run);
    if (!run || !grant?.apps.some((held) => sameAppId(held.id, app))) return false;
    return (
      !grant.row.foregroundAsk ||
      this.lock.holds(run.runId) ||
      run.skipAskApps.has(app.toLowerCase()) ||
      this.local.isYolo(context)
    );
  }

  /**
   * Foreground step: queue for the lock, ask when the grant says so (unless this run
   * already holds the lock from the previous step), then wait until the screen is unlocked and
   * the user has been idle for 3 seconds. Returns "skip" whenever any of that cannot happen.
   */
  async foreground(
    context: ComputerRunContext,
    step: {
      app: string;
      description: string;
      visibilityReason?: NonNullable<ComputerState["foreground"]>["visibilityReason"];
      /** The app only comes forward; nothing is sent to it. */
      raise?: true;
    },
    signal: AbortSignal,
  ): Promise<"allow" | "skip" | "timeout"> {
    if (context.runWorkplace?.boundary.location?.target.startsWith("runner:")) return "skip";
    const run = this.map.get(context.runId);
    const grant = this.valid(run);
    const host = this.local.computerHost(context);
    // The grant holds resolved app IDs (com.apple.finder) while a tool call may still name the
    // app as the model wrote it (Finder); matching only IDs skipped every foreground step of
    // such a call without ever showing the card.
    const app = grant?.apps.find(
      (held) => sameAppId(held.id, step.app) || sameAppId(held.name, step.app),
    );
    if (!run || !grant || !host || !app) {
      this.local.deps.logger.warn(
        `computer foreground skipped run=${context.runId} reason=${!run ? "no_run" : !grant ? "no_grant" : !host ? "no_host" : "app_not_in_grant"}`,
      );
      return "skip";
    }
    const action = clean(step.description, 200, "foreground step");
    await this.whilePaused(run, signal);
    const held = this.lock.holds(run.runId);
    const request: ComputerForeground = {
      requestId: randomUUID(),
      app,
      action,
      status: "queued",
      ...(step.visibilityReason ? { visibilityReason: step.visibilityReason } : {}),
    };
    run.foreground = request;
    run.step = action;
    this.changed(run);
    const finish = <T extends "skip" | "timeout">(outcome: T) => {
      run.foreground = null;
      this.lock.release(run.runId);
      this.changed(run);
      return outcome;
    };
    try {
      await this.lock.acquire(run.runId, signal);
      // Confirmation/idle waits can outlast the between-step lease without certifying drain.
      this.lock.pin(run.runId);
      let confirmedOnDesktop = false;
      const appSkipped = !step.visibilityReason && run.skipAskApps.has(app.id.toLowerCase());
      if (
        step.visibilityReason ||
        (grant.row.foregroundAsk &&
          !held &&
          !appSkipped &&
          !(step.raise && this.raisesUnasked(run, context, app)))
      ) {
        if (!step.visibilityReason && this.local.isYolo(context)) {
          if (!(await this.allowForegroundYolo(run, signal))) {
            return finish("skip");
          }
          this.auditForegroundYolo(run);
        } else {
          request.status = "asking";
          const confirmed = await this.confirm(
            run,
            request.requestId,
            action,
            app,
            !step.visibilityReason,
            signal,
          );
          if (!confirmed.allow) {
            return finish(confirmed.timedOut ? "timeout" : "skip");
          }
          confirmedOnDesktop = confirmed.fromDesktop;
        }
      }
      if (!(await this.waitForUser(run, grant, request, signal, confirmedOnDesktop))) {
        return finish("skip");
      }
      request.status = "running";
      run.app = app;
      run.stepCount++;
      this.changed(run);
      return "allow";
    } catch (error) {
      finish("skip");
      if (signal.aborted) throw error;
      this.local.deps.logger.warn(`computer foreground wait failed run=${run.runId}`);
      return "skip";
    }
  }

  /** Once for each app, and only in a task the person gave the Bot themselves. */
  private raisesUnasked(run: ComputerRun, context: ComputerRunContext, app: ComputerApp): boolean {
    const id = app.id.toLowerCase();
    if (RAISE_NEEDS_OK || run.raised.has(id)) return false;
    // The run's own context and the one of this call: an approval can be delegated for one call.
    if ([run.context, context].some((each) => raiseAlwaysAsks(each))) return false;
    if (this.local.startedByOthers(context)) return false;
    run.raised.add(id);
    return true;
  }

  foregroundResolve(
    requestId: string,
    allow: boolean,
    fromDesktop = true,
    skipFutureAsk = false,
  ): void {
    const run = [...this.map.values()].find((item) => item.confirm?.requestId === requestId);
    if (!run?.confirm) throw new RpcError(-32602, "computer_foreground_unavailable");
    run.confirm.settle(allow, "user", fromDesktop, skipFutureAsk);
  }

  /** A mode switch releases only this conversation's application confirmation, never OS consent. */
  async releaseForYolo(): Promise<void> {
    for (const run of this.map.values()) {
      if (!run.confirm || run.foreground?.visibilityReason || !this.local.isYolo(run.context))
        continue;
      const request = run.confirm;
      const allowed = await this.allowForegroundYolo(run, run.context.signal);
      if (run.confirm === request && this.local.isYolo(run.context))
        request.settle(allowed, "automatic");
    }
  }

  private async allowForegroundYolo(run: ComputerRun, signal: AbortSignal): Promise<boolean> {
    const app = run.foreground?.app.id;
    const grant = this.valid(run);
    if (!app || !grant || !coversApps(grant, [app])) return false;
    const result = await evaluateComputerCall(
      this.local,
      run.context,
      { tool: "foreground", apps: [app], coordinates: false, always: [] },
      signal,
    );
    return (
      !run.closed &&
      this.valid(run) === grant &&
      this.local.isYolo(run.context) &&
      result.decision !== "deny" &&
      !new AppBlocklistRepo(this.local.deps.db).blockedAmong([app]).size
    );
  }

  private auditForegroundYolo(run: ComputerRun) {
    this.local.approvals.audit.append({
      botId: run.botId,
      runId: run.runId,
      kind: "approval.resolved",
      summary: "Foreground step allowed by YOLO / YOLO 自动允许前台步骤",
      detail: {
        category: "computer",
        decision: "allow",
        actor: "automatic",
        reasonCode: "yolo",
        source: run.context.routineSource ?? "chat",
      },
    });
  }

  private waitBudget(run: ComputerRun) {
    return run.context.routineRunId ? (run.context.routineApprovalWaitMs ?? 86_400_000) : 600_000;
  }

  private confirm(
    run: ComputerRun,
    requestId: string,
    action: string,
    app: ComputerApp,
    canSkipFutureAsk: boolean,
    signal: AbortSignal,
  ): Promise<{ allow: boolean; fromDesktop: boolean; timedOut: boolean }> {
    run.context.executionClock?.pause("computer_foreground");
    const budget = this.waitBudget(run);
    const expiresAt = new Date(Date.now() + budget).toISOString();
    if (run.foreground) run.foreground.expiresAt = expiresAt;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        run.context.executionClock?.resume("computer_foreground");
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        run.confirm = undefined;
        this.changed(run);
      };
      const settle = (
        allow: boolean,
        actor: "user" | "automatic" = "user",
        fromDesktop = false,
        skipFutureAsk = false,
      ) => {
        if (allow && skipFutureAsk && canSkipFutureAsk && actor === "user") {
          run.skipAskApps.add(app.id.toLowerCase());
        }
        cleanup();
        this.local.approvals.audit.append({
          botId: run.botId,
          runId: run.runId,
          kind: "approval.resolved",
          summary: `Foreground step ${allow ? "allowed" : "skipped"} / 前台步骤${allow ? "已允许" : "已跳过"}`,
          detail: {
            category: "computer",
            decision: allow ? "allow" : "deny",
            actor,
            reasonCode:
              actor === "automatic" && allow && this.local.isYolo(run.context)
                ? "yolo"
                : (run.foreground?.visibilityReason ?? "computer_foreground"),
            ...(allow && skipFutureAsk && canSkipFutureAsk ? { remembered: true } : {}),
            ...(run.foreground?.visibilityReason
              ? { target: auditText(run.foreground.app.id, this.local.deps.redactor) }
              : {}),
            source: run.context.routineSource ?? "chat",
          },
        });
        resolve({ allow, fromDesktop, timedOut: !allow && actor === "automatic" });
      };
      const abort = () => {
        cleanup();
        reject(signal.reason);
      };
      // Unanswered like an approval card: 10 minutes in chat, the routine's wait otherwise.
      const timer = setTimeout(() => settle(false, "automatic"), budget);
      signal.addEventListener("abort", abort, { once: true });
      run.confirm = {
        requestId,
        action,
        appId: app.id,
        appName: clean(app.name, 200, app.id),
        expiresAt,
        canSkipFutureAsk,
        settle,
      };
      this.changed(run);
    });
  }

  private async waitForUser(
    run: ComputerRun,
    grant: RunGrant,
    request: ComputerForeground,
    signal: AbortSignal,
    /** Clicking Allow inside desktop Pi Bot resets the HID idle clock; do not mistake it for user input in the target app. */
    skipIdleWait = false,
  ): Promise<boolean> {
    run.context.executionClock?.pause("computer_user_activity");
    try {
      const host = this.local.computerHost(run.context);
      const deadline = Date.now() + this.waitBudget(run);
      while (host && !run.closed && this.valid(run) === grant && Date.now() < deadline) {
        await this.whilePaused(run, signal);
        const activity = await host.call(
          "host.computer.userActivity",
          { token: grant.token },
          AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        );
        if (!activity.ok) return false;
        run.screenLocked = activity.locked;
        run.userActive = !skipIdleWait && activity.idleSeconds < IDLE_SECONDS;
        // Injected input into a locked screen lands in the login window's password field.
        run.pausedBy = activity.locked ? "locked" : run.userActive ? "activity" : null;
        if (run.paused || run.pausedBy) run.pausedAt ??= Date.now();
        else run.pausedAt = null;
        request.status = activity.locked
          ? "waiting_unlock"
          : run.userActive
            ? "waiting_idle"
            : request.status;
        this.changed(run);
        if (!run.pausedBy) return true;
        await delay(ACTIVITY_POLL_MS, signal);
      }
      return false;
    } finally {
      run.context.executionClock?.resume("computer_user_activity");
    }
  }

  private onAction(action: ComputerGuardAction) {
    if (action.kind === "foreground") {
      try {
        this.foregroundResolve(action.requestId, action.allow, true, action.skipFutureAsk === true);
      } catch {
        // The step was already answered, skipped or stopped; a late click has nothing to do.
      }
      return;
    }
    const botIds =
      action.kind === "stopAll"
        ? [...new Set([...this.map.values()].map((run) => run.botId))]
        : [action.botId];
    for (const botId of botIds) {
      if (action.kind === "pause" || action.kind === "resume")
        this.pause(botId, action.kind === "pause");
      else
        for (const run of this.ofBot(botId))
          void this.stopRun(run.runId, action.kind === "stopAll" ? "shortcut" : "user").catch(() =>
            this.local.deps.logger.warn(`computer stop failed run=${run.runId}`),
          );
    }
  }

  state(run: ComputerRun, final = false): ComputerState {
    const grant = final ? undefined : this.valid(run);
    const foreground =
      run.foreground && (run.foreground.status !== "running" || this.lock.holds(run.runId))
        ? {
            ...run.foreground,
            ...(run.foreground.status === "queued" && this.lock.position(run.runId)
              ? { queuePosition: this.lock.position(run.runId) }
              : {}),
          }
        : null;
    return {
      botId: run.botId,
      runId: run.runId,
      state: final
        ? run.stoppedByUser
          ? "stopped"
          : "idle"
        : !grant
          ? "idle"
          : run.paused || run.pausedBy
            ? "paused"
            : this.lock.holds(run.runId)
              ? "foreground"
              : "background",
      app: run.app,
      pausedBy: run.paused ? (run.pausedByVoice ? "voice" : "user") : run.pausedBy,
      foreground: final ? null : foreground,
      userActive: run.userActive,
      screenLocked: run.screenLocked,
      stepCount: run.stepCount,
      grant: grant?.row ?? null,
    };
  }

  /** Emits `computer.state` when the run's view changed and refreshes the indicator. */
  changed(run: ComputerRun, final = false): void {
    const state = this.state(run, final);
    const key = JSON.stringify(state);
    if (key !== run.lastState) {
      run.lastState = key;
      this.local.deps.peer.emit("computer.state", state);
    }
    this.guard.changed();
  }

  private changedAll() {
    for (const run of this.map.values()) this.changed(run);
    this.guard.changed();
  }

  private navigationOf(run: ComputerRun): ComputerGuardEntry["target"] {
    const conversationId = run.context.conversationId;
    if (!conversationId) return { view: "new-chat", botId: run.botId };
    const conversation = new ConversationsRepo(this.local.deps.db).get(conversationId);
    if (conversation?.groupId) {
      return conversation.kind === "thread"
        ? { view: "group", groupId: conversation.groupId, threadId: conversation.id }
        : { view: "group", groupId: conversation.groupId };
    }
    return { botId: run.botId, tab: "topics", conversationId };
  }

  private entries(): ComputerGuardEntry[] {
    const bots = new BotsRepo(this.local.deps.db);
    const active = [...this.map.values()]
      .filter(
        (run) =>
          this.valid(run) &&
          !run.context.runWorkplace?.boundary.location?.target.startsWith("runner:"),
      )
      .slice(0, 20)
      .map((run): ComputerGuardEntry => {
        const grant = this.valid(run) as RunGrant;
        const bot = bots.get(run.botId);
        const waiting = !!run.foreground && run.foreground.status !== "running";
        const activeApp = run.app ? clean(run.app.name, 200, run.app.id) : undefined;
        const grantApps = grant.apps.map((app) => clean(app.name, 200, app.id));
        const apps = activeApp
          ? [activeApp, ...grantApps.filter((name) => name !== activeApp)]
          : grantApps;
        const paused = run.paused || !!run.pausedBy;
        return {
          botId: run.botId,
          runId: run.runId,
          botName: clean(bot?.name ?? "", 80, "Bot"),
          ...colorOf(bot?.avatarColor),
          ...(bot
            ? {
                avatar: {
                  shape: bot.avatarShape,
                  color: bot.avatarColor,
                  eyes: bot.avatarEyes,
                  image: bot.avatarImage ?? null,
                },
              }
            : {}),
          apps,
          mode: paused
            ? "paused"
            : waiting
              ? "waiting"
              : this.lock.holds(run.runId)
                ? "foreground"
                : "background",
          pausedBy: run.paused ? (run.pausedByVoice ? "voice" : "user") : run.pausedBy,
          ...(run.heldForWords ? { unread: true as const } : {}),
          ...(paused && run.pausedAt ? { pausedAt: run.pausedAt } : {}),
          step: run.step,
          stepCount: run.stepCount,
          ...(run.plan ? { plan: run.plan } : {}),
          target: this.navigationOf(run),
          confirm: run.confirm
            ? {
                requestId: run.confirm.requestId,
                action: run.confirm.action,
                appName: run.confirm.appName,
                expiresAt: run.confirm.expiresAt,
                canSkipFutureAsk: run.confirm.canSkipFutureAsk,
                ...(run.foreground?.visibilityReason
                  ? {
                      visibilityReason: run.foreground.visibilityReason,
                      windowApp: run.foreground.app.name,
                    }
                  : {}),
              }
            : null,
        };
      });
    const activeBots = new Set(active.map((entry) => entry.botId));
    const done = [...this.doneBanners.values()]
      .map((item) => item.entry)
      .filter((entry) => !activeBots.has(entry.botId));
    return [...active, ...done].slice(0, 20);
  }

  /** Marks a run as actively stopped by the user so its final state renders the stopped notice. */
  markStopped(runId: string): void {
    const run = this.map.get(runId);
    if (!run) return;
    run.stoppedByUser = true;
    run.stop.abort();
  }

  /** For a card the run waits on: stopping the computer ends the wait as well. */
  untilStopped(runId: string, signal: AbortSignal): AbortSignal {
    const run = this.map.get(runId);
    return run ? AbortSignal.any([signal, run.stop.signal]) : signal;
  }

  getVisibility(
    runId: string,
    appId: string,
    windowId?: string,
  ): VisibilityRecoveryState | undefined {
    const run = this.map.get(runId);
    if (!run) return undefined;
    const appKey = appId.toLowerCase();
    if (windowId)
      return run.visibility.get(`${appKey}\u0000${windowId}`) ?? run.visibility.get(appKey);
    const direct = run.visibility.get(appKey);
    if (direct) return direct;
    const prefix = `${appKey}\u0000`;
    for (const [key, value] of run.visibility) {
      if (key.startsWith(prefix)) return value;
    }
    return undefined;
  }

  setVisibility(
    runId: string,
    appId: string,
    windowId: string | undefined,
    entry: VisibilityRecoveryState,
  ): void {
    const run = this.map.get(runId);
    if (!run) return;
    const appKey = appId.toLowerCase();
    run.visibility.set(appKey, entry);
    if (windowId) run.visibility.set(`${appKey}\u0000${windowId}`, entry);
  }

  clearVisibility(runId: string, appId: string): void {
    const run = this.map.get(runId);
    if (!run) return;
    const appKey = appId.toLowerCase();
    const prefix = `${appKey}\u0000`;
    for (const key of [...run.visibility.keys()]) {
      if (key === appKey || key.startsWith(prefix)) run.visibility.delete(key);
    }
  }

  /** Revoke local authority immediately, retaining the physical lock until certified drain. */
  close(run: ComputerRun): void {
    if (run.closed) return;
    if (
      !run.stoppedByUser &&
      run.hadGrant &&
      run.stepCount > 0 &&
      !run.context.runWorkplace?.boundary.location?.target.startsWith("runner:")
    ) {
      const bot = new BotsRepo(this.local.deps.db).get(run.botId);
      const appName = run.app
        ? clean(run.app.name, 200, run.app.id)
        : (run.grant?.apps[0]?.name ?? "App");
      const existing = this.doneBanners.get(run.botId);
      if (existing) clearTimeout(existing.timer);
      const entry: ComputerGuardEntry = {
        botId: run.botId,
        runId: run.runId,
        botName: clean(bot?.name ?? "", 80, "Bot"),
        ...colorOf(bot?.avatarColor),
        ...(bot
          ? {
              avatar: {
                shape: bot.avatarShape,
                color: bot.avatarColor,
                eyes: bot.avatarEyes,
                image: bot.avatarImage ?? null,
              },
            }
          : {}),
        apps: [clean(appName, 200, "App")],
        mode: "done",
        pausedBy: null,
        step: null,
        stepCount: run.stepCount,
        target: this.navigationOf(run),
        confirm: null,
      };
      const timer = setTimeout(() => {
        if (this.doneBanners.get(run.botId)?.entry === entry) {
          this.doneBanners.delete(run.botId);
          this.guard.changed();
        }
      }, DONE_BANNER_MS);
      timer.unref?.();
      this.doneBanners.set(run.botId, { entry, timer });
    }
    run.closed = true;
    clearTimeout(run.expiry);
    this.lock.pin(run.runId);
    run.confirm?.settle(false, "automatic");
    for (const resume of [...run.resume]) resume();
    this.changed(run, true);
  }

  drained(runId: string): void {
    const run = this.map.get(runId);
    if (!run?.closed) return;
    this.map.delete(runId);
    this.lock.release(runId);
    this.changed(run, true);
  }

  dispose(): void {
    this.guard.dispose();
    this.lock.dispose();
    for (const item of this.doneBanners.values()) clearTimeout(item.timer);
    this.doneBanners.clear();
    for (const run of this.map.values()) clearTimeout(run.expiry);
  }
}

/** The indicator's dot matches the Bot's avatar colour (a plain colour name only). */
function colorOf(color: string | undefined) {
  return color && /^[a-z]{1,20}$/.test(color) ? { botColor: color } : {};
}
