import { setTimeout as sleep } from "node:timers/promises";
import { matchesRoutineComputerApps } from "@pibot/policy";
import { HostComputerMethods, type HostComputerResults, RpcError } from "@pibot/protocol-base";
import {
  AppBlocklistRepo,
  BotsRepo,
  ChatAdditionsRepo,
  MessagesRepo,
  RunsRepo,
  SettingsRepo,
} from "@pibot/storage";
import type { ChatService } from "../../conversations/chat/chat.ts";
import { externalRequest } from "../../core/external-request.ts";
import type { HostCall } from "../../core/host-call.ts";
import { ownRequest, startedByOthers } from "../../core/person-words.ts";
import {
  explainRunScope,
  runPermissionScope,
  runPermissionSources,
  runPermissions,
} from "../../core/run-permissions.ts";
import { runYolo } from "../../core/yolo.ts";
import type { LocalService } from "../../local-service.ts";
import { canAskUser } from "../questions/user-question-tools.ts";
import { observeDelivery } from "../review/delivery-observer.ts";
import { ownTurn } from "../tools/browser/spoken-browser.ts";
import { runAttended } from "../tools/connectors/network-approval.ts";
import { connectedLocalAppRestriction } from "./connection-preference.ts";
import { sharePlanScreenshot } from "./group-screenshot.ts";
import { olderRunnerCalls } from "./older-runner.ts";
import { outwardWaits } from "./outward-wait.ts";
import type { ComputerRunContext, ComputerRuntime } from "./port.ts";

/** How long a card waits for a list the run left open; closing one takes about 0.2 s. */
const CARD_WAIT_MS = 500;

