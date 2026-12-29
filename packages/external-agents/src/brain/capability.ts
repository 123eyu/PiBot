// External coding agents as Bots (entry A: a Bot in the sidebar). The kernel hands
// runs of Bots of kind "agent" to this capability; everything about the agent process, its sandbox
// profile, its adapter and its ACP session lives here.
import {
  type BrainCapability,
  EXTERNAL_AGENT_REPLAY_PORT,
  type ExternalAgentReplayPort,
  type RpcRequestContext,
  resolveRunWorkplace,
  runPermissions,
  type ToolRunContext,
} from "@pibot/brain/kit";
import { cleanupAgentPlaceholders } from "@pibot/execution";
import {
  type AgentDetection,
  agentDescriptor,
  type ExternalAgentId,
  type ExternalAgentMethodParams,
  type ExternalAgentMethodResults,
  isNoAskMode,
  RpcError,
} from "@pibot/external-agents-contract/full";
import { agentLaunchPolicy } from "@pibot/policy";
import { BotsRepo, ConversationsRepo, transaction } from "@pibot/storage";
import { type AgentBotRecord, confirmationSubject } from "../store/index.ts";
import { AgentStartError } from "./acp/agent-sessions.ts";
import { agentPlaceholderLedger, type LaunchInput } from "./acp/launch.ts";
import { createExternalAgentReplayPort } from "./acp/session-replay.ts";
import { AdapterInstallError, isAdapterAgent } from "./adapters/adapter-install.ts";
import { delegationTools } from "./delegation/delegate-tool.ts";
import { findWslAgentInstallations } from "./detect/wsl-detect.ts";
import { agentDenyWriteRoots } from "./run/agent-context.ts";
import { AgentRunError, runExternalAgent } from "./run/agent-run.ts";
import { ExternalAgentsService } from "./service.ts";

type Method = keyof ExternalAgentMethodParams;
/** After startup's own work (window, chain, first queries) has settled. */
const WARM_DETECTION_MS = 15_000;

