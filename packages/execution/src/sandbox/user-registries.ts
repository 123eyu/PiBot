import { readFile, stat } from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";

export interface UserGlobalRegistry {
  tool: "npm" | "pip" | "cargo" | "go";
  host: string;
}

const MAX_CONFIG_BYTES = 64 * 1024;

function extractPublicHost(raw: string): string | undefined {
  const cleaned = raw.trim().replace(/^["']|["']$/g, "");
  if (!cleaned) return undefined;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(cleaned)
    ? cleaned
    : cleaned.startsWith("//")
      ? `https:${cleaned}`
      : undefined;
  if (!candidate) return undefined;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    // Strip credentials, paths, and queries; keep only the normalized hostname.
    const host = parsed.hostname
      .replace(/^\[|\]$/g, "")
      .toLowerCase()
      .replace(/\.$/, "");
    if (!host || host === "localhost" || host.endsWith(".local") || isIP(host) !== 0)
      return undefined;
    if (
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(
        host,
      )
    )
      return undefined;
    return host;
  } catch {
    return undefined;
  }
}

async function readBoundedText(path: string, signal: AbortSignal): Promise<string | undefined> {
  try {
    signal.throwIfAborted();
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_CONFIG_BYTES) return undefined;
    return await readFile(path, { encoding: "utf8", signal });
  } catch {
    // Missing or unreadable user config files simply contribute no custom registries.
    return undefined;
  }
}

function parseNpmrc(text: string): string[] {
  const hosts: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
    const match = /^(?:@[a-z0-9._-]+:)?registry\s*=\s*(.+)$/i.exec(trimmed);
    if (!match?.[1]) continue;
    const host = extractPublicHost(match[1]);
    if (host) hosts.push(host);
  }
  return hosts;
}

function parsePipConf(text: string): string[] {
  const hosts: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
    const match = /^(?:index-url|extra-index-url)\s*[:=]\s*(.+)$/i.exec(trimmed);
    if (!match?.[1]) continue;
    for (const token of match[1].split(/\s+/)) {
      const host = extractPublicHost(token);
      if (host) hosts.push(host);
    }
  }
  return hosts;
}

function parseCargoConfig(text: string): string[] {
  const hosts: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^registry\s*=\s*["']([^"']+)["']/i.exec(trimmed);
    if (!match?.[1]) continue;
    const value = match[1].replace(/^sparse\+/i, "");
    const host = extractPublicHost(value);
    if (host) hosts.push(host);
  }
  return hosts;
}

function parseGoProxy(value: string | undefined): string[] {
  if (!value) return [];
  const hosts: string[] = [];
  for (const entry of value.split(/[,|]/)) {
    const host = extractPublicHost(entry);
    if (host) hosts.push(host);
  }
  return hosts;
}

/**
 * Reads only the user's global package-manager configuration files (never workspace-local config)
 * and returns sanitized public hostnames without credentials, tokens, or paths.
 */
export async function readUserGlobalRegistries(
  userHome: string,
  env: Readonly<NodeJS.ProcessEnv>,
  signal: AbortSignal,
): Promise<UserGlobalRegistry[]> {
  if (!userHome) return [];
  const found: UserGlobalRegistry[] = [];
  const seen = new Set<string>();
  const add = (tool: UserGlobalRegistry["tool"], host: string) => {
    const key = `${tool}:${host}`;
    if (seen.has(key) || found.length >= 32) return;
    seen.add(key);
    found.push({ tool, host });
  };
  const [npmrc, pip1, pip2, pip3, cargo1, cargo2] = await Promise.all([
    readBoundedText(join(userHome, ".npmrc"), signal),
    readBoundedText(join(userHome, ".pip", "pip.conf"), signal),
    readBoundedText(join(userHome, ".config", "pip", "pip.conf"), signal),
    readBoundedText(join(userHome, "pip", "pip.ini"), signal),
    readBoundedText(join(userHome, ".cargo", "config.toml"), signal),
    readBoundedText(join(userHome, ".cargo", "config"), signal),
  ]);
  if (npmrc) for (const host of parseNpmrc(npmrc)) add("npm", host);
  for (const pip of [pip1, pip2, pip3]) {
    if (pip) for (const host of parsePipConf(pip)) add("pip", host);
  }
  for (const cargo of [cargo1, cargo2]) {
    if (cargo) for (const host of parseCargoConfig(cargo)) add("cargo", host);
  }
  for (const host of parseGoProxy(env.GOPROXY)) add("go", host);
  return found;
}
