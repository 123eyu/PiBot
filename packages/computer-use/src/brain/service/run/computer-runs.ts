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
  RunsRepo,
  SettingsRepo,
} from "@pibot/storage";

import type { ComputerContext } from "../../context.ts";
import { delay, ForegroundLock, INPUT_STUCK } from "../grants/computer-foreground.ts";
import { evaluateComputerCall } from "../grants/computer-grants-checks.ts";
import { coversApps, type RunGrant } from "../grants/computer-grants-issue.ts";
import { ComputerGuardSync } from "../grants/computer-guard-sync.ts";
import { outward } from "./plan-outward.ts";
import { forPerson } from "./time-limit.ts";

// A foreground step may last one driver call (15 s budget) before another Bot gets its turn.
const FOREGROUND_LEASE_MS = 20_000;
/**
 * Whether showing an app the person asked to see, with no input to it, needs the same OK as a
 * foreground step. Without it, `raisesUnasked` says for which runs and how often. Someone who says
 * "open Notes" to the Bot has asked for just that, so there it needs none.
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

type HeldTask = Pick<ComputerRunContext, "botId" | "runId" | "conversationId">;

/**
 * What a step outside the computer tools does: "ordinary" can be taken back and reaches nobody;
 * a press is judged by what the control is called (`wrote`: the Bot has filled something in there).
 */
