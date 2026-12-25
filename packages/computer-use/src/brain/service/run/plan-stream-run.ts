import type { LocalToolResult } from "@pibot/agent";
import type { ComputerInput } from "@pibot/brain/kit";
import { severalWindows } from "./computer-observe.ts";
import type { PlanSource } from "./plan-run.ts";

type BatchArgs = Extract<ComputerInput, { tool: "ui_action" }>["args"];
type Step = NonNullable<BatchArgs["actions"]>[number];

const ACTS = (step: Step) => !["wait", "check", "read"].includes(step.action);
/** Key order must not decide whether two steps are the same step. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as object).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );

export interface PlanStream {
  step(step: Step): void;
  /** The finished call, checked against what ran: from here the rest of the plan may run. */
  release(args: BatchArgs): Promise<LocalToolResult>;
  /** The call will never come; the plan ends after the step it is in. */
  fail(): Promise<LocalToolResult>;
  /** As `fail`, for a caller that tells what was done itself; undefined when nothing went out. */
  broken(): Promise<{ text: string; told(): void } | undefined>;
}

/** The plan itself failed after a step was handed over, so there is no report of it. */
const UNSURE =
  "回复没有写完，计划中途停了，执行到哪一步不清楚：它的步骤可能已经做了。不要直接重做，先看一次界面，再只做还没做的 / The reply broke off and the plan stopped midway; how far it got is unknown and its steps may have been done. Do not repeat them: look at the window once, then do only what is still to do";

// Per run: plans the model is still writing, and what an abandoned one already did.
const open = new WeakMap<object, Map<string, PlanStream>>();
const abandoned = new WeakMap<object, string>();
// Per run: plans started while they were written, until their last step has ended.
const running = new WeakMap<object, Map<string, Promise<unknown>>>();

export const streamedPlan = (context: object, id: string) => open.get(context)?.get(id);

/**
 * Waits until no other streamed plan of this run acts any more. Calls run one after the other, so
 * by the time one runs, a plan whose own call has not come is one whose call was refused: it ends
 * after the step it is in. Two plans at once typed into each other's fields.
 */
export async function otherPlansEnded(context: object, id: string) {
  for (const [other, stream] of [...(open.get(context) ?? [])])
    if (other !== id) stream.fail().catch(() => {});
  await othersEnded(context, id);
}

/** `id` undefined: every plan that is running at this moment. */
const othersEnded = (context: object, id?: string) =>
  Promise.allSettled(
    [...(running.get(context) ?? [])].filter(([other]) => other !== id).map(([, plan]) => plan),
  );

/** What a plan did before its call was lost; told once, with the next computer step. */
export function takeAbandoned(context: object) {
  const text = abandoned.get(context);
  abandoned.delete(context);
  return text;
}

export function openPlanStream(
  context: object,
  id: string,
  head: { app: string; window?: string },
  start: (source: PlanSource, args: BatchArgs) => Promise<LocalToolResult>,
  idOf: (app: string) => string = (app) => app,
): PlanStream {
  const steps: Step[] = [];
  let ended = false;
  let closing: string | undefined;
  let unread: number | undefined;
  let failure: ReturnType<PlanSource["failure"]>;
  // Whether something went out or was shown: only then is there anything to tell of a lost plan.
  let told = false;
  let waiting: (() => void)[] = [];
  const wake = () => {
    const all = waiting;
    waiting = [];
    for (const resume of all) resume();
  };
  /**
   * The app has several windows and the plan has named none so far: it may still do so at its end,
   * and by then a step found by name would have been done in the wrong one. An id is from one window.
   */
  const windowOpen = (step: Step | undefined) =>
    head.window === undefined &&
    step?.elementId === undefined &&
    severalWindows(context, step?.app ?? head.app, idOf);
  const source: PlanSource = {
    steps,
    async ready(index, signal) {
      for (;;) {
        signal.throwIfAborted();
        if (failure) return false;
        if (
          index < steps.length &&
          (ended || (steps.slice(index + 1).some(ACTS) && !windowOpen(steps[index])))
        )
          return true;
        if (ended) return false;
        await new Promise<void>((resolve) => {
          const done = () => {
            signal.removeEventListener("abort", done);
            resolve();
          };
          signal.addEventListener("abort", done, { once: true });
          waiting.push(done);
        });
      }
    },
    ended: () => ended,
    closing: () => closing,
    unread: () => unread,
    failure: () => failure,
    tell() {
      told = true;
    },
    told: () => told,
  };
  const forget = () => {
    const mine = open.get(context);
    if (mine?.get(id) === stream) mine.delete(id);
  };
  // It stays claimable after it stopped by itself (a pause, a refused step): the finished call
  // must get this report, never a second run of steps that already ran.
  const run = async () => {
    // Written while the plan before it may still be in its last step. This one is not listed yet:
    // one listed under its id is an earlier one, as some providers give an id twice.
    await othersEnded(context);
    // What that plan did was not known when this one was written, so nothing of it runs: its call
    // is answered with that instead (`takeAbandoned`). Nor does a plan already given up start.
    if (failure || abandoned.has(context))
      return {
        text: failure ? `${failure.zh} / ${failure.en}` : "An earlier plan broke off",
        isError: true,
      };
    return start(source, { ...head, action: "batch", actions: steps } as BatchArgs);
  };
  const result = run();
  let plans = running.get(context);
  if (!plans) {
    plans = new Map();
    running.set(context, plans);
  }
  plans.set(id, result);
  const over = () => {
    if (plans.get(id) === result) plans.delete(id);
  };
  // Nobody may be waiting for it yet; a failure is reported by whoever asks.
  result.then(over, over);
  const stream: PlanStream = {
    step(step) {
      if (ended || failure) return;
      steps.push(step);
      wake();
    },
    release(args) {
      forget();
      const final = args.actions ?? [];
      const same =
        args.app === head.app &&
        args.window === head.window &&
        steps.length <= final.length &&
        steps.every((step, index) => stable(step) === stable(final[index]));
      if (!ended && !failure) {
        if (same) {
          steps.push(...final.slice(steps.length));
          closing = args.closing;
          unread = args.planUnread;
        } else
          failure = {
            zh: "写完的计划和边写边执行时读到的不一样，已停止；下面是实际执行了的步骤",
            en: "the finished plan is not the one read while it was written, so it was stopped; the steps below are what ran",
          };
        ended = true;
        wake();
      }
      return result;
    },
    fail() {
      forget();
      if (!ended && !failure) {
        failure = {
          zh: "这次回复没有写完（或这次调用没有通过），计划停在这里；下面是已经执行了的步骤，不要重做",
          en: "the reply broke off (or the call did not go through), so the plan stopped here; the steps below already ran, do not redo them",
          dropped: true,
        };
        ended = true;
        wake();
        // Nothing went out and nobody saw it: the corrected plan may run as if this one never was.
        void result.then(
          (report) => {
            if (told) abandoned.set(context, report.text);
          },
          () => {
            if (told) abandoned.set(context, UNSURE);
          },
        );
      }
      return result;
    },
    async broken() {
      const text = await stream.fail().then(
        (report) => report.text,
        () => UNSURE,
      );
      if (!told) return undefined;
      return {
        text,
        told() {
          if (abandoned.get(context) === text) abandoned.delete(context);
        },
      };
    },
  };
  let mine = open.get(context);
  if (!mine) {
    mine = new Map();
    open.set(context, mine);
  }
  mine.set(id, stream);
  return stream;
}
