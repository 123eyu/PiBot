import { mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { phoneFallbackTexts } from "@pibot/brain/kit";
import {
  JUDGMENT_PHONE_PORT,
  type JudgmentPhonePort,
  type Methods,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol";
import {
  OFFLINE_FALLBACK_ROUTINES,
  type OfflineDraft,
  type OfflineFallbackData,
  type OfflineFallbackRoutine,
  type OfflineSearchProvider,
  OfflineSearchProviderSchema,
} from "@pibot/remote-contract";
import {
  AuditRepo,
  BotsRepo,
  ConversationsRepo,
  GrantsRepo,
  GroupsRepo,
  PermissionsRepo,
  SearchSettingsRepo,
} from "@pibot/storage";
import type { RemoteOfflineRepo } from "../../store/index.ts";
import type { RemoteResources } from "../runtime/context.ts";
import { digest } from "./models.ts";
import type { OfflineSnapshots } from "./snapshot.ts";

/** Calls into the brain's own methods, as this phone (the gateway's loopback). */
export type FallbackDispatch = (
  method: keyof typeof Methods,
  params: unknown,
  signal: AbortSignal,
) => Promise<unknown>;
/** Planned runs the phone may carry on with: today and the next two days, on this computer's clock. */
const PLANNED_DAYS = 3;
const shareKey = (deviceId: string) => `remote.offline.searchShare:${deviceId}`;
const judgmentShareKey = (deviceId: string) => `remote.offline.judgmentShare:${deviceId}`;
const draftName = (draft: OfflineDraft) => {
  const stamp = draft.createdAt.slice(0, 16).replace(/[-:T]/g, "");
  const slug = draft.title
    .replace(/[\p{Cc}<>:"/\\|?*]/gu, " ")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[. ]+$/, "")
    .slice(0, 60);
  return `${stamp}-${slug || "draft"}`;
};

/**
 * What a fallback-capable phone gets to stand in for its hosts (routines, group coordinators,
 * website decisions, the search service and, only once the person ticked 「也给手机用」, its key),
 * and the drafts it writes meanwhile. The search key follows the model keys' rules: it travels
 * only over this phone's session in answer to its own request, never into logs; unsharing,
 * revoking or unpairing makes the phone drop it.
 */
export class OfflineFallback {
  constructor(
    private readonly r: RemoteResources,
    private readonly repo: RemoteOfflineRepo,
    private readonly snapshots: OfflineSnapshots,
  ) {}
  private get db() {
    return this.r.ctx.db;
  }
  searchShared(deviceId: string) {
    return (
      this.db.prepare("SELECT value FROM settings WHERE key=?").get(shareKey(deviceId))?.value ===
      "true"
    );
  }
  setSearchShared(deviceId: string, shared: boolean) {
    if (shared)
      this.db
        .prepare(
          "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        )
        .run(shareKey(deviceId), "true");
    else this.db.prepare("DELETE FROM settings WHERE key=?").run(shareKey(deviceId));
  }
  judgmentPort() {
    return this.r.ctx.ports.get<JudgmentPhonePort>(JUDGMENT_PHONE_PORT);
  }
  judgmentShared(deviceId: string) {
    return (
      this.db.prepare("SELECT value FROM settings WHERE key=?").get(judgmentShareKey(deviceId))
        ?.value === "true"
    );
  }
  judgmentView(deviceId: string) {
    const state = this.judgmentPort()?.state();
    return { hasKey: state?.hasKey ?? false, shared: this.judgmentShared(deviceId) };
  }
  setJudgmentShared(deviceId: string, shared: boolean) {
    if (shared) {
      if (!this.judgmentPort()?.state().hasKey)
        throw new RpcError(RpcErrorCodes.invalidParams, "judgment_key_unavailable");
      this.db
        .prepare(
          "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        )
        .run(judgmentShareKey(deviceId), "true");
    } else this.db.prepare("DELETE FROM settings WHERE key=?").run(judgmentShareKey(deviceId));
  }
  private judgment(deviceId: string): OfflineFallbackData["judgment"] {
    const state = this.judgmentPort()?.state();
    if (!state) return undefined;
    return {
      enabled: state.enabled,
      scenarioEnabled: state.scenarioEnabled,
      shared: state.hasKey && this.judgmentShared(deviceId),
      threshold: state.threshold,
    };
  }
  /**
   * The key leaves this computer only while the phone could actually use it: shared with this
   * phone, Jev on and the phone fallback scenario on. Turning either off clears the phone's copy.
   */
  private deliverable(judgment: OfflineFallbackData["judgment"]) {
    return !!judgment?.shared && judgment.enabled && judgment.scenarioEnabled;
  }
  private async judgmentKey(deviceId: string) {
    if (!this.deliverable(this.judgment(deviceId))) return undefined;
    let key: string | undefined;
    try {
      key = await this.judgmentPort()?.key();
    } catch {
      // A temporarily locked secret store must not prevent syncing updated consent.
      this.r.ctx.logger.warn("judgment_phone_key_unavailable");
      return undefined;
    }
    // The consent might have been withdrawn while the secret store was answering.
    if (!key || !this.deliverable(this.judgment(deviceId))) return undefined;
    this.r.devices.active(deviceId);
    this.r.ctx.redactor.add(key);
    return { key, digest: digest(JSON.stringify(["judgment", key])) };
  }
  /** Revoke / unpair: inside the caller's transaction. */
  clear(deviceId: string) {
    this.setSearchShared(deviceId, false);
    this.setJudgmentShared(deviceId, false);
  }
  /** The configured search service a phone can call with a key (keyless ones scrape pages). */
  searchProvider(): OfflineSearchProvider | null {
    const config = new SearchSettingsRepo(this.db).get();
    const provider = OfflineSearchProviderSchema.safeParse(config?.provider);
    if (!provider.success) return null;
    return this.r.ctx.secrets.has(`search:${provider.data}`, "apiKey") ? provider.data : null;
  }
  private async searchKey() {
    const provider = this.searchProvider();
    if (!provider) return undefined;
    const key = await this.r.ctx.secrets.get(`search:${provider}`, "apiKey");
    if (!key) return undefined;
    this.r.ctx.redactor.add(key);
    return { provider, key, digest: digest(JSON.stringify(["search", provider, key])) };
  }
  private web(): OfflineFallbackData["web"] {
    const settings = new PermissionsRepo(this.db).get();
    const grants = new GrantsRepo(this.db);
    return {
      domains: settings.network.domains.slice(0, 200),
      bots: this.snapshots
        .activeBots()
        .filter((bot) => bot.kind !== "agent")
        .map((bot) => ({
          botId: bot.id,
          level: bot.permissionOverrides?.web ?? settings.levels.web,
          read: grants
            .list({ botId: bot.id, limit: 200 })
            .some((grant) => grant.category === "web" && grant.scope.kind === "web_read"),
        })),
    };
  }
  private async routines(
    dispatch: FallbackDispatch,
    offline: ReadonlySet<string>,
    signal: AbortSignal,
  ): Promise<OfflineFallbackRoutine[]> {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const due = new Map<string, string[]>();
    for (let offset = 0; offset < PLANNED_DAYS; offset++) {
      const day = new Date(Date.now() + offset * 86_400_000);
      const date = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(day);
      const page = (await dispatch("routines.planned", { date, timezone, limit: 200 }, signal)) as {
        points: { at: string; routineId: string }[];
      };
      for (const point of page.points) {
        if (Date.parse(point.at) < Date.now()) continue;
        const list = due.get(point.routineId) ?? [];
        if (list.length < 24) list.push(point.at);
        due.set(point.routineId, list);
      }
    }
    const list = (await dispatch("routines.list", { limit: 200 }, signal)) as {
      id: string;
      botId: string;
      name: string;
      instructions: string;
      enabled: boolean;
      deletedAt: string | null;
      autoApprove?: boolean;
      workflow: unknown;
      topicConversationId: string;
    }[];
    return list
      .filter(
        (routine) =>
          routine.enabled &&
          !routine.deletedAt &&
          offline.has(routine.botId) &&
          due.has(routine.id),
      )
      .slice(0, OFFLINE_FALLBACK_ROUTINES)
      .map((routine) => ({
        id: routine.id,
        botId: routine.botId,
        name: routine.name,
        instructions: this.r.ctx.redactor.redact(routine.instructions).slice(0, 4000),
        topicId: routine.topicConversationId,
        due: (due.get(routine.id) ?? []).sort(),
        autoApprove: routine.autoApprove === true,
        workflow: routine.workflow !== null,
      }));
  }
  private groups() {
    const bots = new BotsRepo(this.db);
    return new GroupsRepo(this.db)
      .list({ limit: 50 })
      .filter((group) => !group.archivedAt)
      .map((group) => ({
        id: group.id,
        name: group.name.slice(0, 80),
        coordinatorId: group.coordinatorBotId,
        topicId: group.conversationId,
        members: group.members.slice(0, 50).flatMap((member) => {
          const bot = bots.get(member.botId);
          return bot && !bot.archivedAt
            ? [{ botId: bot.id, name: bot.name.slice(0, 80), agent: bot.kind === "agent" }]
            : [];
        }),
      }));
  }
  async pull(
    deviceId: string,
    params: {
      ifVersion?: string;
      searchDigest?: string;
      judgmentDigest?: string;
      judgmentExpired?: true;
    },
    dispatch: FallbackDispatch | undefined,
    signal: AbortSignal,
    judgmentFallback: boolean,
  ) {
    const offline = this.snapshots.enabled(deviceId);
    const body: Omit<OfflineFallbackData, "version"> = {
      rules: phoneFallbackTexts(this.snapshots.language()),
      web: this.web(),
      search: { provider: this.searchProvider(), shared: this.searchShared(deviceId) },
      // Without the loopback (an embedding without the phone gateway) routines stay on hosts.
      routines: dispatch ? await this.routines(dispatch, offline, signal) : [],
      groups: this.groups(),
    };
    signal.throwIfAborted();
    const key = body.search.shared ? await this.searchKey() : undefined;
    const judgmentKey = judgmentFallback ? await this.judgmentKey(deviceId) : undefined;
    // Compute this after the async reads so the consent accompanying a delivery is current.
    const judgment = judgmentFallback ? this.judgment(deviceId) : undefined;
    if (judgment) body.judgment = judgment;
    signal.throwIfAborted();
    this.r.devices.active(deviceId);
    const version = digest(JSON.stringify(body));
    const sendKey = key && key.digest !== params.searchDigest;
    if (sendKey)
      new AuditRepo(this.db, this.r.ctx.redactor).append({
        botId: new BotsRepo(this.db).getMain()?.id ?? "",
        kind: "remote.changed",
        summary: "Phone direct model use / 手机直接用模型",
        detail: {
          actor: "automatic",
          deviceId,
          target: "remote.offline",
          reasonCode: "search_key_sent",
        },
      });
    if (judgmentFallback && params.judgmentExpired)
      new AuditRepo(this.db, this.r.ctx.redactor).append({
        botId: new BotsRepo(this.db).getMain()?.id ?? "",
        kind: "remote.changed",
        summary: "Phone removed its expired Jev key / 手机删除了过期的 Jev Key",
        detail: {
          actor: "phone",
          deviceId,
          target: "remote.offline",
          reasonCode: "judgment_key_expired",
        },
      });
    const deliveredJudgment = this.deliverable(judgment) ? judgmentKey : undefined;
    const sendJudgment = deliveredJudgment && deliveredJudgment.digest !== params.judgmentDigest;
    if (sendJudgment)
      new AuditRepo(this.db, this.r.ctx.redactor).append({
        botId: new BotsRepo(this.db).getMain()?.id ?? "",
        kind: "remote.changed",
        summary: "Phone direct model use / 手机直接用模型",
        detail: {
          actor: "automatic",
          deviceId,
          target: "remote.offline",
          reasonCode: "judgment_key_sent",
        },
      });
    return {
      version,
      ...(params.ifVersion === version ? {} : { data: { ...body, version } }),
      ...(sendKey ? { searchKey: key } : {}),
      ...(!key && params.searchDigest ? { searchClear: true as const } : {}),
      ...(sendJudgment ? { judgmentKey: deliveredJudgment } : {}),
      ...(judgmentFallback && !deliveredJudgment && params.judgmentDigest
        ? { judgmentClear: true as const }
        : {}),
    };
  }
  /**
   * Drafts from the phone land in `drafts/` of the Bot's current topic folder when that folder
   * is on this computer, else in the Bot's own folder here. A client ID already imported is
   * accepted again without writing; names never overwrite an existing file.
   */
  async drafts(deviceId: string, drafts: readonly OfflineDraft[], signal: AbortSignal) {
    const device = this.r.devices.active(deviceId);
    const accepted: string[] = [];
    for (const draft of drafts) {
      signal.throwIfAborted();
      if (this.repo.item(deviceId, draft.clientId)) {
        accepted.push(draft.clientId);
        continue;
      }
      const bot = new BotsRepo(this.db).get(draft.botId);
      if (!bot || bot.archivedAt) continue;
      const folder = await this.draftFolder(draft.botId, signal);
      await mkdir(folder, { recursive: true });
      const text = this.r.ctx.redactor.redact(draft.text);
      let path = join(folder, `${draftName(draft)}.md`);
      for (let n = 2; ; n++) {
        try {
          await writeFile(path, `# ${draft.title}\n\n${text}\n`, { flag: "wx", signal });
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST" || n > 50) throw error;
          path = join(folder, `${draftName(draft)}-${n}.md`);
        }
      }
      this.repo.addItem(deviceId, `draft:${draft.clientId}`, draft.clientId, "audit", draft.botId);
      new AuditRepo(this.db, this.r.ctx.redactor).append({
        botId: draft.botId,
        kind: "remote.request",
        summary: "Phone offline control / 手机离线指挥",
        detail: {
          actor: "phone",
          origin: "phone",
          originDeviceId: deviceId,
          originLabel: device.name,
          deviceId,
          target: "offline.draft",
          reasonCode: "draft_saved",
          path,
        },
      });
      accepted.push(draft.clientId);
    }
    return { accepted };
  }
  private async draftFolder(botId: string, signal: AbortSignal) {
    const workplaces = this.r.ctx.local.workplaces;
    const topic = new ConversationsRepo(this.db).currentDmIfPresent(botId);
    const place = await workplaces.context(
      botId,
      signal,
      topic ? workplaces.topic(topic.id) : undefined,
    );
    const target = place.boundary.location?.target;
    const local = !target || target === "local";
    const root =
      local && !place.boundary.readonlySource ? place.boundary.primaryPath : place.value.home;
    const real = await realpath(root);
    if (!(await stat(real)).isDirectory())
      throw new RpcError(RpcErrorCodes.invalidParams, "offline_draft_folder_unavailable");
    return join(real, "drafts");
  }
}
