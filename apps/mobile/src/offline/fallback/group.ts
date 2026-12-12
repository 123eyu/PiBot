import {
  isOfflineFallbackTool,
  OFFLINE_GROUP_TOOL,
  OFFLINE_RUNNER_TOOLS,
  OfflineAssignStepSchema,
  type OfflineFallbackData,
  offlineAssignStepDefinition,
} from "@pibot/protocol";
import { appendPhoneDataLog, readPhoneDataPrefs } from "../../features/phone-data/prefs.ts";
import { phoneDataHandler } from "../../features/phone-data/serve.ts";
import type { OfflineDeps } from "../engine-types.ts";
import { runOfflineReply } from "../loop.ts";
import { offlineModelFor, portableModel, truncate } from "../models.ts";
import { offlineRedactor } from "../redact.ts";
import type { LocalMessage, LocalTopic, OfflineStore } from "../store.ts";
import { runOfflineTool, type ToolOutcome } from "../tools.ts";
import { decodeCredential } from "../vault.ts";
import type { FallbackEnginePort } from "./engine-port.ts";
import { fill } from "./runtime.ts";
import { runFallbackTool } from "./tools.ts";

type GroupRecords = { audit: LocalTopic["audit"]; egress: LocalTopic["egress"] };

export class FallbackGroups {
  /** Member replies are kept in the order they happen, alongside the coordinator's words. */
  private timeline?: LocalMessage[];
  private groupRecords?: (rows: GroupRecords) => void;
  constructor(
    private readonly port: Pick<
      FallbackEnginePort,
      "getSnapshot" | "patch" | "turn" | "fallbackTools"
    >,
    private readonly deps: Pick<OfflineDeps, "data" | "vault" | "phone" | "stream">,
    private readonly store: OfflineStore,
    private readonly uuid: () => string,
    private readonly now: () => Date,
  ) {}

  beginRound(records: GroupRecords) {
    this.timeline = [];
    this.groupRecords = (rows) => {
      records.audit.push(...rows.audit.slice(0, Math.max(0, 200 - records.audit.length)));
      records.egress.push(...rows.egress.slice(0, Math.max(0, 200 - records.egress.length)));
    };
  }
  appendPart(message: LocalMessage) {
    this.timeline?.push(message);
  }
  finishRound() {
    const timeline = this.timeline;
    this.timeline = undefined;
    this.groupRecords = undefined;
    return timeline;
  }