export type SpeechStep =
  | "ordinary"
  | "outward"
  | { press: { role: string; name?: string }; wrote: boolean };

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
  /** That stop ends the whole task, not only its use of the computer. */
  taskStopped?: true;
  /** Aborted together with it. */
  stop: AbortController;
  paused: boolean;
  /** The pause came from the person starting to talk (conversation mode), not a button. */
  pausedByVoice: boolean;
  /** The last hold for speech ended without knowing what was said; the next step says so. */
  unclear: boolean;
  /** When the person said something that this task was not given (`missedWords`). */
  missed?: number;
  /** When they made a sound that is hardly ever a "stop" (`murmured`). */
  murmur?: number;
  /**
   * While "open X" is carried out as a fixed command, without the model: when it was sent. What the
   * person says after it can take it back ("no, the calculator").
   */
  fixedSince?: number;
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
  /** The app the person has just told it aloud to open, while that one step runs. */
  toldToShow?: string;
  /** The app a spoken fixed key is for: it goes out only while that app is in front. */
  onlyInFront?: string;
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
  /** When the person last said something to each Bot that no task was given. */
  private readonly lastMissed = new Map<string, number>();
  /** Bots whose person is talking right now: a run that starts meanwhile is held as well. */
  private readonly talking = new Map<
    string,
    { since: number; timer: ReturnType<typeof setTimeout>; id?: string; lost: boolean }
  >();
  // Only a later correction can settle speech that never made it to the model.
  private readonly lostThrough = new Map<string, number>();
  /** When the last words to a Bot began that were meant for its task, however they arrived. */
  private readonly spokenTo = new Map<string, number>();
  private readonly murmurs = new Map<string, number>();
  /** The tasks told to go on since such a sound. */
  private readonly murmursPassed = new Map<string, string>();
  /**
   * Tasks that wait for such words with a step in the browser, a command or a file. They may have
   * nothing of the computer, and the person has to see all the same that they wait, and let them
   * go on or stop.
   */
  private readonly heldTasks = new Map<string, HeldTask>();
  /** Tasks told to go on after such words, each with the Bot they were said to. */
  private readonly letGo = new Map<string, string>();
  /** The tasks the person told by word to pause: nothing of them that changes something goes on. */
  private readonly still = new Map<string, symbol>();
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
        paused: this.talking.has(context.botId) || this.still.has(this.asked(context).runId),
        pausedByVoice:
          this.talking.has(context.botId) && !this.still.has(this.asked(context).runId),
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
        missed: this.lost(this.asked(context)),
        murmur: this.lost(this.asked(context), this.murmurs),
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
    return this.heardNow(run);
  }

  /** A private window match has just come back. Check intervening words without waiting. */
  heardNow(run: ComputerRun): "added" | "unclear" | "paused" | undefined {
    const unclear = run.unclear;
    run.unclear = false;
    // Said to the task that started this one, it is about its steps too.
    if (new ChatAdditionsRepo(this.local.deps.db).steering(this.asked(run).runId)) return "added";
    if (run.paused) return "paused";
    return unclear ? "unclear" : undefined;
  }

  /** The same for a step that is not about the computer, of a run that may have none of it. */
  async afterSpeech(context: ComputerRunContext, signal: AbortSignal, step?: SpeechStep) {
    const held = await this.stepAfterSpeech(context, signal, step);
    if (held === "missed") {
      this.heldTasks.set(context.runId, context);
      this.guard.changed();
    } else if (!this.unread(context) && !this.still.has(this.asked(context).runId))
      this.forgetHeld(({ runId }) => runId === context.runId);
    return held;
  }

  /** Words, or a mere sound, that this task still waits about: other steps of it may go on. */
  private unread(context: Pick<ComputerRunContext, "botId" | "runId">) {
    const task = this.asked(context);
    return this.lost(task) !== undefined || this.lost(task, this.murmurs) !== undefined;
  }

  /** An opening held before the task has any app: it has no row of its own yet. */
  heldOpening(context: ComputerRunContext) {
    this.heldTasks.set(context.runId, context);
    this.guard.changed();
  }

  // An explicit dispatch pause also blocks the SDK's next output, tool call and completion.
  // A momentary microphone hold must never stall model output in unrelated conversations.
  private readonly heldStreams = new Set<string>();

  // Text-only work has no computer grant or foreground app, but it can still be
  // held by the user. Publish it on the existing per-run status stream.
  private heldState(botId: string, runId: string, paused: boolean): ComputerState {
    return {
      botId,
      runId,
      state: paused ? "paused" : "idle",
      pausedBy: paused ? "user" : null,
      app: null,
      foreground: null,
      userActive: false,
      screenLocked: false,
      stepCount: 0,
      grant: null,
    };
  }
  dispatchHolds() {
    return [...this.heldTasks.values()]
      .filter((t) => this.heldStreams.has(t.runId) && !this.map.get(t.runId)?.grant)
      .map((t) => this.heldState(t.botId, t.runId, true));
  }
  private endDispatchHold(runId: string) {
    if (!this.heldStreams.delete(runId)) return;
    const task = this.heldTasks.get(runId);
    if (task && !this.map.get(runId)?.grant)
      this.local.deps.peer.emit("computer.state", this.heldState(task.botId, runId, false));
  }
  waitForDispatch(runId: string, signal: AbortSignal) {
    if (!this.heldStreams.has(runId)) return;
    return forPerson(runId, async () => {
      while (this.heldStreams.has(runId)) {
        signal.throwIfAborted();
        await delay(TALK_POLL_MS, signal);
      }
      signal.throwIfAborted();
    });
  }

  taskHold(botId: string, runId: string, action?: "pause" | "resume") {
    // pause() normally follows automatic work back to its parent. A receipt must never do so.
    if (this.taskOf(botId, runId)?.runId !== runId) return undefined;
    if (action === "pause") {
      this.heldStreams.add(runId);
      this.standStill(botId, runId);
    }
    if (action === "pause" || (action === "resume" && this.still.has(runId)))
      this.pause(botId, action === "pause", undefined, false, runId);
    if (action === "pause" && !this.map.get(runId)?.grant)
      this.local.deps.peer.emit("computer.state", this.heldState(botId, runId, true));
    return this.still.get(runId) ?? null;
  }

  standStill(botId: string, runId: string) {
    const task = this.taskOf(botId, runId);
    if (!task) return;
    this.still.set(task.runId, Symbol());
    // Shown at once, with its "Continue"; a task that uses the computer has a row of its own.
    const run = new RunsRepo(this.local.deps.db).get(task.runId);
    if (run && !run.groupId)
      this.heldTasks.set(task.runId, { ...task, conversationId: run.conversationId });
    this.guard.changed();
  }

  private readonly speechStarts = new Map<string, number>();

  speechRevision(context: Pick<ComputerRunContext, "botId" | "runId">): number {
    const owner = this.asked(context).botId;
    return (this.speechStarts.get(owner) ?? 0) + (this.speechStarts.get(context.botId) ?? 0);
  }

  /** Whether a step of this task may not go out now; asked where nothing can wait any more. */
  waitsForWords(context: Pick<ComputerRunContext, "botId" | "runId">): boolean {
    return this.speaking(context) || this.unread(context);
  }

  /**
   * The same for what the person clicks themselves. Words lost before the click don't count: they
   * have looked at the card since, and a task that has ended could never settle them.
   */
  speaking(context: Pick<ComputerRunContext, "botId" | "runId">): boolean {
    const task = this.asked(context);
    return (
      this.talking.has(context.botId) || this.talking.has(task.botId) || this.still.has(task.runId)
    );
  }

  /** The run has ended. */
  ended(runId: string): void {
    this.endDispatchHold(runId);
    this.still.delete(runId);
    this.letGo.delete(runId);
    this.murmursPassed.delete(runId);
    this.forgetHeld((context) => context.runId === runId);
  }

  private forgetHeld(which: (context: HeldTask) => boolean): void {
    let any = false;
    for (const [runId, context] of this.heldTasks)
      if (which(context)) any = this.heldTasks.delete(runId) || any;
    if (any) this.guard.changed();
  }

  private async stepAfterSpeech(
    context: ComputerRunContext,
    signal: AbortSignal,
    step: SpeechStep = "outward",
  ): Promise<"added" | "unclear" | "missed" | undefined> {
    if (this.still.size && this.still.has(this.asked(context).runId)) {
      const task = this.asked(context).runId;
      context.executionClock?.pause("computer_paused");
      try {
        await forPerson(context.runId, async () => {
          while (this.still.has(task)) await delay(TALK_POLL_MS, signal);
        });
      } finally {
        context.executionClock?.resume("computer_paused");
      }
      signal.throwIfAborted();
      if (new ChatAdditionsRepo(this.local.deps.db).steering(task)) return "added";
    }
    if (!this.talking.size && !this.spokenTo.size && !this.murmurs.size) return undefined;
    const { botId, runId } = this.asked(context);
    const since = this.talking.get(botId)?.since;
    if (since !== undefined)
      await forPerson(runId, async () => {
        while (this.talking.has(botId)) await delay(TALK_POLL_MS, signal);
      });
    signal.throwIfAborted();
    // What they have just said may have been "pause".
    if (this.still.has(runId)) return this.stepAfterSpeech(context, signal, step);
    if (since === undefined && !this.spokenTo.has(botId) && !this.murmurs.has(botId))
      return undefined;
    if (new ChatAdditionsRepo(this.local.deps.db).steering(runId)) return "added";
    if (since !== undefined && Date.now() - since >= TALK_UNCLEAR_MS) return "unclear";
    if (this.lost({ botId, runId }) !== undefined) return "missed";
    const outside =
      step === "outward" ||
      (step !== "ordinary" &&
        outward({
          appId: "",
          web: true,
          wrote: step.wrote,
          step: { kind: "press", ...step.press },
        }));
    return outside && this.lost({ botId, runId }, this.murmurs) !== undefined
      ? "missed"
      : undefined;
  }

  /** The run the person gave the task to: what they say is also about the runs it has started. */
  private asked({ botId, runId }: Pick<ComputerRunContext, "botId" | "runId">) {
    const runs = new RunsRepo(this.local.deps.db);
    let run = runs.get(runId);
    for (let depth = 0; run?.automatic && run.parentRunId && depth < 64; depth++) {
      const parent = runs.get(run.parentRunId);
      if (!parent) break;
      run = parent;
    }
    return run ? { botId: run.botId, runId: run.id } : { botId, runId };
  }

  /** When words began that this run was not given and that nothing has been added to it since. */
  private lost(
    { botId, runId }: Pick<ComputerRunContext, "botId" | "runId">,
    said = this.spokenTo,
  ): number | undefined {
    const spoken = said.get(botId);
    const passed = said === this.murmurs ? this.murmursPassed : this.letGo;
    if (spoken === undefined || passed.has(runId)) return undefined;
    const { db } = this.local.deps;
    if (new ChatAdditionsRepo(db).steeredSince(runId, spoken, this.lostThrough.get(botId)))
      return undefined;
    // A run that began after those words was started by them, or has nothing to do with them; nor
    // has a routine's.
    const run = new RunsRepo(db).get(runId);
    return run && !run.automatic && Date.parse(run.createdAt) <= spoken ? spoken : undefined;
  }

  /** A routine's run: words in a chat are not for it. */
  routine(runId: string): boolean {
    const run = new RunsRepo(this.local.deps.db).get(this.asked({ botId: "", runId }).runId);
    return run?.automatic === true;
  }

  /**
   * Whether the person said something that could not be added to this task, and has neither added
   * anything since nor told it to go on. It may have been a stop, or the correction of the very
   * step that comes next.
   */
  missedWords(run: ComputerRun): boolean {
    if (run.missed !== undefined && this.corrected(run, run.missed)) this.wordsRead(run);
    return run.missed !== undefined;
  }

  private corrected(run: ComputerRun, since: number) {
    const task = this.asked(run);
    return new ChatAdditionsRepo(this.local.deps.db).steeredSince(
      task.runId,
      since,
      this.lostThrough.get(task.botId),
    );
  }

  /** Whether they made a sound like "um" that may have been a "stop", and nothing since. */
  private murmured(run: ComputerRun): boolean {
    if (run.murmur !== undefined && this.corrected(run, run.murmur)) this.wordsRead(run);
    return run.murmur !== undefined;
  }

  /** `heard`, and for a fixed command also words that wait as a message of their own. */
  async lateWords(run: ComputerRun, signal: AbortSignal) {
    return (
      (await this.heard(run, signal)) ?? (this.saidSince(run) ? ("elsewhere" as const) : undefined)
    );
  }

  /**
   * Whether words that no task was given began after the fixed command `run` carries out. Its own
   * words can still be ending when it starts, and others can end before it was known here.
   */
  saidSince(run: ComputerRun): boolean {
    return run.fixedSince !== undefined && (this.lastMissed.get(run.botId) ?? 0) >= run.fixedSince;
  }

  private wordsRead(run: ComputerRun) {
    run.missed = undefined;
    run.murmur = undefined;
    if (!this.still.has(this.asked(run).runId)) this.forgetHeld(({ runId }) => runId === run.runId);
    if (!run.heldForWords) return;
    run.heldForWords = false;
    this.changed(run);
  }

  /**
   * Whether this step has to wait for such words; then the person is shown why. `goesOut`: whether
   * it reaches outside or cannot be undone, which is all that waits after a mere sound.
   */
  holdForWords(run: ComputerRun, waits: () => boolean, goesOut: () => boolean): boolean {
    if (!(this.missedWords(run) ? waits() : this.murmured(run) && goesOut())) return false;
    run.heldForWords = true;
    this.changed(run);
    return true;
  }

  /** Notes that the person started or stopped talking; true when a stop came too late to trust. */
  private talk(botId: string, on: boolean, id?: string): boolean {
    const now = this.talking.get(botId);
    clearTimeout(now?.timer);
    if (!on) {
      this.talking.delete(botId);
      return !!now && Date.now() - now.since >= TALK_UNCLEAR_MS;
    }
    // The window is gone or has lost its connection: what they said is not known, so the steps wait
    // for the person as after any other words that were lost.
    const timer = setTimeout(
      () => this.pause(botId, false, "voice", true, undefined, id, true),
      TALK_MAX_MS,
    );
    timer.unref();
    if (!now) this.speechStarts.set(botId, (this.speechStarts.get(botId) ?? 0) + 1);
    this.talking.set(botId, {
      since: now?.since ?? Date.now(),
      timer,
      ...(id ? { id } : {}),
      lost: !!now && (now.lost || now.id !== id),
    });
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

  /** The task that a run belongs to; undefined once that run is over or if it is another Bot's. */
  private taskOf(botId: string, runId: string) {
    const run = new RunsRepo(this.local.deps.db).get(runId);
    return run && !run.finishedAt && run.botId === botId ? this.asked({ botId, runId }) : undefined;
  }

  /** The one task of this Bot that waits; undefined for none and for several. */
  private onlyWaiting(botId: string) {
    const waiting = [
      ...this.ofBot(botId).filter((run) => run.paused || run.heldForWords || this.missedWords(run)),
      ...[...this.heldTasks.values()].filter((context) => context.botId === botId),
    ];
    const tasks = new Map(waiting.map((run) => this.asked(run)).map((task) => [task.runId, task]));
    return tasks.size === 1 ? [...tasks.values()][0] : undefined;
  }

  /**
   * By voice it is about the Bot: the person is talking to it, whatever it is doing. Without it,
   * "Pause" and "Continue" by word or by click are about one task, the one of `runId`: letting
   * another chat's step go could send what the person has just wanted to stop. Whoever names no
   * run pauses all of them, and lets one go on only if no other one waits.
   */
  pause(
    botId: string,
    paused: boolean,
    by?: "voice",
    said: boolean | "unsure" = false,
    runId?: string,
    holdId?: string,
    lost = false,
  ): void {
    const speech = this.talking.get(botId);
    if (by && !paused) {
      if (speech?.id !== holdId) return;
      if (speech?.lost) lost = true;
      if (lost || said === "unsure") {
        this.lostThrough.set(botId, new ChatAdditionsRepo(this.local.deps.db).lastRow());
        if (lost) said = true;
      }
    }
    const task = runId !== undefined ? this.taskOf(botId, runId) : this.onlyWaiting(botId);
    if (!by && task === undefined && (runId !== undefined || !paused)) return;
    const only = by || (paused && runId === undefined) ? undefined : task;
    const unsure = said === "unsure";
    const words = unsure ? this.murmurs : this.spokenTo;
    // Said again after a lost connection, it is about the same words: not about older ones, which
    // a task begun since would have nothing to do with.
    const since = lost
      ? Date.now()
      : (speech?.since ?? Math.max(Date.now() - TALK_MAX_MS, words.get(botId) ?? 0));
    const unclear = by === "voice" && this.talk(botId, paused, holdId);
    if (!paused && said) words.set(botId, since);
    if (!paused && said)
      for (const [id, bot] of unsure ? this.murmursPassed : this.letGo)
        if (bot === botId) (unsure ? this.murmursPassed : this.letGo).delete(id);
    // "Continue", by word or by click: the task may act again.
    if (!paused && only) {
      this.letGo.set(only.runId, only.botId);
      this.murmursPassed.set(only.runId, only.botId);
      this.endDispatchHold(only.runId);
      this.still.delete(only.runId);
      this.forgetHeld((context) => this.asked(context).runId === only.runId);
    }
    if (!paused && said && !unsure) this.lastMissed.set(botId, since);
    const runs = only
      ? [...this.map.values()].filter((run) => this.asked(run).runId === only.runId)
      : this.ofBot(botId);
    for (const run of runs) {
      if (!paused && !by) this.wordsRead(run);
      if (!paused && said) {
        if (unsure) run.murmur = since;
        else run.missed = since;
        this.missedWords(run);
      }
      // Speech can start before the first step has its permission.
      if (by !== "voice" && !this.valid(run)) continue;
      if (!paused && !by && this.talking.has(botId)) {
        run.paused = run.pausedByVoice = true;
        this.changed(run);
        continue;
      }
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
      // Of a run that is over, only the host's word that its input ended frees the mouse.
      if (!run.closed && !run.context.signal.aborted) this.lock.release(run.runId);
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
      if (signal.aborted || (error instanceof RpcError && error.message === INPUT_STUCK))
        throw error;
      this.local.deps.logger.warn(`computer foreground wait failed run=${run.runId}`);
      return "skip";
    }
  }

  /** Once for each app, and only in a task the person gave the Bot themselves. */
  private raisesUnasked(run: ComputerRun, context: ComputerRunContext, app: ComputerApp): boolean {
    const id = app.id.toLowerCase();
    if ((RAISE_NEEDS_OK && run.toldToShow !== id) || run.raised.has(id)) return false;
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
        try {
          run.context.executionClock?.resume("computer_foreground");
        } catch {
          // The clock writes to the database; a failed write must not keep the card, or a stop, open.
          this.local.deps.logger.error(`computer clock not resumed run=${run.runId}`);
        }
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
        const remember = allow && skipFutureAsk && canSkipFutureAsk && actor === "user";
        let recorded = true;
        // Recorded while the card is still open: an answer that ends in an error can be given again.
        try {
          this.local.approvals.audit.append({
            botId: run.botId,
            runId: run.runId,
            kind: "approval.resolved",
            summary: remember
              ? "Foreground step allowed, app not asked about again in this task / 前台步骤已允许，本次任务中这个应用不再询问"
              : `Foreground step ${allow ? "allowed" : "skipped"} / 前台步骤${allow ? "已允许" : "已跳过"}`,
            detail: {
              category: "computer",
              decision: allow ? "allow" : "deny",
              actor,
              reasonCode:
                actor === "automatic" && allow && this.local.isYolo(run.context)
                  ? "yolo"
                  : (run.foreground?.visibilityReason ?? "computer_foreground"),
              ...(run.foreground?.visibilityReason
                ? { target: auditText(run.foreground.app.id, this.local.deps.redactor) }
                : {}),
              source: run.context.routineSource ?? "chat",
            },
          });
        } catch (error) {
          if (allow && actor === "user") throw error;
          // A no, the end of the wait and a stop must get through; an unrecorded yes becomes a no.
          recorded = false;
          this.local.deps.logger.warn(`computer foreground answer not recorded run=${run.runId}`);
        }
        if (remember) run.skipAskApps.add(app.id.toLowerCase());
        cleanup();
        resolve({
          allow: allow && recorded,
          fromDesktop,
          timedOut: !allow && actor === "automatic",
        });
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
        if (!activity.ok || "comparison" in activity) return false;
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
        // They may have begun to speak during that question.
        if (!run.pausedBy && !run.paused) return true;
        await delay(ACTIVITY_POLL_MS, signal);
      }
      return false;
    } finally {
      run.context.executionClock?.resume("computer_user_activity");
    }
  }

  /** The task a stop on this run ends. A lookup that fails must not keep the stop from working. */
  private taskOver(runId: string, single: boolean): string[] {
    try {
      // Stopping a single row must not climb through Pi and cancel its other assignments.
      return new RunsRepo(this.local.deps.db).taskToStop(runId, single);
    } catch {
      this.local.deps.logger.error(`task of a stopped run not found run=${runId}`);
      return [runId];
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
    if (action.kind === "stopAll") this.local.computerGrants.appChoices.stop();
    else if (action.kind === "stop" && action.runId)
      this.local.computerGrants.appChoices.close(action.runId);
    else if (action.kind === "stop") this.local.computerGrants.appChoices.stop(action.botId);
    const computerOnly = action.kind === "stopAll" && action.computerOnly;
    const ends = new Set<string>();
    if (action.kind === "stop" || action.kind === "stopAll") {
      // Whoever names no task ends one only if no other one of this Bot waits.
      const only =
        action.kind === "stop" && !action.runId ? this.onlyWaiting(action.botId) : undefined;
      this.forgetHeld((context) => {
        const { runId } = context;
        if (action.kind === "stop") {
          if (action.runId ? runId !== action.runId : this.asked(context).runId !== only?.runId)
            return false;
        }
        const { withdrawSpoken } = this.local.computerGrants;
        // What was said to it and waits for its turn goes with it, before its end could start that.
        void withdrawSpoken?.(runId).catch(() =>
          this.local.deps.logger.warn(`queued speech not withdrawn run=${runId}`),
        );
        for (const id of computerOnly ? [runId] : this.taskOver(runId, action.kind === "stop"))
          ends.add(id);
        return true;
      });
    }
    const botIds =
      action.kind === "stopAll"
        ? [...new Set([...this.map.values()].map((run) => run.botId))]
        : [action.botId];
    for (const botId of botIds) {
      if (action.kind === "pause" || action.kind === "resume")
        this.pause(botId, action.kind === "pause", undefined, false, action.runId);
      else
        for (const run of this.ofBot(botId)) {
          if (action.kind === "stop" && action.runId && run.runId !== action.runId) continue;
          // Read before the stop takes the grant away. A run without one no longer uses the
          // computer: unless its own row was clicked, its task is not what the person stops. One
          // whose time has just run out still counts: its row stays until that is settled.
          if (
            !computerOnly &&
            ((action.kind === "stop" && action.runId) || (run.grant && !run.closed))
          ) {
            run.taskStopped = true;
            for (const id of this.taskOver(run.runId, action.kind === "stop")) ends.add(id);
          }
          void this.stopRun(run.runId, action.kind === "stopAll" ? "shortcut" : "user").catch(() =>
            this.local.deps.logger.warn(`computer stop failed run=${run.runId}`),
          );
        }
    }
    // From here on every computer step of these runs is refused; now the tasks themselves end, in
    // the same way as with the chat's stop button.
    for (const id of ends)
      void this.local.computerGrants
        .abortRun?.(id)
        .catch(() => this.local.deps.logger.warn(`task stop failed run=${id}`));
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

  private navigationOf({
    botId,
    conversationId,
  }: Omit<HeldTask, "runId">): ComputerGuardEntry["target"] {
    if (!conversationId) return { view: "new-chat", botId };
    const conversation = new ConversationsRepo(this.local.deps.db).get(conversationId);
    if (conversation?.groupId) {
      return conversation.kind === "thread"
        ? { view: "group", groupId: conversation.groupId, threadId: conversation.id }
        : { view: "group", groupId: conversation.groupId };
    }
    return { botId, tab: "topics", conversationId };
  }

  private entries(): ComputerGuardEntry[] {
    const bots = new BotsRepo(this.local.deps.db);
    const shownAs = (botId: string) => {
      const bot = bots.get(botId);
      return {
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
      };
    };
    const active = [...this.map.values()]
      .filter(
        (run) =>
          this.valid(run) &&
          !run.context.runWorkplace?.boundary.location?.target.startsWith("runner:"),
      )
      .slice(0, 20)
      .map((run): ComputerGuardEntry => {
        const grant = this.valid(run) as RunGrant;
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
          ...shownAs(run.botId),
          apps,
          mode: paused
            ? "paused"
            : waiting
              ? "waiting"
              : this.lock.holds(run.runId)
                ? "foreground"
                : "background",
          pausedBy: run.paused ? (run.pausedByVoice ? "voice" : "user") : run.pausedBy,
          ...(run.heldForWords || this.heldTasks.has(run.runId) ? { unread: true as const } : {}),
          ...(paused && run.pausedAt ? { pausedAt: run.pausedAt } : {}),
          step: run.step,
          stepCount: run.stepCount,
          ...(run.plan ? { plan: run.plan } : {}),
          target: this.navigationOf(run.context),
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
    for (const [runId, context] of this.heldTasks)
      if (!active.some((entry) => entry.runId === runId))
        active.push({
          botId: context.botId,
          runId,
          ...shownAs(context.botId),
          apps: [],
          ...(this.still.has(this.asked(context).runId)
            ? { mode: "paused" as const, pausedBy: "user" as const }
            : { mode: "waiting" as const, pausedBy: null, unread: true as const }),
          step: null,
          target: this.navigationOf(context),
          confirm: null,
        });
    // Two chats of one Bot that wait: "Continue" is about one of them, so each says which.
    const conversations = new ConversationsRepo(this.local.deps.db);
    const unread = active.filter((entry) => entry.unread);
    for (const entry of unread) {
      if (unread.filter(({ botId }) => botId === entry.botId).length < 2) continue;
      const id =
        this.map.get(entry.runId)?.context.conversationId ??
        this.heldTasks.get(entry.runId)?.conversationId;
      const title = clean((id && conversations.get(id)?.title) || "", 40, "");
      if (title) entry.botName = `${entry.botName.slice(0, 36)} · ${title}`;
    }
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
    try {
      this.showDone(run);
    } catch {
      // The banner reads the database; without it the computer still has to be given back.
      this.local.deps.logger.error(`computer done banner not shown run=${run.runId}`);
    }
    run.closed = true;
    clearTimeout(run.expiry);
    this.lock.pin(run.runId);
    run.confirm?.settle(false, "automatic");
    for (const resume of [...run.resume]) resume();
    this.changed(run, true);
  }

  private showDone(run: ComputerRun): void {
    // Every other stop (chat, voice, phone) is written down before the run lets the computer go.
    const stopped =
      run.taskStopped ||
      new RunsRepo(this.local.deps.db).get(run.runId)?.stopReason === "user_stopped";
    if (
      (run.stoppedByUser && !stopped) ||
      !run.hadGrant ||
      run.stepCount === 0 ||
      run.context.runWorkplace?.boundary.location?.target.startsWith("runner:")
    )
      return;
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
      ...(stopped ? { stopped: true as const } : {}),
      pausedBy: null,
      step: null,
      stepCount: run.stepCount,
      target: this.navigationOf(run.context),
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

  drained(runId: string): void {
    const run = this.map.get(runId);
    if (!run?.closed) return;
    this.map.delete(runId);
    this.lock.release(runId);
    this.changed(run, true);
  }

  dispose(): void {
    // The speech timeout reads the message cursor. It must not outlive the store.
    for (const speech of this.talking.values()) clearTimeout(speech.timer);
    this.talking.clear();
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
