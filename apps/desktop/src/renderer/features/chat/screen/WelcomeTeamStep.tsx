import { AgentLogo, CreateAgentDialog, useAgents } from "@pibot/external-agents/ui";
import {
  type AgentBotSummary,
  agentDescriptor,
  type DetectedAgent,
  type KnownAgentId,
} from "@pibot/external-agents-contract";
import type { BuiltinPlan } from "@pibot/protocol";
import {
  useAction,
  useNavigation,
  useRpc,
  useRpcEvent,
  useT,
  useWorkspace,
} from "@pibot/renderer-kit";
import { builtinError, RoleAvatar, useBuiltinCatalog } from "@pibot/teams/ui";
import { Button, Chip, GroupAvatar } from "@pibot/ui";
import { useEffect, useState } from "react";
import { StepCard } from "./StepCard.tsx";
import styles from "./welcome-cards.module.css";

/** The agents whose name the team card would use, most common first. */
const AGENT_ORDER: readonly KnownAgentId[] = [
  "codex",
  "claude",
  "cursor",
  "opencode",
  "antigravity",
  "dsh",
];
/** Pi Bot's half of the group: the reviewer coordinates (an agent cannot), the tester verifies. */
const ROLES = ["code-reviewer", "qa-engineer"] as const;
/** Templates small enough for "two or three Bots". */
const MAX_TEMPLATE_MEMBERS = 3;

export type TeamAgent = {
  agentId: KnownAgentId;
  name: string;
  detected: DetectedAgent;
  /** The agent Bot the person already added, if any. */
  bot?: AgentBotSummary;
};

/**
 * An agent installed on this computer (the brain's cached background detection), so the team card
 * can offer it a seat; none found keeps the regular team card.
 */
export function useTeamAgent(): TeamAgent | undefined {
  const { agents, added, isolation } = useAgents();
  // This platform cannot run agents at all: the regular team card stays.
  if (isolation === "unavailable") return undefined;
  for (const agentId of AGENT_ORDER) {
    const detected = agents.find((agent) => agent.agentId === agentId && agent.installed);
    if (!detected) continue;
    return {
      agentId,
      name: agentDescriptor(agentId).name,
      detected,
      bot: added.find((bot) => bot.agentId === agentId && !bot.custom),
    };
  }
  return undefined;
}

export function WelcomeTeamStep({ agent, close }: { agent?: TeamAgent; close(): void }) {
  const [templates, setTemplates] = useState(!agent);
  return agent && !templates ? (
    <AgentTeam agent={agent} close={close} others={() => setTemplates(true)} />
  ) : (
    <TeamTemplates close={close} />
  );
}

/** The built-in small teams; each opens the existing template preview, which confirms and creates. */
function TeamTemplates({ close }: { close(): void }) {
  const t = useT();
  const { openWorkspace } = useNavigation();
  const { catalog, error, reload } = useBuiltinCatalog();
  const roles = new Map(catalog?.roles.map((role) => [role.id, role]));
  const groups = (catalog?.groups ?? []).filter(
    (group) => group.members.length <= MAX_TEMPLATE_MEMBERS,
  );
  return (
    <StepCard icon="users" tone="teal" title={t("welcomeCards.team.pickTitle")}>
      <p className={styles.body}>{t("welcomeCards.team.pickBody")}</p>
      {!catalog && !error && (
        <p className={styles.body} role="status">
          {t("common.loading")}
        </p>
      )}
      {error && (
        <p className={styles.failure} role="alert">
          {t("builtin.role.loadFailed")}
        </p>
      )}
      {catalog && !groups.length && <p className={styles.body}>{t("welcomeCards.team.empty")}</p>}
      <div className={styles.rows}>
        {groups.map((group) => (
          <button
            key={group.id}
            type="button"
            className={styles.row}
            onClick={() => openWorkspace({ name: "template", id: group.id })}
          >
            <GroupAvatar size={32}>
              {group.members.map((id) => (
                <RoleAvatar key={id} role={roles.get(id)} size={18} />
              ))}
            </GroupAvatar>
            <span className={styles.rowText}>
              <span>{group.name}</span>
              {group.summary && <small>{group.summary}</small>}
            </span>
          </button>
        ))}
      </div>
      <div className={styles.actions}>
        {error && <Button onClick={reload}>{t("common.retry")}</Button>}
        <Button variant="ghost" onClick={close}>
          {t("common.cancel")}
        </Button>
      </div>
    </StepCard>
  );
}

/**
 * The detected agent plus Pi Bot's reviewer and tester in one group. The step lists exactly who
 * joins and who is new; an agent not yet added goes through its own "before you create" card.
 */
