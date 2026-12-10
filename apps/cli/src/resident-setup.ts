import { createInterface } from "node:readline/promises";
import { AGENTS, type MethodResults, Methods } from "@pibot/protocol";
import { remoteEn, remoteZh } from "@pibot/remote-contract/i18n";
import { z } from "zod";
import type { Headless } from "./headless.ts";
import { promptSecret } from "./resident-cipher.ts";
import { type ControlRequest, residentRequest } from "./resident-control.ts";

export const AgentSummarySchema = z.strictObject({
  agentId: Methods["externalAgents.createBot"].params.shape.agentId,
  installed: z.boolean(),
  version: z.string().nullable(),
  account: z.enum(["unknown", "login_required", "quota", "signed_in", "version_incompatible"]),
  botAdded: z.boolean(),
  adapterNeeded: z.boolean(),
});
type AgentSummary = z.infer<typeof AgentSummarySchema>;

export const setupText = (language?: string) =>
  (
    language ??
    process.env.LC_ALL ??
    process.env.LC_MESSAGES ??
    process.env.LANG ??
    Intl.DateTimeFormat().resolvedOptions().locale
  )
    .toLowerCase()
    .startsWith("zh")
    ? remoteZh
    : remoteEn;

export async function agentSummaries(
  brain: Headless,
  refresh = false,
  signal?: AbortSignal,
): Promise<AgentSummary[]> {
  const [detection, existing] = await Promise.all([
    brain.client.call("externalAgents.detect", refresh ? { refresh: true } : {}, { signal }),
    brain.client.call("externalAgents.list", {}, { signal }),
  ]);
  return Promise.all(
    detection.agents.map(async (agent) => {
      const bot = existing.bots.find((item) => item.agentId === agent.agentId);
      // Presence of an executable is not evidence of sign-in; never inspect the agent's credentials.
      const account = bot
        ? await brain.client.call("externalAgents.status", { botId: bot.botId }, { signal })
        : undefined;
      return {
        agentId: agent.agentId,
        installed: agent.installed,
        version: agent.version,
        account: account?.kind ?? "unknown",
        botAdded: !!bot,
        adapterNeeded:
          AGENTS.find((item) => item.id === agent.agentId)?.launch.kind === "adapter" &&
          !agent.adapter?.installed,
      };
    }),
  );
}

export async function setupRequest(brain: Headless, request: ControlRequest) {
  switch (request.operation) {
    case "setupProviders":
      return brain.client.call("providers.list", undefined);
    case "setupKey":
      return brain.client.call("providers.setApiKey", request.params);
    case "setupTest":
      return brain.client.call("providers.test", request.params);
    case "setupModels":
      return (await brain.client.call("models.list", { availableOnly: true })).filter(
        (model) => model.provider === request.provider && model.input.includes("text"),
      );
    case "setupDefault": {
      const [bots, settings] = await Promise.all([
        brain.client.call("bots.list", undefined),
        brain.client.call("settings.get", undefined),
      ]);
      const pi = bots.find((bot) => bot.isMain);
      if (!pi) throw new Error("main_bot_unavailable");
      return brain.client.call("settings.set", {
        defaultModel: {
          provider: request.provider,
          id: request.model,
          thinkingLevel: pi.thinkingLevel,
          thinkingPreference:
            pi.thinkingPreference === undefined ? pi.thinkingLevel : pi.thinkingPreference,
        },
        ...(!settings.onboardingCompleted ? { initializeMainBot: true as const } : {}),
      });
    }
    case "agents":
      return agentSummaries(brain, request.refresh);
    case "addAgent": {
      // Same consent and pinned adapter installation as the desktop. No third-party agent
      // itself is downloaded and no credentials are read.
      if (request.installAdapter)
        await brain.client.call("externalAgents.installAdapter", {
          agentId: request.params.agentId,
        });
      return brain.client.call("externalAgents.createBot", request.params);
    }
    default:
      throw new Error("invalid_setup_request");
  }
}