  /**
   * A group round can run on the phone: its coordinator is a Bot that is ready here. A group
   * coordinated by an external agent waits for a host (its messages stay in the outbox).
   */
  groupFallback(groupId: string) {
    const group = this.port.getSnapshot().fallback?.groups.find((entry) => entry.id === groupId);
    if (!group) return undefined;
    const coordinator = group.members.find((member) => member.botId === group.coordinatorId);
    if (coordinator?.agent) return { group, state: "agent" as const };
    if (this.port.getSnapshot().live?.key === `group:${groupId}`)
      return { group, state: "ready" as const };
    return {
      group,
      state:
        this.port.getSnapshot().unreachable &&
        this.port.getSnapshot().ready.includes(group.coordinatorId)
          ? ("ready" as const)
          : ("unavailable" as const),
    };
  }
  /**
   * A message to a group while no host is reachable: its coordinator plans on the phone and hands
   * steps to members with their own snapshots and models. An external agent member is reported
   * unavailable, so the coordinator reassigns its step or queues it for a host.
   */
  sendGroup(groupId: string, text: string) {
    const entry = this.groupFallback(groupId);
    const rules = this.port.getSnapshot().fallback?.rules;
    if (entry?.state !== "ready" || !rules) return Promise.reject(new Error("offline_unavailable"));
    const { group } = entry;
    const ready = new Set(this.port.getSnapshot().ready);
    const members = group.members
      .filter((member) => member.botId !== group.coordinatorId)
      .map((member) =>
        member.agent || !ready.has(member.botId)
          ? `${member.name}（现在不可用 / unavailable now）`
          : member.name,
      )
      .join("、");
    return this.port.turn({
      key: `group:${groupId}`,
      botId: group.coordinatorId,
      text,
      mode: { kind: "chat" },
      groupId,
      joinTopicId: group.topicId,
      extraSystem: fill(rules.group, { group: group.name, members }),
      extraTools: [offlineAssignStepDefinition()],
      extraRun: (name, args, signal) =>
        name === OFFLINE_GROUP_TOOL
          ? this.assignStep(group, args, signal)
          : Promise.resolve(undefined),
    });
  }
  private async assignStep(
    group: OfflineFallbackData["groups"][number],
    args: unknown,
    signal: AbortSignal,
  ): Promise<ToolOutcome> {
    const record = (outcome: string) => ({ name: OFFLINE_GROUP_TOOL, outcome });
    const parsed = OfflineAssignStepSchema.safeParse(args);
    if (!parsed.success)
      return {
        text: "assign_step: invalid arguments",
        isError: true,
        record: record("invalid_arguments"),
      };
    const wanted = parsed.data.member.trim().toLowerCase();
    const member = group.members.find(
      (row) => row.botId !== group.coordinatorId && row.name.trim().toLowerCase() === wanted,
    );
    const computerId = this.port.getSnapshot().computerId;
    const manifest = this.port.getSnapshot().manifest;
    const bot = member && manifest?.bots.find((row) => row.id === member.botId);
    const model = bot && offlineModelFor(manifest, bot);
    if (!member)
      return {
        text: "没有这个成员 / No such member",
        isError: true,
        record: record("unknown_member"),
      };
    if (
      member.agent ||
      !computerId ||
      !bot ||
      !model ||
      !this.port.getSnapshot().ready.includes(member.botId)
    )
      return {
        text: `${member.name} 现在不可用（外部 Agent 或没有同步到手机的成员只能在主机上做）。改派给别的成员，或用 queue_for_host 排队给主机。 / ${member.name} is unavailable now (external agents and members not synced to the phone run only on a host). Give the step to another member, or queue it for a host with queue_for_host.`,
        isError: true,
        record: record("member_unavailable"),
      };
    const snapshot = await this.store.snapshot(computerId, member.botId);
    const stored = await this.deps.vault.get(computerId, model.grantId);
    if (!snapshot || !stored)
      return {
        text: `${member.name} unavailable now`,
        isError: true,
        record: record("member_unavailable"),
      };
    const credential = decodeCredential(stored);
    const redact = offlineRedactor([credential.key, ...Object.values(credential.headers ?? {})]);
    const live = this.port.getSnapshot().live;
    if (live) this.port.patch({ live: { ...live, member: member.botId } });
    const records = { audit: [] as LocalTopic["audit"], egress: [] as LocalTopic["egress"] };
    const fallback = this.port.fallbackTools({
      computerId,
      botId: member.botId,
      key: live?.key ?? `group:${group.id}`,
      mode: { kind: "chat" },
      model,
      credential,
      groupId: group.id,
      records,
    });
    // Members work with the phone's own tools only; runner commands stay in private chats.
    const tools = snapshot.tools
      .map((tool) => tool.name)
      .filter(
        (name) =>
          !(OFFLINE_RUNNER_TOOLS as readonly string[]).includes(name) && name !== "ask_user",
      );
    const step: LocalMessage = {
      clientId: this.uuid(),
      role: "user",
      content: truncate(parsed.data.step),
      status: "done",
      createdAt: this.now().toISOString(),
    };
    const result = await runOfflineReply({
      model: portableModel(model),
      apiKey: credential.key,
      ...(credential.headers ? { headers: credential.headers } : {}),
      snapshot,
      history: [step],
      tools,
      extraSystem: fill(this.port.getSnapshot().fallback?.rules.member ?? "", {
        group: group.name,
      }),
      canContinue: () => this.port.getSnapshot().unreachable,
      signal,
      stream: this.deps.stream,
      run: async (name, toolArgs, toolSignal) => {
        const outcome = isOfflineFallbackTool(name)
          ? await runFallbackTool(fallback, name, toolArgs, toolSignal)
          : await runOfflineTool(
              {
                handler: phoneDataHandler({
                  ...this.deps.phone,
                  prefs: () => readPhoneDataPrefs(this.deps.data, computerId),
                  log: (entry) => appendPhoneDataLog(this.deps.data, computerId, entry),
                }),
                canSeeImages: model.input.includes("image"),
                audit: fallback.audit,
                propose: () => {
                  // A member's step proposes no memory: the coordinator's topic owns the round.
                },
              },
              name,
              toolArgs,
              toolSignal,
            );
        return { ...outcome, text: redact(outcome.text) };
      },
      onText: () => undefined,
      onRequest: (messageCount) => {
        if (records.egress.length < 200)
          records.egress.push({
            clientId: this.uuid(),
            at: this.now().toISOString(),
            providerId: model.providerId,
            modelId: model.modelId,
            messageCount,
          });
      },
    }).catch(() => undefined);
    const current = this.port.getSnapshot().live;
    if (current?.member) this.port.patch({ live: { ...current, member: undefined } });
    const text = redact(result?.text ?? "");
    this.timeline?.push({
      clientId: this.uuid(),
      role: "assistant",
      content: truncate(text || "…"),
      status: result?.status ?? "error",
      createdAt: this.now().toISOString(),
      botId: member.botId,
      ...(result?.errorCode ? { errorCode: result.errorCode } : {}),
      ...(result?.usage ? { usage: result.usage } : {}),
      ...(result?.tools.length ? { tools: result.tools } : {}),
    });
    this.groupRecords?.(records);
    return {
      text: text || `${member.name} 没有完成这一步 / ${member.name} did not finish this step`,
      isError: result?.status !== "done",
      record: record(result?.status === "done" ? "allowed" : "member_failed"),
    };
  }
}
