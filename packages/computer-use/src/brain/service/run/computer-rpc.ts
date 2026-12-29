import type { RegisterRpc } from "@pibot/brain/kit";
import {
  type ComputerPermissions,
  type ComputerStatus,
  computerCardText,
  narrowestComputerAnswer,
  RpcError,
  RpcErrorCodes,
  sameAppId,
} from "@pibot/computer-use-contract/full";
import {
  AppBlocklistRepo,
  ApprovalsRepo,
  BotComputerAlwaysRepo,
  BotsRepo,
  ComputerGrantsRepo,
  ComputerSettingsRepo,
  GroupComputerAlwaysRepo,
  GroupsRepo,
  transaction,
} from "@pibot/storage";
import type { ComputerContext } from "../../context.ts";

const HOST_TIMEOUT_MS = 15_000;
// Installed-app enumeration on cold Windows machines runs off the main thread with a 20 s worker
// timeout; allow slightly longer here so the host's structured timeout result reaches the UI.
const INSTALLED_APPS_TIMEOUT_MS = 25_000;

function hostPane<K extends ComputerPermissions["items"][number]["kind"]>(pane: K) {
  return (
    {
      accessibility: "accessibility",
      screen: "screenRecording",
      automation: "automation",
      input: "inputMonitoring",
    } as const
  )[pane];
}

function permissions(
  platform: ComputerPermissions["platform"],
  status: ComputerStatus | undefined,
): ComputerPermissions {
  if (!status)
    return { platform, available: false, unavailableReason: "driver_missing", items: [] };
  const map = (value: ComputerStatus["permissions"]["accessibility"]) =>
    value === "ask_per_app" ? "unknown" : value === "not_needed" ? "not_required" : value;
  const items: ComputerPermissions["items"] = [
    { kind: "accessibility", status: map(status.permissions.accessibility) },
    { kind: "screen", status: map(status.permissions.screenRecording) },
    { kind: "automation", status: map(status.permissions.automation) },
  ];
  if (status.permissions.inputMonitoring !== "not_needed")
    items.push({ kind: "input", status: map(status.permissions.inputMonitoring) });
  const reason = status.unavailableReason?.toLowerCase() ?? "";
  return {
    platform: status.platform,
    available: status.available,
    unavailableReason: status.available
      ? null
      : reason === "permission_missing"
        ? "permission_missing"
        : reason.includes("session")
          ? "non_interactive_session"
          : reason.includes("wayland")
            ? "wayland_limited"
            : reason.includes("unsupported")
              ? "unsupported_platform"
              : "driver_missing",
    items,
    ...(status.inputPath ? { inputPath: status.inputPath } : {}),
    ...(status.liveCaptureSupported ? { liveCaptureSupported: true } : {}),
  };
}

/**
 * Business methods for operating the computer, registered through brain's single RPC
 * wrapper (validation, redacted logging, error mapping). Steps and screenshots belong to the tool
 * execution.
 */