const terminalSafe = (value: string) => value.replace(/\p{Cc}/gu, "");
export function showAgents(agents: readonly AgentSummary[], language?: string) {
  const t = setupText(language);
  process.stdout.write(`\n${t["remote.resident.agents"]}\n`);
  for (const agent of agents) {
    const descriptor = AGENTS.find((item) => item.id === agent.agentId);
    const status = agent.installed
      ? t["remote.resident.installed"]
      : t["remote.resident.notInstalled"];
    const account = t[`remote.resident.account.${agent.account}`];
    process.stdout.write(
      `- ${agent.agentId}: ${status}, ${terminalSafe(agent.version ?? "—")}, ${account}${agent.botAdded ? ` · ${t["remote.resident.botAdded"]}` : ""}\n`,
    );
    if (
      agent.installed &&
      (agent.account === "login_required" || agent.account === "unknown") &&
      descriptor
    )
      process.stdout.write(`  ${t["remote.resident.login"]}: ${descriptor.loginCommand}\n`);
  }
}

async function ask(label: string) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const abort = new AbortController();
  prompt.once("SIGINT", () => abort.abort());
  try {
    return (await prompt.question(`${label} `, { signal: abort.signal })).trim();
  } finally {
    prompt.close();
  }
}

async function choose<T>(items: readonly T[], label: (item: T) => string, question: string) {
  items.forEach((item, index) => {
    process.stdout.write(`${index + 1}. ${terminalSafe(label(item))}\n`);
  });
  const answer = await ask(question);
  const index = Number(answer) - 1;
  return /^\d+$/.test(answer) && Number.isSafeInteger(index) ? items[index] : undefined;
}

type Provider = MethodResults["providers.list"][number];
async function configureModel(dataDir: string, language?: string) {
  const t = setupText(language);
  const providers = Methods["providers.list"].result
    .parse(await residentRequest(dataDir, { operation: "setupProviders" }))
    .filter((provider) => provider.auth === "apiKey" && provider.available);
  const provider = await choose<Provider>(
    providers,
    (item) => item.name,
    t["remote.resident.chooseProvider"],
  );
  if (!provider) return;
  const apiKey = await promptSecret(
    new AbortController().signal,
    `${t["remote.resident.enterKey"]}: `,
  );
  await residentRequest(dataDir, {
    operation: "setupKey",
    params: { providerId: provider.id, apiKey },
  });
  const result = Methods["providers.test"].result.parse(
    await residentRequest(dataDir, {
      operation: "setupTest",
      params: { providerId: provider.id },
    }),
  );
  if (!result.ok) {
    process.stdout.write(`${t["remote.resident.testFailed"]}\n`);
    return;
  }
  process.stdout.write(`${t["remote.resident.testPassed"]}\n`);
  const models = Methods["models.list"].result
    .parse(await residentRequest(dataDir, { operation: "setupModels", provider: provider.id }))
    .filter((model) => model.provider === provider.id && model.input.includes("text"));
  const model = await choose(
    models,
    (item) => `${item.name} (${item.id})`,
    t["remote.resident.chooseModel"],
  );
  if (!model) return;
  await residentRequest(dataDir, {
    operation: "setupDefault",
    provider: model.provider,
    model: model.id,
  });
  process.stdout.write(`${t["remote.resident.modelSaved"]}\n`);
}

export async function runSetup(
  dataDir: string,
  language: string | undefined,
  pair: (value: unknown) => Promise<void>,
) {
  const t = setupText(language);
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY) {
    process.stdout.write(`${t["remote.resident.usePhone"]}\n`);
    return 0;
  }
  await configureModel(dataDir, language);
  const agents = z
    .array(AgentSummarySchema)
    .parse(await residentRequest(dataDir, { operation: "agents", refresh: true }));
  showAgents(agents, language);
  const addable = agents.filter(
    (agent) => agent.installed && !agent.botAdded && agent.agentId !== "custom",
  );
  if (addable.length) {
    const selected = await choose(addable, (item) => item.agentId, t["remote.resident.addBot"]);
    if (selected) {
      const installAdapter =
        selected.adapterNeeded && (await ask(t["remote.resident.installAdapter"])) === "y";
      if (selected.adapterNeeded && !installAdapter) {
        await pair(await residentRequest(dataDir, { operation: "pair" }));
        return 0;
      }
      await residentRequest(dataDir, {
        operation: "addAgent",
        params: { agentId: selected.agentId },
        ...(installAdapter ? { installAdapter: true } : {}),
      });
      const descriptor = AGENTS.find((item) => item.id === selected.agentId);
      process.stdout.write(`${t["remote.resident.botAdded"]}\n`);
      if (descriptor && selected.account !== "signed_in")
        process.stdout.write(`${t["remote.resident.login"]}: ${descriptor.loginCommand}\n`);
    }
  }
  await pair(await residentRequest(dataDir, { operation: "pair" }));
  return 0;
}
