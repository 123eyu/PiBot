import { isAlias, isMap, isScalar, isSeq, type Node, parseDocument } from "yaml";

export type AssetMcpEntry = {
  name: string;
  raw?: unknown;
  disabled?: boolean;
  unsupported?: "executable" | "invalid";
};

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : undefined;
const safeKey = (key: unknown): key is string =>
  typeof key === "string" &&
  key.length > 0 &&
  key.length <= 200 &&
  !/[\p{Cc}]/u.test(key) &&
  !["__proto__", "constructor", "prototype", "<<"].includes(key);

/** Pi accepts leading `!` as shell substitution. None of its expandable commands cross here. */
export function hasExecutableMcpValue(raw: unknown, depth = 0): boolean {
  if (depth > 32) return true;
  if (typeof raw === "string") return raw.trimStart().startsWith("!");
  if (raw && typeof raw === "object")
    return Object.values(raw).some((value) => hasExecutableMcpValue(value, depth + 1));
  return false;
}

function mcpEntry(name: string, raw: unknown): AssetMcpEntry {
  const input = fields(raw);
  if (hasExecutableMcpValue(input)) return { name, unsupported: "executable" };
  if (!input || (!input.url && !input.command) || input.oauth !== undefined)
    return { name, unsupported: "invalid" };
  return {
    name,
    raw: input,
    ...(input.disabled === true || input.enabled === false ? { disabled: true } : {}),
  };
}

export function parsePiMcpConfig(raw: unknown): AssetMcpEntry[] {
  return Object.entries(fields(fields(raw)?.mcpServers) ?? {})
    .filter(([name]) => safeKey(name))
    .slice(0, 100)
    .map(([name, value]) => mcpEntry(name, value));
}

class NonDataYaml extends Error {}

/** Interpret the YAML tree ourselves, so tags, merge keys and aliases never enter the data model. */
function yamlValue(node: unknown, depth = 0): unknown {
  if (node == null) return null;
  if (depth > 32 || isAlias(node)) throw new NonDataYaml();
  if ((isMap(node) || isSeq(node) || isScalar(node)) && node.tag) throw new NonDataYaml();
  if (isScalar(node)) {
    if (node.value == null || ["string", "number", "boolean"].includes(typeof node.value))
      return node.value;
    throw new NonDataYaml();
  }
  if (isSeq(node)) return node.items.map((item) => yamlValue(item, depth + 1));
  if (isMap(node)) {
    const entries = node.items.map(({ key, value }): [string, unknown] => {
      if (!isScalar(key) || key.tag || !safeKey(key.value)) throw new NonDataYaml();
      return [key.value, yamlValue(value, depth + 1)];
    });
    return Object.fromEntries(entries);
  }
  throw new NonDataYaml();
}

const scalarValue = (node: unknown) => (isScalar(node) && !node.tag ? node.value : undefined);

const manager = "@deepseek-ai/dsh-mcp-manager";
const client = "@deepseek-ai/dsh-mcp-client";

function canonicalDshValue(raw: unknown): unknown {
  if (typeof raw === "string")
    return raw.replace(
      /\$\{credential:([A-Za-z_][A-Za-z0-9_]{0,63})\}/g,
      (_match, key) => `\${${key}}`,
    );
  if (Array.isArray(raw)) return raw.map(canonicalDshValue);
  const input = fields(raw);
  return input
    ? Object.fromEntries(
        Object.entries(input).map(([key, value]) => [key, canonicalDshValue(value)]),
      )
    : raw;
}

function dshServer(name: string, node: unknown) {
  try {
    const value = fields(canonicalDshValue(yamlValue(node)));
    if (!value) return { name, unsupported: "invalid" } as const;
    const { transport, serverName: _serverName, ...rest } = value;
    return mcpEntry(name, { ...rest, ...(transport !== undefined ? { type: transport } : {}) });
  } catch (error) {
    if (error instanceof NonDataYaml) return { name, unsupported: "executable" } as const;
    throw error;
  }
}