function AgentTeam({ agent, close, others }: { agent: TeamAgent; close(): void; others(): void }) {
  const t = useT();
  const { peer } = useRpc();
  const { navigate } = useNavigation();
  const workspace = useWorkspace();
  const { catalog } = useBuiltinCatalog();
  const task = useAction();
  const [plan, setPlan] = useState<BuiltinPlan>();
  const [planFailed, setPlanFailed] = useState(false);
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [revision, setRevision] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision re-reads who already exists.
  useEffect(() => {
    if (!peer) return;
    const abort = new AbortController();
    setPlanFailed(false);
    peer
      .call("builtin.plan", { roles: [...ROLES], reuseExisting: true }, { signal: abort.signal })
      .then(setPlan)
      .catch(() => {
        if (!abort.signal.aborted) setPlanFailed(true);
      });
    return () => abort.abort();
  }, [peer, revision]);
  useRpcEvent("bots.changed", () => setRevision((value) => value + 1));
  const roles = new Map(catalog?.roles.map((role) => [role.id, role]));
  const planned = new Map(plan?.bots.map((bot) => [bot.roleId, bot]));

  const finish = (agentBotId: string) => {
    if (!peer) return;
    void task
      .run(async (signal) => {
        await peer.call(
          "builtin.create",
          { roles: [...ROLES], reuseExisting: true, source: "profession" },
          { signal, timeoutMs: 120_000 },
        );
        // Created and reused Bots come back unordered; the plan names the Bot behind each role.
        const after = await peer.call(
          "builtin.plan",
          { roles: [...ROLES], reuseExisting: true },
          { signal },
        );
        const ids = ROLES.map(
          (role) => after.bots.find((bot) => bot.roleId === role)?.existingBotId,
        );
        const [reviewer, tester] = ids;
        if (!reviewer || !tester) throw new Error("Role Bots missing after creation");
        return peer.call(
          "groups.create",
          {
            name: t("welcomeCards.team.groupName", { agent: agent.name }),
            botIds: [agentBotId, reviewer, tester],
            coordinatorBotId: reviewer,
          },
          { signal },
        );
      }, builtinError)
      .then((group) => {
        if (!group) return;
        close();
        navigate({ name: "chat", groupId: group.id });
        void workspace.refresh();
      });
  };

  return (
    <StepCard icon="users" tone="teal" title={t("welcomeCards.team.agentStepTitle")}>
      <p className={styles.body}>{t("welcomeCards.team.agentStepBody", { agent: agent.name })}</p>
      <div className={styles.rows}>
        <div className={styles.row}>
          <AgentLogo agentId={agent.agentId} />
          <span className={styles.rowText}>
            <span>{agent.bot?.name ?? agent.name}</span>
          </span>
          <Chip className={styles.chip} tone={agent.bot ? "ok" : "warn"}>
            {t(agent.bot ? "welcomeCards.team.existing" : "welcomeCards.team.agentConfirm")}
          </Chip>
        </div>
        {ROLES.map((roleId) => {
          const bot = planned.get(roleId);
          const role = roles.get(roleId);
          return (
            <div key={roleId} className={styles.row}>
              <RoleAvatar role={role} size={28} />
              <span className={styles.rowText}>
                <span>{bot?.existingBotName ?? bot?.name ?? role?.name ?? roleId}</span>
                {role?.name && bot?.existingBotName && <small>{role.name}</small>}
              </span>
              {bot && (
                <Chip className={styles.chip} tone={bot.existingBotId ? "ok" : "neutral"}>
                  {t(bot.existingBotId ? "welcomeCards.team.existing" : "welcomeCards.team.new")}
                </Chip>
              )}
            </div>
          );
        })}
      </div>
      {(planFailed || task.error) && (
        <p className={styles.failure} role="alert">
          {t(task.error ?? "builtin.role.loadFailed")}
        </p>
      )}
      <div className={styles.actions}>
        <Button
          loading={task.busy}
          disabled={!plan}
          onClick={() => (agent.bot ? finish(agent.bot.botId) : setCreatingAgent(true))}
        >
          {t("welcomeCards.team.create")}
        </Button>
        <Button variant="secondary" disabled={task.busy} onClick={others}>
          {t("welcomeCards.team.otherTeams")}
        </Button>
        <Button variant="ghost" disabled={task.busy} onClick={close}>
          {t("common.cancel")}
        </Button>
      </div>
      {creatingAgent && (
        <CreateAgentDialog
          agentId={agent.agentId}
          detected={agent.detected}
          onClose={() => setCreatingAgent(false)}
          onCreated={(botId) => {
            setCreatingAgent(false);
            finish(botId);
          }}
        />
      )}
    </StepCard>
  );
}
