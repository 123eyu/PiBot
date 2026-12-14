// WSL2 external agent detection reusing the shared AGENTS catalog.
// Listing distros is registry-only (never wakes stopped distros); probing inside distros runs
// only when the user has explicitly granted consent.
import {
  listWslAgentDistros,
  probeWslAgentsInDistro,
  type WslAgentProbeSpec,
  type WslDistroProbeResult,
  wslSelectedSandboxDistro,
} from "@pibot/execution";
import { AGENTS, type KnownAgentId } from "@pibot/external-agents-contract";
import type { LaunchDeps } from "../acp/launch.ts";
import { versionFromPath } from "./detect.ts";

export interface WslAgentInstall {
  agentId: KnownAgentId;
  distro: string;
  program: string;
  version: string | null;
  isNodeEntry: boolean;
  nodePath: string | null;
  sandboxed: boolean;
}

export interface WslDetectionSnapshot {
  available: boolean;
  distros: string[];
  sandboxDistro: string | null;
  installs: WslAgentInstall[];
}

const KNOWN_IDS = new Set<string>(AGENTS.map((agent) => agent.id));

function catalogSpecs(filterId?: KnownAgentId): WslAgentProbeSpec[] {
  return AGENTS.filter((agent) => !filterId || agent.id === filterId).map((agent) => ({
    id: agent.id,
    commands: agent.commands,
    ...(agent.nodePackage ? { nodePackage: agent.nodePackage } : {}),
  }));
}

/**
 * Discovers WSL2 distros (always read-only from the Windows registry) and, when `consented` is
 * true, inspects each distro read-only for the catalog's external agents.
 */
export async function detectWslAgents(
  deps: Pick<LaunchDeps, "platform" | "dataDir" | "env">,
  consented: boolean,
  signal: AbortSignal,
): Promise<WslDetectionSnapshot | undefined> {
  if (deps.platform !== "win32") return undefined;
  const [registrations, sandboxDistro] = await Promise.all([
    listWslAgentDistros(deps.env, signal),
    wslSelectedSandboxDistro(deps.dataDir, deps.env, signal),
  ]);
  const distros = registrations.map((row) => row.name);
  if (!distros.length) {
    return { available: false, distros: [], sandboxDistro: null, installs: [] };
  }
  if (!consented) {
    return { available: true, distros, sandboxDistro, installs: [] };
  }
  const specs = catalogSpecs();
  const installs: WslAgentInstall[] = [];
  // Probe at most 2 distros at a time to keep WSL2 memory/CPU bounded.
  for (let i = 0; i < distros.length; i += 2) {
    signal.throwIfAborted();
    const batch = await Promise.all(
      distros
        .slice(i, i + 2)
        .map((distro) =>
          probeWslAgentsInDistro(deps.env, distro, specs, signal).catch(
            (): WslDistroProbeResult | undefined => undefined,
          ),
        ),
    );
    for (const probed of batch) {
      if (!probed) continue;
      const sandboxed =
        sandboxDistro !== null && probed.distro.toLowerCase() === sandboxDistro.toLowerCase();
      for (const found of probed.programs) {
        if (!KNOWN_IDS.has(found.agentId)) continue;
        const agentId = found.agentId as KnownAgentId;
        installs.push({
          agentId,
          distro: probed.distro,
          program: found.program,
          version: found.version ?? versionFromPath(agentId, found.program) ?? null,
          isNodeEntry: found.isNodeEntry,
          nodePath: probed.nodePath,
          sandboxed,
        });
      }
    }
  }
  return { available: true, distros, sandboxDistro, installs };
}

/** Probing a single distro for one known agent (used on create, Bot panel, and launch). */
export async function findWslAgentInstallations(
  deps: Pick<LaunchDeps, "platform" | "dataDir" | "env">,
  distro: string,
  agentId: KnownAgentId,
  signal: AbortSignal,
): Promise<WslAgentInstall[]> {
  if (deps.platform !== "win32") return [];
  const [probed, sandboxDistro] = await Promise.all([
    probeWslAgentsInDistro(deps.env, distro, catalogSpecs(agentId), signal),
    wslSelectedSandboxDistro(deps.dataDir, deps.env, signal),
  ]);
  if (!probed) return [];
  const sandboxed =
    sandboxDistro !== null && probed.distro.toLowerCase() === sandboxDistro.toLowerCase();
  return probed.programs
    .filter((item) => item.agentId === agentId)
    .map((item) => ({
      agentId,
      distro: probed.distro,
      program: item.program,
      version: item.version ?? versionFromPath(agentId, item.program) ?? null,
      isNodeEntry: item.isNodeEntry,
      nodePath: probed.nodePath,
      sandboxed,
    }));
}
