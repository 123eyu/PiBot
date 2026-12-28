import { type BrainCapability, type ComputerUsePort, warmIntentMatchers } from "@pibot/brain/kit";
import type { ComputerContext } from "./context.ts";
import { ComputerGrantService, HELD_FOR_PERSON } from "./service/grants/computer-grants.ts";
import { ComputerHandoffService } from "./service/handoff/computer-handoff.ts";
import { registerComputerRpc } from "./service/run/computer-rpc.ts";
import { executeComputer, streamPlan } from "./service/run/computer-run.ts";
import { firstView } from "./service/run/first-view.ts";
import { instantStep, opensApp } from "./service/run/instant-step.ts";
import { ComputerSteps } from "./service/steps/computer-steps.ts";
import { registerComputerStepsRpc } from "./service/steps/computer-steps-rpc.ts";

/** After the first window is up and the runtime has settled. */
const WARM_AFTER_MS = 5000;

export function computerUseCapability(): BrainCapability {
  return {
    id: "computer-use",
    register(ctx) {
      const runtime = ctx.computer.runtime;
      const local: ComputerContext = {
        ...runtime,
        get computerGrants() {
          return grants;
        },
        get computerSteps() {
          return steps;
        },
        get computerHandoff() {
          return handoff;
        },
      };
      const grants = new ComputerGrantService(local);
      const steps = new ComputerSteps(local);
      const handoff = new ComputerHandoffService(local, ctx.computer.handoffWaitMs);
      local.computerGrants.abortRun = runtime.abortRun;
      local.computerGrants.withdrawSpoken = runtime.withdrawSpoken;
      local.computerGrants.providerName = runtime.providerName;
      local.computerHandoff.recover();
      const port: ComputerUsePort = {
        appChoices: grants.appChoices,
        grants: {
          authorize: (...args) => grants.authorize(...args),
          grantedApps: (id) => grants.grantedApps(id),
          release: (id) => grants.release(id),
          drained: (id) => grants.drained(id),
          resolveForYolo: (approval) => grants.resolveForYolo(approval),
          runs: {
            releaseForYolo: () => grants.runs.releaseForYolo(),
            guard: { changed: () => grants.runs.guard.changed() },
          },
          isIdle: () => grants.isIdle(),
          dispose: () => grants.dispose(),
        },
        steps: { record: (...args) => steps.record(...args), dispose: () => steps.dispose() },
        cancel() {
          local.computerHandoff.dispose();
          local.computerGrants.dispose();
        },
        execute: (run, prepared, input, signal) =>
          executeComputer({ ...run, local }, prepared, input, signal),
        planStream: (run, prepared, head) => {
          const stream = streamPlan({ ...run, local }, prepared, head);
          return {
            step: (step) => stream.step(step as Parameters<typeof stream.step>[0]),
            fail: () => void stream.fail().catch(() => {}),
            broken: () => stream.broken(),
          };
        },
        async afterSpeech(context, signal, step) {
          const held = await local.computerGrants.runs.afterSpeech(context, signal, step);
          return held && HELD_FOR_PERSON[held];
        },
        waitForDispatch: (runId, signal) => grants.runs.waitForDispatch(runId, signal),
        taskHold: (botId, runId, action) => grants.runs.taskHold(botId, runId, action),
        waitsForWords: (context) => local.computerGrants.runs.waitsForWords(context),
        speaking: (context) => local.computerGrants.runs.speaking(context),
        speechRevision: (context) => local.computerGrants.runs.speechRevision(context),
        opensApp: (context, message, signal) => opensApp(local, context, message, signal),
        instantStep: (context, message, signal, options) =>
          instantStep(local, context, message, signal, options),
        // A pick is already unambiguous. Inferring targets from its two names could read a sibling.
        firstView: (context, message, signal, options) =>
          grants.appChoices.hasBinding(context.runId)
            ? Promise.resolve(undefined)
            : firstView(local, context, message, signal, options),
      };
      ctx.computer.provide(port);
      registerComputerRpc(ctx.rpc.handle, local);
      registerComputerStepsRpc(ctx.rpc.handle, local);
      ctx.sleep.participate({
        idle: () => local.computerGrants.isIdle(),
      });
      return {
        start: () => {
          local.computerSteps.startSweep();
          // The first match in a process takes longer than all later ones together.
          setTimeout(warmIntentMatchers, WARM_AFTER_MS).unref();
        },
      };
    },
  };
}