/** The capability sees computer data; trusted runtime identity is re-read for every engine action. */
export function computerRuntime(
  local: LocalService,
  chat: Pick<ChatService, "confirmRoutine">,
  abortRun: (id: string) => Promise<void>,
  withdrawSpoken?: (id: string) => Promise<void>,
): ComputerRuntime {
  const context = (value: ComputerRunContext) => {
    const current = local.drainedContext(value.runId);
    if (!current || current.botId !== value.botId || current.messageId !== value.messageId)
      throw new RpcError(-32602, "computer_run_changed");
    return current;
  };
  const hosts = new Map<string, HostCall<typeof HostComputerMethods>>();
  const toRunner = olderRunnerCalls();
  // Never a reason not to ask: an older runner does not know this call, and a list that will not
  // close in time is closed behind the card or stays.
  local.approvals.beforeCard = (runId) => {
    const host = hosts.get(runId);
    if (!host) return undefined;
    const closed = async () => {
      await host.call("host.computer.closeLists", { runId }, AbortSignal.timeout(3000));
    };
    return Promise.race([closed().catch(() => {}), sleep(CARD_WAIT_MS)]);
  };
  return {
    appChoiceTurn(value) {
      const current = context(value);
      if (
        current.signal.aborted ||
        current.todoRun?.paused ||
        !canAskUser(current) ||
        current.runWorkplace?.boundary.location?.target.startsWith("runner:") ||
        !ownTurn(local, current)
      )
        return undefined;
      const run = new RunsRepo(local.deps.db).get(current.runId);
      if (
        run?.origin !== "desktop" ||
        run.status !== "running" ||
        run.automatic ||
        run.taskId ||
        run.parentRunId ||
        new MessagesRepo(local.deps.db).hasUserAfter(current.messageId) ||
        new ChatAdditionsRepo(local.deps.db).fromPhone(current.runId)
      )
        return undefined;
      return current.todoRun;
    },
    async confirmAppChoice(input) {
      await chat.confirmRoutine(
        input.botId,
        `${input.wanted}\n${input.name}`,
        input.conversationId,
        input.commit,
        async () => input.check(),
        input.signal,
        {
          inputOrigin: "user",
          questionMessageId: input.messageId,
          questionAnswerText: input.name,
          ...(input.spoken ? { spoken: true } : {}),
        },
        input.accepted,
      );
    },
    computerHost(value) {
      const cached = hosts.get(value.runId);
      if (cached) return cached;
      const current = context(value);
      const location = current.runWorkplace?.boundary.location;
      if (!location?.target.startsWith("runner:")) {
        const direct = local.deps.host.computer;
        if (!direct) return undefined;
        const localHost: HostCall<typeof HostComputerMethods> = {
          call(method, input, signal) {
            if (
              method !== "host.computer.grants.revoke" &&
              method !== "host.computer.closeLists" &&
              context(value).runWorkplace?.boundary.location?.target.startsWith("runner:")
            )
              throw new RpcError(-32602, "computer_target_changed");
            return direct.call(method, input, signal);
          },
        };
        hosts.set(value.runId, localHost);
        return localHost;
      }
      const entry = local.executionTargets.require(location.target);
      const computer = entry.target.computer;
      if (!computer) return undefined;
      const host: HostCall<typeof HostComputerMethods> = {
        call(method, input, signal) {
          const cleanup = method === "host.computer.grants.revoke";
          const blockedApps = new AppBlocklistRepo(local.deps.db)
            .list()
            .map((entry) => entry.appId);
          const check = () => {
            signal.throwIfAborted();
            if (local.executionTargets.require(location.target) !== entry)
              throw new RpcError(-32602, "computer_target_changed");
            if (!cleanup) {
              const active = context(value);
              if (active.runWorkplace?.boundary.location?.target !== location.target)
                throw new RpcError(-32602, "computer_target_changed");
              local.endpoints?.check("screenshot", active);
              if (
                JSON.stringify(
                  new AppBlocklistRepo(local.deps.db).list().map((entry) => entry.appId),
                ) !== JSON.stringify(blockedApps)
              )
                throw new RpcError(-32602, "computer_blocklist_changed");
            }
          };
          check();
          return toRunner(entry, value.runId, method, input, (accepted) =>
            computer.call(method, accepted, signal, check, blockedApps),
          ).then(
            (result) =>
              HostComputerMethods[method].result.parse(
                result,
              ) as HostComputerResults[typeof method],
          );
        },
      };
      hosts.set(value.runId, host);
      return host;
    },
    releaseComputerHost: (runId) => {
      hosts.delete(runId);
    },
    deps: {
      db: local.deps.db,
      dataDir: local.deps.dataDir,
      host: local.deps.host,
      redactor: local.deps.redactor,
      logger: local.deps.logger,
      peer: local.deps.peer,
      platform: local.deps.platform,
    },
    shutdown: local.shutdown,
    approvals: {
      audit: local.approvals.audit,
      pauseExpiredChat: (id) => local.approvals.pauseExpiredChat(id),
      grants: local.approvals.grants,
      resolve: (...args) => local.approvals.resolve(...args),
      refuseSpoken: (...args) => local.approvals.refuseSpoken(...args),
      request: (value, ...args) =>
        local.approvals.request({ ...context(value), signal: value.signal }, ...args),
    },
    connectionRestriction(value, tool, apps) {
      const current = context(value);
      for (const app of apps) {
        const reason = connectedLocalAppRestriction(local, current, tool, app);
        if (reason) return reason;
      }
    },
    permissionScope: (value) => runPermissionScope(local, context(value)),
    isYolo: (value) => runYolo(local, context(value)),
    attended(value) {
      const current = context(value);
      const chat = current.approvalCardContext ?? current;
      return (
        !!chat.conversationId &&
        !current.routineRunId &&
        !current.routineSource &&
        runAttended(local, chat)
      );
    },
    startedByOthers: (value) => startedByOthers(local.deps.db, value.runId),
    ownRequest(value) {
      const current = context(value);
      if (current.routineRunId || current.routineSource) return false;
      try {
        return ownRequest(local.deps.db, value.runId);
      } catch {
        // With an unreadable history a message still waits for the person.
        return true;
      }
    },
    askOutward: (value, ...args) => outwardWaits(local).ask(context(value), ...args),
    grants: (botId, value) => local.grants(botId, context(value)),
    async evaluate(value, call, signal) {
      const current = context(value);
      const policy = await local.getPolicy(signal);
      return explainRunScope(
        local,
        current,
        await policy.evaluate({
          botId: current.botId,
          externalRequest: externalRequest(local, current),
          request: {
            category: "computer",
            tool: call.tool,
            apps: call.apps,
            coordinates: call.coordinates,
            alwaysApps: call.always.map((app) => app.id),
          },
          settings: local.tasks.settings(current, runPermissions(local, current)),
          permissionSources: runPermissionSources(local, current),
          workplace: local.workplaces.repo.list(current.botId),
          yolo: runYolo(local, current),
          signal,
        }),
      );
    },
    preauthorized(value, ids, coordinates) {
      const current = context(value);
      if (!current.routineRunId || coordinates || !ids.length) return false;
      const record = local.unattendedAuthorization.record(current);
      if (!record?.routineId || record.reason === "trial") return false;
      const routine = local.unattended?.definition(record.routineId);
      if (
        !routine ||
        routine.deletedAt ||
        !routine.enabled ||
        routine.authorizationError ||
        routine.botId !== record.botId
      )
        return false;
      const settings = local.tasks.settings(current, runPermissions(local, current));
      const blocked = new AppBlocklistRepo(local.deps.db).blockedAmong(ids);
      const matched = matchesRoutineComputerApps(
        routine.preauth,
        ids,
        settings,
        blocked,
        coordinates,
      );
      if (!matched.length) return false;
      for (const preauth of matched) {
        local.unattendedAuthorization.audit(current, "routine.preauth.allowed", {
          preauthId: preauth.id,
          reasonCode: "routine_preauth",
          policySteps: ["routine_preauth"],
        });
      }
      return true;
    },
    rememberPreauth(value, ids, approvalId) {
      const current = context(value);
      local.unattendedAuthorization.rememberComputer(current, ids, approvalId);
    },
    recordAllowed(value, ids) {
      const current = context(value);
      local.unattendedAuthorization.allowedComputer(current, ids);
    },
    recordNonRememberable(value, op) {
      const current = context(value);
      local.unattendedAuthorization.recordNonRememberable(current, op);
    },
    recordBlockedStep(value, step) {
      const current = context(value);
      local.unattendedAuthorization.recordBlockedStep(current, step);
    },
    source: (value) => (value.executionTaskId ? local.tasks.source(context(value)) : value),
    onYoloEnabled: (id, listener) => local.yolo.onEnabled(id, listener),
    async permissionsChanged(groupId) {
      local.deps.peer.emit("permissions.changed", await local.permissions.get(undefined, groupId));
    },
    shareScreenshot(value, name, image) {
      return sharePlanScreenshot(local, context(value), name, image);
    },
    observeStep(value, step, sharedPath) {
      const current = context(value);
      observeDelivery(local, current, () => local.evidence.observeStep(current, step, sharedPath));
    },
    abortRun,
    withdrawSpoken,
    providerName(botId) {
      const provider =
        new BotsRepo(local.deps.db).get(botId)?.modelProvider ??
        new SettingsRepo(local.deps.db).get().defaultModel?.provider;
      return provider ? (local.models?.providerName(provider) ?? null) : null;
    },
  };
}
