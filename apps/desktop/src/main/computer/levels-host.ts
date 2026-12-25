import { join } from "node:path";
import type { Logger } from "@pibot/observability";
import type { LevelsReply, LevelsRequest } from "@pibot/protocol-base";
import { utilityProcess } from "electron";
import { inputGuardModule } from "./native-input-guard-module.ts";
import {
  NativeInputGuardReplySchema,
  type NativeInputGuardRequest,
} from "./native-input-guard-protocol.ts";

/** The engine gives a sound server two seconds for each of its steps. */
const REPLY_TIMEOUT_MS = 10_000;
/** "Louder, louder": the next one finds the process still there. */
const IDLE_MS = 30_000;

/**
 * Volume and mute through the native module, in a process of its own: it needs neither the
 * input guard's listener nor its permissions, also works where there is no input guard (Wayland),
 * and a sound server that hangs holds up no computer step.
 */
export function createLevelsHost(options: { outputDir: string; logger: Pick<Logger, "warn"> }) {
  let proc: Electron.UtilityProcess | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let nextId = 1;
  let disposed = false;

  const stop = () => {
    clearTimeout(idle);
    const running = proc;
    proc = undefined;
    running?.kill();
  };

  const start = () => {
    const started = utilityProcess.fork(
      join(options.outputDir, "native-input-guard-worker.js"),
      [],
      { serviceName: "Pi Bot Levels", stdio: "ignore" },
    );
    // Also while nobody waits for an answer: the next request then gets a new process.
    started.once("exit", () => {
      if (proc !== started) return;
      clearTimeout(idle);
      proc = undefined;
    });
    return started;
  };

  const ask = (modulePath: string, request: LevelsRequest, signal?: AbortSignal) =>
    new Promise<LevelsReply>((resolve) => {
      clearTimeout(idle);
      proc ??= start();
      const worker = proc;
      const id = nextId++;
      // A change may have gone through before its answer got lost.
      const unanswered = request.action.startsWith("set_") ? "unconfirmed" : "failed";
      const finish = (reply: LevelsReply, usable: boolean) => {
        clearTimeout(timer);
        worker.off("message", onMessage);
        worker.off("exit", onExit);
        signal?.removeEventListener("abort", onAbort);
        // Without an answer nobody knows what it is still doing: the next request gets a new one.
        if (!usable && proc === worker) stop();
        if (usable && proc === worker) idle = setTimeout(stop, IDLE_MS);
        resolve(reply);
      };
      const lost = (reason: string) => {
        options.logger.warn(JSON.stringify({ module: "levels", event: "no_answer", reason }));
        finish({ failed: unanswered }, false);
      };
      const onMessage = (raw: unknown) => {
        const parsed = NativeInputGuardReplySchema.safeParse(raw);
        if (!parsed.success) return lost("invalid_reply");
        if (parsed.data.type === "levels" && parsed.data.id === id) finish(parsed.data.reply, true);
      };
      const onExit = () => lost("exited");
      const onAbort = () => finish({ failed: unanswered }, false);
      const timer = setTimeout(() => lost("timeout"), REPLY_TIMEOUT_MS);
      worker.on("message", onMessage);
      worker.once("exit", onExit);
      signal?.addEventListener("abort", onAbort, { once: true });
      worker.postMessage({
        type: "levels",
        id,
        modulePath,
        request,
      } satisfies NativeInputGuardRequest);
    });

  return {
    /** One at a time, so that a step always starts from what the one before it left. */
    levels(request: LevelsRequest, signal?: AbortSignal): Promise<LevelsReply> {
      const next = queue.then(() => {
        const modulePath = inputGuardModule(process.env);
        if (disposed || !modulePath) return { failed: "unsupported" } as const;
        if (signal?.aborted) return { failed: "failed" } as const;
        return ask(modulePath, request, signal);
      });
      queue = next.catch(() => undefined);
      return next;
    },
    dispose() {
      disposed = true;
      stop();
    },
  };
}
