import type { CommandAnalysis, CommandInvocation } from "../core/types.ts";

/** Policy reason for a Windows system-TLS tool that cannot complete HTTPS inside srt-win. */
export const WINDOWS_TLS_OUTSIDE_SANDBOX_REASON = "outside_sandbox_tls";

export interface WindowsSystemTlsMatch {
  tool: string;
}

const SEGMENT_SPLIT = /\s*(?:&&|\|\||[;|\r\n])\s*/u;

const SYSTEM_TLS_PATTERNS: readonly { tool: string; pattern: RegExp }[] = [
  {
    tool: "Invoke-WebRequest",
    pattern: /(?:^|[\s(])(?:invoke-webrequest|iwr|wget)(?=$|[\s.])/iu,
  },
  {
    tool: "Invoke-RestMethod",
    pattern: /(?:^|[\s(])(?:invoke-restmethod|irm)(?=$|[\s.])/iu,
  },
  {
    tool: "curl.exe",
    pattern: /(?:^|[\s"'&])(?:[a-z]:\\[^\s"']*\\)?curl\.exe(?=$|[\s"'])/iu,
  },
  {
    tool: "curl.exe",
    pattern: /^\s*(?:&\s+)?curl(?=$|\s)/iu,
  },
  {
    tool: "winget",
    pattern: /(?:^|[\s"'&])(?:[a-z]:\\[^\s"']*\\)?winget(?:\.exe)?(?=$|[\s"'])/iu,
  },
  {
    tool: "dotnet restore",
    pattern:
      /(?:^|[\s"'&])(?:[a-z]:\\[^\s"']*\\)?dotnet(?:\.exe)?\s+(?:restore|add\s+(?:\S+\s+)?package|nuget\s+(?:locals|list|search|verify|sign|why)|tool\s+(?:install|update|restore))(?=$|\s)/iu,
  },
  {
    tool: "nuget",
    pattern: /(?:^|[\s"'&])(?:[a-z]:\\[^\s"']*\\)?nuget(?:\.exe)?(?=$|[\s"'])/iu,
  },
  {
    tool: "git (schannel)",
    pattern: /\bgit(?:\.exe)?\b[^\r\n]*http\.sslbackend\s*=\s*schannel/iu,
  },
  {
    tool: "cargo",
    pattern:
      /(?:^|[\s"'&])(?:[a-z]:\\[^\s"']*\\)?cargo(?:\.exe)?\s+(?:fetch|update|install|add|search|build|test|check|run|clippy|doc)(?=$|\s)/iu,
  },
];

const CARGO_OFFLINE_FLAG = /\s--offline(?=$|\s)/u;

/**
 * Identifies Windows tools whose HTTPS stack depends on Schannel/WinHTTP/WinINet and therefore
 * fails under the native Windows sandbox write-restricted token.
 */
export function detectWindowsSystemTlsCommand(command: string): WindowsSystemTlsMatch | undefined {
  for (const rawSegment of command.split(SEGMENT_SPLIT)) {
    const segment = rawSegment.trim();
    if (!segment) continue;
    for (const { tool, pattern } of SYSTEM_TLS_PATTERNS) {
      if (!pattern.test(segment)) continue;
      if (tool === "cargo" && CARGO_OFFLINE_FLAG.test(segment)) continue;
      return { tool };
    }
  }
  return undefined;
}

const URL_HOST = /\bhttps?:\/\/([a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)(?=[:/?#\s"'`]|$)/giu;

/**
 * Lightweight command extraction for PowerShell lines running inside the verified Windows native
 * sandbox (`srt_win`), so build/test tier filtering and domain allowlist checks have structured
 * invocations and literal URL hosts.
 */
export function analyzeWindowsSandboxedCommand(
  command: string,
  readonly: boolean,
): CommandAnalysis {
  const commands: CommandInvocation[] = [];
  for (const rawSegment of command.split(SEGMENT_SPLIT)) {
    const segment = rawSegment.trim().replace(/^&\s+/, "");
    if (!segment) continue;
    const tokens = segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    if (!tokens.length) continue;
    const program = (tokens[0] as string).replace(/^["']|["']$/g, "");
    const args = tokens.slice(1).map((token) => token.replace(/^["']|["']$/g, ""));
    commands.push({ program, args });
  }
  const domains: string[] = [];
  const seen = new Set<string>();
  for (const match of command.matchAll(URL_HOST)) {
    const host = (match[1] ?? "").toLowerCase();
    if (host && !seen.has(host)) {
      seen.add(host);
      domains.push(host);
    }
  }
  return {
    commands,
    programs: commands.map((entry) => entry.program),
    reads: [],
    writes: [],
    domains,
    network: domains.length > 0,
    readonly,
    incomplete: false,
    unknownOptions: [],
    warnings: [],
  };
}