/** Read only the MCP manager’s documented server rows. Never compose or load a Cordis patch. */
export function parseDshMcpPatch(text: string): {
  servers: AssetMcpEntry[];
  skippedPlugins: boolean;
} {
  const doc = parseDocument(text, { schema: "core", merge: false, strict: true });
  if (doc.errors.length || !isSeq(doc.contents) || doc.contents.tag)
    return { servers: [], skippedPlugins: true };
  const servers = new Map<string, AssetMcpEntry>();
  const disabled = new Set<string>();
  const rowIds = new Map<string, string>();
  const clientRefs = new Set<string>();
  let skippedPlugins = false;
  let count = 0;
  function visit(items: readonly unknown[], depth: number) {
    if (depth > 8) return;
    for (const item of items) {
      if (++count > 2_000) return;
      if (!isMap<Node, Node>(item) || item.tag) {
        skippedPlugins = true;
        continue;
      }
      const inserts = item.get("insert", true);
      if (isSeq(inserts) && !inserts.tag) visit(inserts.items, depth + 1);
      const id = scalarValue(item.get("id", true));
      const name = scalarValue(item.get("name", true));
      const config = item.get("config", true);
      if (typeof id === "string" && scalarValue(item.get("disabled", true)) === true)
        disabled.add(id);
      if (name === `${manager}/server` && isMap(config) && !config.tag) {
        const serverName = scalarValue(config.get("serverName", true));
        if (!safeKey(serverName)) continue;
        if (typeof id === "string") rowIds.set(id, serverName);
        if (servers.size < 100) servers.set(serverName, dshServer(serverName, config));
      } else if ((name === manager || (!name && id === "mcp")) && isMap(config) && !config.tag) {
        const entries = config.get("servers", true);
        if (!isMap(entries) || entries.tag) continue;
        for (const { key, value } of entries.items) {
          if (servers.size >= 100) break;
          if (isScalar(key) && !key.tag && safeKey(key.value))
            servers.set(key.value, dshServer(key.value, value));
        }
      } else if (name === client && isMap(config) && !config.tag) {
        const serverName = scalarValue(config.get("serverName", true));
        if (!safeKey(serverName)) continue;
        if (typeof id === "string") rowIds.set(id, serverName);
        if (config.has("url") || config.has("command")) {
          if (servers.size < 100) servers.set(serverName, dshServer(serverName, config));
        } else if (clientRefs.size < 100) clientRefs.add(serverName);
      } else if (name && name !== manager) skippedPlugins = true;
    }
  }
  visit(doc.contents.items, 0);
  for (const id of disabled) {
    const name = rowIds.get(id);
    const entry = name && servers.get(name);
    if (entry) entry.disabled = true;
    if (id === "mcp") for (const entry of servers.values()) entry.disabled = true;
  }
  for (const name of clientRefs)
    if (!servers.has(name) && servers.size < 100)
      servers.set(name, { name, unsupported: "invalid" });
  return { servers: [...servers.values()], skippedPlugins };
}

const environmentName = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function literalMap(raw: unknown, keys: (name: string) => boolean) {
  if (raw === undefined) return {};
  const source = fields(raw);
  if (!source) return undefined;
  const entries = Object.entries(source);
  if (
    entries.length > 64 ||
    entries.some(([key, value]) => !safeKey(key) || !keys(key) || typeof value !== "string")
  )
    return undefined;
  return Object.fromEntries(entries) as Record<string, string>;
}

/** An asset package declares endpoints; it cannot bundle or redirect a local executable. */
export function assetMcpServer(item: AssetMcpEntry) {
  if (item.unsupported || item.disabled) return undefined;
  const input = fields(item.raw);
  if (!input) return undefined;
  if (typeof input.url === "string") {
    const type = input.type ?? "http";
    if (type !== "http" && type !== "sse" && type !== "streamable-http") return undefined;
    try {
      const url = new URL(input.url);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
        return undefined;
    } catch {
      return undefined;
    }
    const headers = literalMap(input.headers, (name) => /^[A-Za-z0-9-]+$/.test(name));
    return headers ? { type, url: input.url, headers } : undefined;
  }
  if (typeof input.command !== "string" || (input.type !== undefined && input.type !== "stdio"))
    return undefined;
  const command = input.command;
  const args = input.args ?? [];
  if (!Array.isArray(args) || args.length > 64 || args.some((arg) => typeof arg !== "string"))
    return undefined;
  const env = literalMap(input.env, (name) => environmentName.test(name));
  if (!env) return undefined;
  if (
    !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(command) ||
    input.cwd !== undefined ||
    /^(?:a?sh|dash|bash|fish|zsh|cmd|powershell|pwsh|wsl)(?:\.exe)?$/i.test(command) ||
    args.some((arg) =>
      /(?:^|=)(?:\.{0,2}[\\/]|[A-Za-z]:|~[\\/]|\$\{(?:CLAUDE_PLUGIN|PLUGIN))|^(?:-e|-c|--eval)(?:=|$)/.test(
        arg,
      ),
    ) ||
    Object.keys(env).some((key) =>
      /^(?:PATH|HOME|NODE_OPTIONS|NODE_PATH|BASH_ENV|ENV|LD_|DYLD_|PYTHONPATH)/i.test(key),
    )
  )
    return "executable" as const;
  return { command, args: args as string[], env };
}
