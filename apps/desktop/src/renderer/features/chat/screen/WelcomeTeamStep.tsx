import { AgentLogo, CreateAgentDialog, useAgents } from "@pibot/external-agents/ui";
import {
  type AgentBotSummary,
  agentDescriptor,
  type DetectedAgent,
  type KnownAgentId,
} from "@pibot/external-agents-contract";
import type { TranslationKey } from "@pibot/i18n";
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

/** Installed agents in the order the team card lists them, most common first. */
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
 * The agents installed on this computer (the brain's cached background detection), so the team
 * card can offer them seats; none found keeps the regular team card.
 */
export function useTeamAgents(): TeamAgent[] {
  const { agents, added, isolation } = useAgents();
  // This platform cannot run agents at all: the regular team card stays.
  if (isolation === "unavailable") return [];
  return AGENT_ORDER.flatMap((agentId) => {
    const detected = agents.find((agent) => agent.agentId === agentId && agent.installed);
    if (!detected) return [];
    return [
      {
        agentId,
        name: agentDescriptor(agentId).name,
        detected,
        bot: added.find((bot) => bot.agentId === agentId && !bot.custom),
      },
    ];
  });
}

/** "Codex", "Codex、Claude Code", or the first two and "等" / "and more" for a longer list. */
export function agentNames(
  agents: readonly Pick<TeamAgent, "name">[],
  t: (key: TranslationKey, values?: Record<string, string>) => string,
) {
  const names = agents
    .slice(0, 2)
    .map((agent) => agent.name)
    .join(t("welcomeCards.team.agentSeparator"));
  return agents.length > 2 ? t("welcomeCards.team.agentMore", { agents: names }) : names;
}

export function WelcomeTeamStep({ agents, close }: { agents: TeamAgent[]; close(): void }) {
  const [templates, setTemplates] = useState(!agents.length);
  return agents.length && !templates ? (
    <AgentTeam agents={agents} close={close} others={() => setTemplates(true)} />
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
 * The chosen agents plus Pi Bot's reviewer and tester in one group. The step lists exactly who
 * joins and who is new; each chosen agent not yet added goes through its own "before you create"
 * card, one after another, before the group is created.
 */
function AgentTeam({
  agents,
  close,
  others,
}: {
  agents: TeamAgent[];
  close(): void;
  others(): void;
}) {
  const t = useT();
  const { peer } = useRpc();
  const { navigate } = useNavigation();
  const workspace = useWorkspace();
  const { catalog } = useBuiltinCatalog();
  const task = useAction();
  const [plan, setPlan] = useState<BuiltinPlan>();
  const [planFailed, setPlanFailed] = useState(false);
  // The first agent is chosen to start with, as the card's title promised; any of the rest can be
  // added and the first one taken out, but at least one stays.
  const [chosen, setChosen] = useState<ReadonlySet<KnownAgentId>>(
    () => new Set(agents.slice(0, 1).map((agent) => agent.agentId)),
  );
  // Agent Bots made so far in this step (added on their own cards), by agent.
  const [made, setMade] = useState<ReadonlyMap<KnownAgentId, string>>(new Map());
  const [creatingAgent, setCreatingAgent] = useState<TeamAgent>();
  const picked = agents.filter((agent) => chosen.has(agent.agentId));
  const botOf = (agent: TeamAgent) => agent.bot?.botId ?? made.get(agent.agentId);
  const toggle = (agentId: KnownAgentId, on: boolean) =>
    setChosen((current) => {
      const next = new Set(current);
      if (on) next.add(agentId);
      else next.delete(agentId);
      return next;
    });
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

  /** The next chosen agent still to be added, or the group once every one has a Bot. */
  const proceed = (made: ReadonlyMap<KnownAgentId, string>) => {
    const missing = picked.find((agent) => !(agent.bot?.botId ?? made.get(agent.agentId)));
    if (missing) {
      setCreatingAgent(missing);
      return;
    }
    finish(picked.map((agent) => (agent.bot?.botId ?? made.get(agent.agentId)) as string));
  };
  const finish = (agentBotIds: string[]) => {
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
            name: t("welcomeCards.team.groupName", { agent: agentNames(picked, t) }),
            botIds: [...agentBotIds, reviewer, tester],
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
      <p className={styles.body}>{t("welcomeCards.team.agentStepBody")}</p>
      <div className={styles.rows}>
        {agents.map((agent) => {
          const on = chosen.has(agent.agentId);
          const existing = !!botOf(agent);
          const content = (
            <>
              <AgentLogo agentId={agent.agentId} />
              <span className={styles.rowText}>
                <span>{agent.bot?.name ?? agent.name}</span>
              </span>
              {on && (
                <Chip className={styles.chip} tone={existing ? "ok" : "warn"}>
                  {t(existing ? "welcomeCards.team.existing" : "welcomeCards.team.agentConfirm")}
                </Chip>
              )}
            </>
          );
          // One installed agent has nothing to choose between, so it is a plain row.
          return agents.length > 1 ? (
            <label key={agent.agentId} className={styles.row} data-off={on ? undefined : ""}>
              <input
                type="checkbox"
                checked={on}
                // The last chosen agent stays: an agent team needs at least one agent.
                disabled={task.busy || (on && chosen.size === 1)}
                onChange={(event) => toggle(agent.agentId, event.currentTarget.checked)}
              />
              {content}
            </label>
          ) : (
            <div key={agent.agentId} className={styles.row}>
              {content}
            </div>
          );
        })}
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
          disabled={!plan || !picked.length}
          onClick={() => proceed(made)}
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
          key={creatingAgent.agentId}
          agentId={creatingAgent.agentId}
          detected={creatingAgent.detected}
          onClose={() => setCreatingAgent(undefined)}
          onCreated={(botId) => {
            const next = new Map(made).set(creatingAgent.agentId, botId);
            setMade(next);
            setCreatingAgent(undefined);
            proceed(next);
          }}
        />
      )}
    </StepCard>
  );
}