export function externalAgentsCapability(): BrainCapability {
  return {
    id: "external-agents",
    register(ctx) {
      const local = ctx.local;
      const labelUnisolatedLaunch = ({ agent, botId }: LaunchInput) => {
        const auditedBot = botId ?? new BotsRepo(ctx.db).getMain()?.id;
        if (!auditedBot) return;
        local.approvals.audit.append({
          botId: auditedBot,
          kind: "external_agent.started",
          summary: "External agent started outside the sandbox / 外部 Agent 在沙箱外启动",
          detail: {
            toolName: "external_agent",
            externalAgent: { agentId: agent.id, isolation: "unisolated" },
            reasonCode: "unisolated_launch",
          },
        });
      };
      const authorizeUnisolated = ({ agent, botId }: LaunchInput) => {
        const record = botId ? service.bots.get(botId) : undefined;
        const allowed = record
          ? record.agentId === agent.id && service.isolation(record) === "unisolated"
          : local.deps.platform === "win32" &&
            agent.id !== "custom" &&
            service.confirmations.confirmed(agent.id) &&
            !service.strictSandbox();
        if (!allowed) throw new AgentStartError("agent_unavailable");
      };
      const launchSecurity = { authorizeUnisolated, unisolatedStarted: labelUnisolatedLaunch };
      const service: ExternalAgentsService = new ExternalAgentsService({
        ...launchSecurity,
        version: ctx.version,
        db: ctx.db,
        local,
        logger: ctx.logger,
        redactor: ctx.redactor,
        dataDir: ctx.dataDir,
        platform: local.deps.platform,
        env: local.deps.env,
        userHome: local.deps.userHome,
        tempDir: local.deps.tempDir,
        ...(local.deps.resourcesDir ? { resourcesDir: local.deps.resourcesDir } : {}),
        ...(local.deps.aliasFileSystem ? { aliasFileSystem: local.deps.aliasFileSystem } : {}),
        ...(local.deps.proxy ? { proxy: local.deps.proxy } : {}),
        language: () => ctx.chat.currentLanguage(),
        optionsChanged: (key) => ctx.peer.emit("externalAgents.optionsChanged", key),
        statusChanged: (botId, status) =>
          ctx.peer.emit("externalAgents.statusChanged", { botId, status }),
      });
      void service.adapters
        .cleanStale()
        .catch(() =>
          ctx.logger.warn(
            JSON.stringify({ module: "external-agents", event: "adapter_cleanup_failed" }),
          ),
        );
      ctx.externalAgents.provide({
        kind: (botId) => service.bots.get(botId)?.agentId,
        run: (deps, run, text, bot, images) =>
          runExternalAgent(service, deps, run, text, bot, images),
        stepReadiness: (botId) => {
          const record = service.bots.get(botId);
          if (!record) return "unavailable";
          const isolation = service.isolation(record);
          return isolation === "unconfirmed"
            ? "unconfirmed"
            : isolation === "unavailable"
              ? "unavailable"
              : "ok";
        },
      });
      ctx.ports.provide<ExternalAgentReplayPort>(
        EXTERNAL_AGENT_REPLAY_PORT,
        createExternalAgentReplayPort({
          launch: {
            ...launchSecurity,
            dataDir: ctx.dataDir,
            platform: local.deps.platform,
            env: local.deps.env,
            userHome: local.deps.userHome,
            tempDir: local.deps.tempDir,
            ...(local.deps.resourcesDir ? { resourcesDir: local.deps.resourcesDir } : {}),
            ...(local.deps.aliasFileSystem ? { aliasFileSystem: local.deps.aliasFileSystem } : {}),
            ...(local.deps.proxy ? { proxy: local.deps.proxy } : {}),
            redactor: ctx.redactor,
          },
          version: ctx.version,
          adapters: service.adapters,
          confirmations: service.confirmations,
          logger: ctx.logger,
        }),
      );
      // Pi Bot's own Bots hand work to an agent Bot (delegate_to_agent).
      const releaseDelegationTools = delegationTools(ctx, service);
      const handle = <K extends Method>(
        method: K,
        action: (
          params: ExternalAgentMethodParams[K],
          context: RpcRequestContext,
        ) => Promise<ExternalAgentMethodResults[K]>,
      ) =>
        ctx.rpc.handle(method, async (params, context) => {
          try {
            return await action(params, context);
          } catch (error) {
            // Business refusals keep a stable code for the UI; everything else is the wrapper's.
            if (error instanceof AgentRunError) throw new RpcError(-32602, error.code);
            if (error instanceof AdapterInstallError) throw new RpcError(-32602, error.message);
            throw error;
          }
        });
      const bound = (botId: string) => {
        const record = service.bots.get(botId);
        if (!record) throw new RpcError(-32602, "Unknown agent Bot");
        return record;
      };

      const detected = (result: AgentDetection) => ctx.peer.emit("externalAgents.detected", result);
      handle("externalAgents.detect", (params) => service.detection(detected, !!params.refresh));
      handle("externalAgents.setWslScan", async ({ enabled }, request) => {
        requireLocal(request);
        const auditedBot = new BotsRepo(ctx.db).getMain()?.id;
        if (auditedBot) {
          local.approvals.audit.append({
            botId: auditedBot,
            kind: "permissions.changed",
            summary: enabled
              ? "Enabled read-only WSL agent detection / 已开启 WSL 外部 Agent 只读检测"
              : "Disabled WSL agent detection / 已关闭 WSL 外部 Agent 检测",
            detail: {
              toolName: "external_agent",
              reasonCode: enabled ? "wsl_scan_confirmed" : "wsl_scan_revoked",
              actor: "user",
              ...(request.origin ? { origin: request.origin.origin } : {}),
            },
          });
        }
        return service.setWslScan(enabled, detected);
      });
      handle("externalAgents.detectPreset", async (params) => ({
        installed:
          "presetId" in params
            ? await service.detectPreset(params.presetId)
            : await service.detectCommand(params.command),
      }));
      handle("externalAgents.list", async () => ({
        bots: service.bots.list().flatMap((record) => {
          const summary = service.summary(record);
          return summary ? [summary] : [];
        }),
      }));
      handle("externalAgents.checkStatus", async ({ botId, force }, { signal }) =>
        service.checkAccount(botId, signal, force),
      );
      handle("externalAgents.status", async ({ botId }) => {
        const status = service.accountStatus(botId);
        const record = bound(botId);
        const descriptor =
          record.agentId === "custom" ? undefined : agentDescriptor(record.agentId);
        const baseCommand = status.command ?? descriptor?.loginCommand ?? null;
        const command =
          record.wslDistro && baseCommand
            ? `wsl -d ${record.wslDistro} -- ${baseCommand}`
            : baseCommand;
        return { ...status, command };
      });
      handle("externalAgents.prewarm", async ({ botId, conversationId }, { signal }) => {
        const record = bound(botId);
        const bot = new BotsRepo(ctx.db).get(botId);
        if (bot?.kind !== "agent" || bot.archivedAt)
          throw new RpcError(-32602, "Unknown active agent Bot");
        // Only the Bot's own direct topic: group steps and routines take their folders and
        // permissions from the group or routine, which nothing before the turn can know.
        const conversation = new ConversationsRepo(ctx.db).get(conversationId);
        if (
          conversation?.kind !== "dm" ||
          conversation.botId !== botId ||
          conversation.archivedAt ||
          conversation.routineId
        )
          return { started: false };
        // The same resolution as a real turn, so the prewarmed process matches its signature.
        const context: ToolRunContext = {
          botId,
          conversationId,
          runId: "prewarm",
          messageId: "prewarm",
          signal,
          language: ctx.chat.currentLanguage(),
        };
        const place = await resolveRunWorkplace(local, context, signal).catch(() => undefined);
        if (
          !place?.boundary.writeRoots.length ||
          (place.boundary.location && place.boundary.location.target !== "local")
        )
          return { started: false };
        if (record.wslDistro) await service.refreshWslSandboxDistro(signal);
        const isolation = service.isolation(record);
        if (isolation === "unconfirmed" || isolation === "unavailable") return { started: false };
        const denyWriteRoots = agentDenyWriteRoots(
          local,
          place.boundary,
          isolation,
          record.wslDistro,
        );
        if (!denyWriteRoots) return { started: false };
        const policy = agentLaunchPolicy(runPermissions(local, context));
        // Prewarm starts the agent process ahead of the turn, so only an outright allow may do it.
        if (policy.decision !== "allow") {
          local.approvals.audit.append({
            botId,
            kind: "policy.denied",
            summary: "External agent prewarm refused / 外部 Agent 预热被拒绝",
            detail: { toolName: "external_agent", reasonCode: policy.reason },
          });
          return { started: false };
        }
        let started = false;
        try {
          started = await service.prewarm(record, {
            conversationId,
            cwd: place.cwd,
            writeRoots: place.boundary.writeRoots,
            denyWriteRoots,
            isolation,
            signal,
          });
        } catch (error) {
          if (error instanceof AgentStartError && error.code === "agent_login_required")
            service.rememberAccountStatus(botId, "login_required");
          else if (error instanceof AgentStartError && error.code === "agent_version_incompatible")
            service.rememberAccountStatus(botId, "version_incompatible");
          // Initialize success says nothing about account validity; other failures stay unknown.
          throw error;
        }
        if (started && service.accountStatus(botId).kind === "version_incompatible")
          service.rememberAccountStatus(botId, "unknown");
        if (started)
          local.approvals.audit.append({
            botId,
            kind: "external_agent.prewarmed",
            summary: "External agent prewarmed / 外部 Agent 已预热",
            detail: {
              toolName: "external_agent",
              externalAgent: {
                agentId: record.agentId,
                isolation,
                roots: place.boundary.writeRoots.length,
              },
            },
          });
        return { started };
      });
      handle("externalAgents.installAdapter", async ({ agentId }, { signal }) => {
        if (!isAdapterAgent(agentId)) throw new RpcError(-32602, "adapter_not_needed");
        await service.adapters.install(agentId, signal);
        ctx.logger.info(
          JSON.stringify({ module: "external-agents", event: "adapter_installed", agentId }),
        );
        return { version: service.adapters.manifest(agentId).version };
      });
      handle("externalAgents.removeAdapter", async ({ agentId }) => {
        if (!isAdapterAgent(agentId)) return { removed: false };
        // A running agent keeps its files open; stop every process of that agent first.
        for (const record of service.bots.list())
          if (record.agentId === agentId) await service.sessions.stopBot(record.botId);
        await service.adapters.remove(agentId);
        return { removed: true };
      });
      const windows = local.deps.platform === "win32";
      const subject = (agentId: ExternalAgentId, botId?: string) => {
        const record = botId ? service.bots.get(botId) : undefined;
        if (record?.wslDistro) {
          if (record.agentId !== agentId) throw new RpcError(-32602, "Unknown agent Bot");
          return service.confirmationKey(record);
        }
        if (windows && agentId !== "custom") return confirmationSubject({ agentId, custom: null });
        if (!record || record.agentId !== agentId) throw new RpcError(-32602, "Unknown agent Bot");
        return service.confirmationKey(record);
      };
      const requireLocal = (request: RpcRequestContext) => {
        if (!request.desktopRenderer || request.phone || request.origin?.origin !== "desktop")
          throw new RpcError(-32602, "agent_unisolated_local_only");
      };
      const requireConsent = (request: RpcRequestContext) => {
        requireLocal(request);
        if (service.strictSandbox()) throw new RpcError(-32602, "strict_sandbox_on");
      };
      const auditMode = (
        agentId: ExternalAgentId,
        botId: string | undefined,
        reasonCode: "user_confirmed" | "user_revoked" | "unisolated_no_ask_confirmed",
        request: RpcRequestContext,
      ) => {
        const auditedBot = botId ?? new BotsRepo(ctx.db).getMain()?.id;
        if (!auditedBot) return;
        const summaries = {
          user_confirmed: "External agent may run outside the sandbox / 外部 Agent 可在沙箱外运行",
          user_revoked:
            "External agent outside-sandbox permission revoked / 已撤销外部 Agent 的沙箱外运行许可",
          unisolated_no_ask_confirmed:
            "External agent outside the sandbox without asking confirmed / 已确认外部 Agent 在沙箱外不询问就执行",
        };
        const origin = request.origin;
        local.approvals.audit.append({
          botId: auditedBot,
          kind: "permissions.changed",
          summary: summaries[reasonCode],
          detail: {
            toolName: "external_agent",
            externalAgent: { agentId, isolation: "unisolated" },
            reasonCode,
            actor: "user",
            ...(origin ? { origin: origin.origin } : {}),
            ...(origin?.originDeviceId ? { originDeviceId: origin.originDeviceId } : {}),
          },
        });
      };
      const changed = (botId: string) => {
        ctx.peer.emit("externalAgents.optionsChanged", { botId });
        ctx.peer.emit("bots.changed", { botId, reason: "updated" });
        ctx.peer.emit("sidebar.changed", { conversationKey: `dm:${botId}` });
      };
      const affected = (agentId: ExternalAgentId, botId?: string) => {
        const single = botId ? service.bots.get(botId) : undefined;
        if (single?.wslDistro) return [single];
        return windows && agentId !== "custom"
          ? service.bots.list().filter((record) => record.agentId === agentId && !record.wslDistro)
          : botId
            ? [bound(botId)]
            : [];
      };
      const enable = (
        key: string,
        agentId: ExternalAgentId,
        botId: string | undefined,
        request: RpcRequestContext,
        dangerConfirmed?: true,
      ) => {
        requireConsent(request);
        if (service.confirmations.confirmed(key)) return false;
        const dangerous = affected(agentId, botId).some((record) =>
          service.hasNoAskPreference(record),
        );
        if (dangerous && !dangerConfirmed) throw new RpcError(-32602, "agent_unisolated_danger");
        transaction(ctx.db, () => {
          service.confirmations.confirm(key);
          auditMode(agentId, botId, "user_confirmed", request);
          if (dangerous) auditMode(agentId, botId, "unisolated_no_ask_confirmed", request);
        });
        return true;
      };
      handle(
        "externalAgents.confirmUnisolated",
        async ({ agentId, botId, dangerConfirmed }, request) => {
          requireConsent(request);
          if (enable(subject(agentId, botId), agentId, botId, request, dangerConfirmed)) {
            for (const record of affected(agentId, botId)) {
              await service.sessions.retireBot(record.botId);
              changed(record.botId);
            }
          }
          return { confirmed: true };
        },
      );
      handle("externalAgents.revokeUnisolated", async ({ agentId, botId }, request) => {
        const revoked = transaction(ctx.db, () => {
          const revoked = service.confirmations.revoke(subject(agentId, botId));
          if (revoked) auditMode(agentId, botId, "user_revoked", request);
          return revoked;
        });
        if (revoked)
          for (const record of affected(agentId, botId)) {
            if (windows) await service.sessions.stopBot(record.botId);
            else await service.sessions.retireBot(record.botId);
            changed(record.botId);
          }
        return { revoked };
      });
      handle("externalAgents.restart", async ({ botId }, request) => {
        requireLocal(request);
        bound(botId);
        await service.sessions.stopBot(botId);
        return { stopped: true };
      });
      handle("externalAgents.createBot", async (params, request) => {
        if (params.program) requireLocal(request);
        if (params.confirmUnisolated) requireConsent(request);
        const confirm = (record: AgentBotRecord) => {
          // Bot creation owns this transaction, so a failed confirmation leaves no partial Bot.
          enable(
            service.confirmationKey(record),
            record.agentId,
            record.botId,
            request,
            params.dangerConfirmed,
          );
        };
        const bot = await service.createBot(params, params.confirmUnisolated ? confirm : undefined);
        ctx.bots.introduce(bot.id);
        ctx.peer.emit("bots.changed", { botId: bot.id, reason: "created" });
        ctx.peer.emit("sidebar.changed", { conversationKey: `dm:${bot.id}` });
        return { botId: bot.id };
      });
      handle("externalAgents.setMemorySharing", async ({ botId, enabled, scope = "user" }) => {
        const record = bound(botId);
        const bot = new BotsRepo(ctx.db).get(botId);
        if (!bot || bot.archivedAt || bot.kind !== "agent")
          throw new RpcError(-32602, "Unknown active agent Bot");
        const key = scope === "scoped" ? "shareScopedMemory" : "shareUserMemory";
        if ((service.bots.defaults(botId).preferences[key] === true) === enabled)
          return { enabled };
        transaction(ctx.db, () => {
          service.bots.setDefault(botId, { [key]: enabled });
          local.approvals.audit.append({
            botId,
            kind: "permissions.changed",
            summary:
              scope === "scoped"
                ? "External agent scoped memory sharing changed / 外部 Agent 范围记忆共享已更改"
                : "External agent user memory sharing changed / 外部 Agent 关于你的记忆共享已更改",
            detail: {
              toolName: "external_agent",
              reasonCode:
                scope === "scoped"
                  ? enabled
                    ? "scoped_memory_shared"
                    : "scoped_memory_unshared"
                  : enabled
                    ? "user_memory_shared"
                    : "user_memory_unshared",
              externalAgent: { agentId: record.agentId },
            },
          });
        });
        ctx.peer.emit("bots.changed", { botId, reason: "updated" });
        return { enabled };
      });
      handle("externalAgents.chooseProgram", async ({ botId, program }, request) => {
        requireLocal(request);
        await service.chooseProgram(bound(botId), program, request.signal);
        return { saved: true };
      });
      handle("externalAgents.bot", async ({ botId }, { signal }) => {
        const record = bound(botId);
        if (record.wslDistro) await service.refreshWslSandboxDistro(signal);
        const summary = service.summary(record);
        if (!summary) throw new RpcError(-32602, "Unknown agent Bot");
        const chosenProgram = service.chosenProgram(botId);
        if (record.wslDistro && service.knownAgent(record.agentId)) {
          const wslInstalls = await findWslAgentInstallations(
            {
              platform: local.deps.platform,
              dataDir: ctx.dataDir,
              env: local.deps.env,
            },
            record.wslDistro,
            record.agentId,
            signal,
          );
          const installations = wslInstalls.map(({ program, version }) => ({ program, version }));
          const active = chosenProgram
            ? installations.find((item) => item.program === chosenProgram)
            : installations[0];
          const descriptor = agentDescriptor(record.agentId);
          const adapter = isAdapterAgent(record.agentId)
            ? {
                version: service.adapters.manifest(record.agentId).version,
                bytes: descriptor.launch.kind === "adapter" ? descriptor.launch.adapter.bytes : 0,
                installed: await service.adapters.installed(record.agentId),
              }
            : null;
          return {
            bot: summary,
            isolation: service.isolation(record),
            strictSandbox: service.strictSandbox(),
            unisolatedNeedsDangerConfirmation: service.hasNoAskPreference(record),
            detected: {
              agentId: record.agentId,
              installed: !!active,
              program: active?.program ?? null,
              version: active?.version ?? null,
              adapter,
              confirmedUnisolated: summary.confirmedUnisolated,
            },
            installations,
            chosenProgram,
            allowances: await service.allowanceView(record, signal),
          };
        }
        const installations = service.knownAgent(record.agentId)
          ? await service.installations(record.agentId, signal)
          : undefined;
        return {
          bot: summary,
          isolation: service.isolation(record),
          strictSandbox: service.strictSandbox(),
          unisolatedNeedsDangerConfirmation: service.hasNoAskPreference(record),
          detected:
            service.knownAgent(record.agentId) && installations
              ? await service.detectOne(record.agentId, signal, undefined, {
                  program: chosenProgram,
                  installations,
                })
              : null,
          ...(installations ? { installations, chosenProgram } : {}),
          allowances: await service.allowanceView(record, signal),
        };
      });
      handle("externalAgents.sessionOptions", async ({ botId, conversationId }) => {
        const record = bound(botId);
        service.refreshDefaultOptions(record);
        const descriptor =
          record.agentId === "custom" ? undefined : agentDescriptor(record.agentId);
        return {
          ...service.options(botId, conversationId),
          acceptsImages: service.acceptsImages(botId),
          unisolated:
            service.isolation(record) === "unisolated" || service.sessions.hasUnisolated(botId),
          loading: service.isRefreshingOptions(botId),
          notices: [
            ...(descriptor?.codexCommandApprovals && service.isolation(record) === "sandbox"
              ? ["codex_command_approvals" as const]
              : []),
            ...(service.modeNeedsConfirmation(botId, conversationId)
              ? ["no_ask_mode_reset" as const]
              : []),
          ],
        };
      });
      handle(
        "externalAgents.setOption",
        async (
          { botId, conversationId, kind, configId, value, confirmed, dangerConfirmed },
          request,
        ) => {
          const record = bound(botId);
          const before = kind === "mode" ? service.options(botId, conversationId).mode : null;
          let dangerous = false;
          const authorizeNoAsk = () => {
            if (
              service.isolation(record) !== "unisolated" &&
              !service.sessions.hasUnisolated(botId)
            )
              return;
            requireConsent(request);
            if (!dangerConfirmed) throw new RpcError(-32602, "agent_unisolated_danger");
            dangerous = true;
          };
          const result = await service.setOption(
            botId,
            conversationId,
            { kind, value, ...(configId ? { configId } : {}), ...(confirmed ? { confirmed } : {}) },
            request.signal,
            authorizeNoAsk,
          );
          if (dangerous) auditMode(record.agentId, botId, "unisolated_no_ask_confirmed", request);
          // A mode decides whether the agent still asks Pi Bot before acting: every switch is
          // evidence. Mode ids and the confirmation only; existing kind and fields, so an older
          // phone still reads the audit list.
          if (kind === "mode" && before?.current !== value) {
            const noAsk = isNoAskMode(record.agentId, value);
            local.approvals.audit.append({
              botId,
              kind: "permissions.changed",
              summary: noAsk
                ? "External agent no-ask mode confirmed / 外部 Agent 切到不逐条询问的模式（已确认）"
                : "External agent mode changed / 外部 Agent 切换了模式",
              detail: {
                toolName: "external_agent",
                externalAgent: { agentId: record.agentId, actionKind: "mode" },
                target: `${(before?.current ?? "").slice(0, 90)} → ${value.slice(0, 90)}`,
                reasonCode: noAsk ? "no_ask_mode_confirmed" : "mode_changed",
                actor: "user",
                ...(conversationId ? { conversationId } : {}),
              },
            });
          }
          return result;
        },
      );
      // Maintainers 2026-11-14: detection runs once in the background after start, so New Bot's
      // 外部 Agent tab shows results at once. Off the window-first path and the startup chain;
      // no periodic poll (opening the tab refreshes).
      let warm: ReturnType<typeof setTimeout> | undefined;
      return {
        start: () => {
          // A crashed or quit run's empty placeholders (Linux), before any agent starts again.
          if (local.deps.platform === "linux")
            void cleanupAgentPlaceholders(agentPlaceholderLedger(ctx.dataDir)).catch(() =>
              ctx.logger.warn(
                JSON.stringify({ module: "external-agents", event: "placeholder_cleanup_failed" }),
              ),
            );
          if (local.deps.platform === "win32")
            void service
              .refreshWslSandboxDistro(AbortSignal.timeout(10_000))
              .catch(() => undefined);
          warm = setTimeout(() => {
            service.refreshDetection(detected).catch(() => {
              if (warm)
                ctx.logger.warn(
                  JSON.stringify({ module: "external-agents", event: "detect_failed" }),
                );
            });
          }, WARM_DETECTION_MS);
          warm.unref?.();
        },
        stop: () => {
          if (warm) clearTimeout(warm);
          warm = undefined;
          releaseDelegationTools();
          return service.dispose();
        },
      };
    },
  };
}