export function registerComputerRpc(handle: RegisterRpc, local: ComputerContext) {
  const { db } = local.deps;
  const gate = local.computerGrants;
  const approvals = new ApprovalsRepo(db);
  const host = () => {
    const value = local.deps.host.computer;
    if (!value) throw new RpcError(RpcErrorCodes.unsupported, "computer_unsupported");
    return value;
  };
  const signal = () =>
    AbortSignal.any([local.shutdown.signal, AbortSignal.timeout(HOST_TIMEOUT_MS)]);
  const requireBot = (botId: string) => {
    const bot = new BotsRepo(db).get(botId);
    if (!bot || bot.archivedAt) throw new RpcError(-32602, "Unknown active Bot");
    return bot;
  };
  const audit = (
    botId: string,
    kind: "grant.created" | "grant.revoked",
    programs: string[],
    groupId?: string,
  ) =>
    local.approvals.audit.append({
      botId,
      kind,
      summary:
        kind === "grant.created"
          ? "Computer always-list set / 已设置操作电脑的总是允许清单"
          : "Computer always-list cleared / 已清除操作电脑的总是允许清单",
      detail: {
        category: "computer",
        programs,
        actor: "user",
        reasonCode: "computer_always",
        ...(groupId ? { groupId } : {}),
      },
    });

  handle("computer.appChoice.get", ({ messageId }, { desktopRenderer }) => {
    if (!desktopRenderer) throw new RpcError(-32601, "method_unavailable");
    return gate.appChoices.get(messageId);
  });
  handle("computer.appChoice.pick", (params, { desktopRenderer, signal }) => {
    if (!desktopRenderer) throw new RpcError(-32601, "method_unavailable");
    return gate.appChoices.pick(params, signal);
  });
  handle("computer.grant.resolve", (params, context) => {
    const { phone, source, desktopMain, signal } = context;
    // By voice only a no of the person at this computer; a yes takes a click.
    if ("spoken" in params && params.spoken) {
      if (phone || source || desktopMain || params.decision !== "deny")
        throw new RpcError(RpcErrorCodes.invalidParams, "approval_requires_card");
      return local.approvals.refuseSpoken(params.approvalId, params.spoken.read, () =>
        gate.resolve(params, "user", signal),
      );
    }
    // On the live island there is nothing to choose: only the narrowest yes.
    if (desktopMain && params.decision === "allow") {
      const approval = approvals.get(params.approvalId);
      const narrowest = approval && narrowestComputerAnswer(approval);
      if (
        !narrowest ||
        !computerCardText(approval) ||
        params.duration !== narrowest.duration ||
        params.always ||
        params.preauthorize ||
        params.allowCoordinates ||
        !params.foregroundAsk ||
        new Set(params.apps).size !== narrowest.apps.length ||
        params.apps.some((id: string) => !narrowest.apps.some((app) => sameAppId(app, id)))
      )
        throw new RpcError(RpcErrorCodes.invalidParams, "approval_requires_card");
    }
    // An editor's "Allow once" (ACP) is one decision for this task: no always-list, no routine
    // pre-authorization, no longer window, and only apps the card itself offered.
    if (
      source === "acp" &&
      params.decision === "allow" &&
      (params.duration !== "task" || params.always || params.preauthorize)
    )
      throw new RpcError(RpcErrorCodes.invalidParams, "approval_changed");
    if ((phone || source === "acp") && params.decision === "allow") {
      const approval = approvals.get(params.approvalId);
      const offered = approval?.computer?.apps;
      const wantsAlways = params.always || params.duration === "always";
      if (
        !offered ||
        (wantsAlways && approval?.routineRunId && !approval?.canPreauthorize) ||
        (params.preauthorize && !approval?.canPreauthorize) ||
        params.apps.some(
          (id: string) => !offered.some((app) => sameAppId(app.id, id) && !app.blocked),
        )
      )
        throw new RpcError(RpcErrorCodes.invalidParams, "approval_changed");
    }
    return gate.resolve(params, "user", signal);
  });
  handle("computer.grants", async ({ botId, runId, before, limit }) =>
    new ComputerGrantsRepo(db).list(
      { ...(botId ? { botId } : {}), ...(runId ? { runId } : {}) },
      { ...(before ? { before } : {}), ...(limit ? { limit } : {}) },
    ),
  );
  handle("computer.stop", async ({ botId }) => {
    await gate.stop(botId);
    return { ok: true };
  });
  handle("computer.pause", async ({ botId, by, runId, everything, holdId }) => {
    if (everything && runId) gate.runs.standStill(botId, runId);
    gate.runs.pause(botId, true, by, false, runId, holdId);
    return { ok: true };
  });
  handle("computer.resume", async ({ botId, by, said, runId, holdId, lost }) => {
    gate.runs.pause(botId, false, by, said, runId, holdId, lost);
    return { ok: true };
  });
  handle("computer.handoff.resolve", async ({ id, action }) => {
    local.computerHandoff.resolve(id, action);
    return { ok: true };
  });
  handle(
    "computer.foreground.resolve",
    async ({ requestId, allow, skipFutureAsk }, { phone, source }) => {
      // An editor's answer is not a click inside desktop Pi Bot (that one resets the idle clock),
      // and it allows this step only: "don't ask again for this app" stays a desktop choice.
      const remote = phone || source === "acp";
      gate.runs.foregroundResolve(requestId, allow, !remote, !remote && skipFutureAsk === true);
      return { ok: true };
    },
  );
  handle("computer.status", async (_params, { phone }) => {
    const states = [...gate.runs.map.values()].map((run) => gate.runs.state(run));
    if (!phone) return [...states, ...gate.runs.dispatchHolds()].slice(-200);
    return states
      .filter((state) => state.foreground?.status === "asking")
      .slice(0, 50)
      .map((state) => ({ ...state, grant: null }));
  });
  handle("computer.permissions", async () => {
    const value = local.deps.host.computer;
    let status: ComputerStatus | undefined;
    try {
      status = value ? await value.call("host.computer.status", {}, signal()) : undefined;
    } catch (error) {
      if (!(error instanceof RpcError) || error.code !== RpcErrorCodes.unsupported) throw error;
    }
    return permissions(local.deps.platform, status);
  });
  handle("computer.openSystemSettings", async ({ pane }) => {
    await host().call("host.computer.openSystemSettings", { pane: hostPane(pane) }, signal());
    return { ok: true };
  });
  handle("computer.resetPermissions", async ({ pane }) => {
    const result = await host().call(
      "host.computer.resetPermissions",
      { ...(pane ? { pane: hostPane(pane) } : {}) },
      AbortSignal.any([local.shutdown.signal, AbortSignal.timeout(30_000)]),
    );
    const botId = new BotsRepo(db).getMain()?.id ?? new BotsRepo(db).list()[0]?.id;
    if (botId) {
      local.approvals.audit.append({
        botId,
        kind: "permissions.changed",
        summary: result.ok
          ? "Computer system permissions reset / 已重置操作电脑的系统授权"
          : "Computer system permissions reset failed / 重置操作电脑的系统授权失败",
        detail: {
          category: "computer",
          actor: "user",
          reasonCode: result.ok
            ? "computer_permissions_reset"
            : "computer_permissions_reset_failed",
          ...(result.reset.length ? { fields: result.reset } : {}),
          ...(result.errorCode ? { target: result.errorCode } : {}),
        },
      });
    }
    return result;
  });
  handle("computer.installedApps", async () => {
    const result = await host().call(
      "host.computer.installedApps",
      {},
      AbortSignal.any([local.shutdown.signal, AbortSignal.timeout(INSTALLED_APPS_TIMEOUT_MS)]),
    );
    return result.supported
      ? {
          supported: true as const,
          truncated: result.truncated,
          apps: result.apps.map(({ id, name, category }) => ({
            id,
            name,
            ...(category ? { category } : {}),
          })),
        }
      : result;
  });
  handle("computer.always.get", async ({ botId, groupId }) => {
    if (groupId) {
      if (!new GroupsRepo(db).get(groupId)) throw new RpcError(-32602, "Unknown group");
      return new GroupComputerAlwaysRepo(db).get(groupId);
    }
    if (!botId) throw new RpcError(-32602, "Missing permission scope");
    requireBot(botId);
    return new BotComputerAlwaysRepo(db).get(botId);
  });
  handle("computer.always.set", async ({ botId, groupId, apps }) => {
    if (groupId) {
      const group = new GroupsRepo(db).get(groupId);
      if (!group) throw new RpcError(-32602, "Unknown group");
      if (new AppBlocklistRepo(db).blockedAmong(apps.map((app: { id: string }) => app.id)).size)
        throw new RpcError(-32602, "computer_app_blocked");
      const value = transaction(db, () => {
        const saved = new GroupComputerAlwaysRepo(db).set(groupId, apps);
        audit(
          group.coordinatorBotId,
          "grant.created",
          saved.apps.map((app) => app.id),
          groupId,
        );
        return saved;
      });
      await local.permissionsChanged(groupId);
      return value;
    }
    if (!botId) throw new RpcError(-32602, "Missing permission scope");
    requireBot(botId);
    // The repository rejects blocklisted apps in the same transaction.
    if (new AppBlocklistRepo(db).blockedAmong(apps.map((app: { id: string }) => app.id)).size)
      throw new RpcError(-32602, "computer_app_blocked");
    const value = new BotComputerAlwaysRepo(db).set(botId, apps);
    audit(
      botId,
      "grant.created",
      value.apps.map((app) => app.id),
    );
    return value;
  });
  handle("computer.always.clear", async ({ botId, groupId }) => {
    if (groupId) {
      const group = new GroupsRepo(db).get(groupId);
      if (!group) throw new RpcError(-32602, "Unknown group");
      const repo = new GroupComputerAlwaysRepo(db);
      transaction(db, () => {
        const previous = repo.get(groupId);
        if (repo.clear(groupId))
          audit(
            group.coordinatorBotId,
            "grant.revoked",
            previous?.apps.map((app) => app.id) ?? [],
            groupId,
          );
      });
      await local.permissionsChanged(groupId);
      return { ok: true as const };
    }
    if (!botId) throw new RpcError(-32602, "Missing permission scope");
    requireBot(botId);
    const repo = new BotComputerAlwaysRepo(db);
    const previous = repo.get(botId);
    if (repo.clear(botId) && previous)
      audit(
        botId,
        "grant.revoked",
        previous.apps.map((app) => app.id),
      );
    return { ok: true };
  });
  handle("computer.blocklist.list", async () => new AppBlocklistRepo(db).listWithRemoved());
  handle("computer.blocklist.add", async ({ app }) => {
    let entry: ReturnType<AppBlocklistRepo["add"]>;
    try {
      entry = new AppBlocklistRepo(db).add(app);
    } catch (error) {
      if (error instanceof TypeError) throw new RpcError(-32602, "computer_app_unblockable");
      throw error;
    }
    local.deps.logger.info("computer blocklist changed action=add");
    await gate.mirrorBlocklist();
    return entry;
  });
  handle("computer.blocklist.remove", async ({ appId }) => {
    if (!new AppBlocklistRepo(db).remove(appId))
      throw new RpcError(-32602, "computer_app_not_removable");
    local.deps.logger.info("computer blocklist changed action=remove");
    await gate.mirrorBlocklist();
    return { ok: true };
  });
  handle("computer.settings.get", async () => new ComputerSettingsRepo(db).get());
  handle("computer.settings.set", async (params) => new ComputerSettingsRepo(db).set(params));
  handle("computer.settings.liveCapture", async ({ enabled }) => {
    const settings = new ComputerSettingsRepo(db).set({ liveCapture: enabled });
    local.deps.logger.info(`computer live capture changed enabled=${enabled}`);
    // Awaited so that "off" is only confirmed once a running capture has been told to stop.
    await gate.mirrorLiveCapture();
    return settings;
  });
  handle("computer.settings.stopKey", async ({ key }) => {
    const host = local.deps.host.computerGuard;
    if (!host) return { saved: false };
    const available = await host.call(
      "host.computerGuard.testStopKey",
      { key },
      AbortSignal.timeout(5000),
    );
    if (!available) return { saved: false };
    new ComputerSettingsRepo(db).set({ stopKey: key });
    gate.runs.guard.changed();
    return { saved: true };
  });
}
