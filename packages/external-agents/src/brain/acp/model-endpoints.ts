// Where the person pointed an agent's models: a relay, a company gateway, or a gateway running on
// this computer (magpie, Ollama, LM Studio, oMLX). The agent's sandbox otherwise reaches only its
// vendor's own service, so an agent set up this way could not answer at all. Read from the
// agent's own config each time it starts, outside the sandbox, without asking the person to type
// an address: what they configured in that agent is what Pi Bot opens, and nothing else.
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import { probeWslAgentConfigFiles } from "@pibot/execution";
import type { ExternalAgentId } from "@pibot/external-agents-contract";

export interface ModelEndpoints {
  /** Host names added to the agent's network allowlist. */
  domains: string[];
  /** macOS: loopback ports on this computer (a local gateway) the agent may connect to. */
  loopbackPorts: number[];
}

const NONE: ModelEndpoints = { domains: [], loopbackPorts: [] };
const MAX_BYTES = 1024 * 1024;
const MAX_ENDPOINTS = 12;
const DOMAIN = /^([a-z0-9-]+\.)+[a-z]{2,63}$/;

/** Files and keys that name a model address, per agent; the rest of each file is not used. */
const SOURCES: Partial<Record<ExternalAgentId, { files: string[]; read(text: string): string[] }>> =
  {
    // Codex: `openai_base_url`, `chatgpt_base_url` and every `[model_providers.*] base_url`
    // (magpie writes its providers there). Line-based on purpose: only quoted URL values are
    // taken, so an unusual TOML construct is skipped instead of misread.
    codex: {
      files: [join(".codex", "config.toml")],
      read: (text) =>
        [
          ...text.matchAll(
            /^\s*(?:\[[^\]]*\]\s*)?[^#\n]*?\b(?:openai_base_url|chatgpt_base_url|base_url)\s*=\s*(["'])([^"'\n]+)\1/gm,
          ),
        ].map((match) => match[2] as string),
    },
    // Claude Code applies the `env` block of its user settings to itself.
    claude: {
      files: [join(".claude", "settings.json")],
      read: (text) => {
        const env = (JSON.parse(text) as { env?: unknown }).env;
        if (!env || typeof env !== "object") return [];
        return ["ANTHROPIC_BASE_URL", "ANTHROPIC_BEDROCK_BASE_URL", "ANTHROPIC_VERTEX_BASE_URL"]
          .map((name) => (env as Record<string, unknown>)[name])
          .filter((value): value is string => typeof value === "string");
      },
    },
    // OpenCode: `provider.<id>.options.baseURL`, in JSON or JSONC (comments make JSON.parse fail).
    opencode: {
      files: [
        join(".config", "opencode", "opencode.json"),
        join(".config", "opencode", "opencode.jsonc"),
      ],
      read: (text) =>
        [...text.matchAll(/"baseURL"\s*:\s*"([^"\n]+)"/g)].map((match) => match[1] as string),
    },
  };

function loopbackName(host: string) {
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    (isIP(host) === 4 && host.startsWith("127."))
  );
}

/**
 * Turns configured URLs into sandbox allowances. A public host name is added to the allowlist;
 * a gateway on this computer opens its one port (macOS only: Linux runs the agent in its own
 * network namespace, where Seatbelt's per-port rule does not exist). An address on the local
 * network is left out: the sandbox sends a private address straight to the network, never
 * through the proxy that applies the allowlist.
 */
export function endpointAllowances(urls: readonly string[], platform: string): ModelEndpoints {
  const domains = new Set<string>();
  const ports = new Set<number>();
  for (const value of urls) {
    if (domains.size + ports.size >= MAX_ENDPOINTS) break;
    let url: URL;
    try {
      url = new URL(value.trim());
    } catch {
      // A placeholder or a variable reference in the person's config: nothing to open.
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (loopbackName(host)) {
      if (platform !== "darwin") continue;
      const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
      if (Number.isInteger(port) && port >= 1 && port <= 65535) ports.add(port);
      continue;
    }
    if (isIP(host) || !DOMAIN.test(host)) continue;
    domains.add(host);
  }
  return { domains: [...domains], loopbackPorts: [...ports] };
}

/** The model addresses configured in the agent itself; none when it has none or on any error. */
export async function agentModelEndpoints(
  agentId: ExternalAgentId,
  home: string,
  platform: string,
  signal?: AbortSignal,
): Promise<ModelEndpoints> {
  const source = SOURCES[agentId];
  if (!source) return NONE;
  const urls: string[] = [];
  for (const file of source.files) {
    let text: string;
    try {
      const buffer = await readFile(join(home, file), { signal });
      if (buffer.length > MAX_BYTES) continue;
      text = buffer.toString("utf8");
    } catch {
      // Most people have no such file: the agent then uses its vendor's own service.
      continue;
    }
    try {
      urls.push(...source.read(text));
    } catch {
      // A file the agent itself could not read either; it reports that on its own.
    }
  }
  return endpointAllowances(urls, platform);
}

export async function wslAgentModelEndpoints(
  agentId: ExternalAgentId,
  env: Readonly<NodeJS.ProcessEnv>,
  distro: string,
  signal: AbortSignal,
): Promise<ModelEndpoints> {
  const source = SOURCES[agentId];
  if (!source) return NONE;
  const posixFiles = source.files.map((file) => file.replaceAll("\\", "/"));
  const contents = await probeWslAgentConfigFiles(env, distro, posixFiles, signal).catch(() => []);
  const urls: string[] = [];
  for (const text of contents) {
    try {
      urls.push(...source.read(text));
    } catch {
      // Malformed config: the agent reports that on its own.
    }
  }
  return endpointAllowances(urls, "linux");
}

export function withEndpoints<T extends { network: readonly string[] }>(
  allowances: T,
  endpoints: ModelEndpoints,
): T & { loopbackPorts: number[] } {
  return {
    ...allowances,
    network: [...new Set([...allowances.network, ...endpoints.domains])],
    loopbackPorts: endpoints.loopbackPorts,
  };
}
