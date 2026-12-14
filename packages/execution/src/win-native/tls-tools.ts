/**
 * Windows native sandbox (`srt-win`) runs commands under a write-restricted token, where Windows
 * Schannel refuses to hand out TLS credentials. Tools built on WinHTTP / WinINet / Schannel cannot
 * complete HTTPS handshakes inside the sandbox and must offer an explicit Level-2 outside-sandbox
 * prompt instead of failing silently.
 */

export interface WindowsSystemTlsMatch {
  tool: string;
}

const SEGMENT_SPLIT = /\s*(?:&&|\|\||[;|\r\n])\s*/u;

const SYSTEM_TLS_PATTERNS: readonly { tool: string; pattern: RegExp }[] = [
  // PowerShell web cmdlets and their built-in aliases (WinHTTP/.NET HttpClient -> Schannel).
  {
    tool: "Invoke-WebRequest",
    pattern: /(?:^|[\s(])(?:invoke-webrequest|iwr|wget)(?=$|[\s.])/iu,
  },
  {
    tool: "Invoke-RestMethod",
    pattern: /(?:^|[\s(])(?:invoke-restmethod|irm)(?=$|[\s.])/iu,
  },
  // System32 curl.exe (and bare `curl` in PowerShell, which resolves to Invoke-WebRequest or System32 curl.exe).
  {
    tool: "curl.exe",
    pattern: /(?:^|[\s"'&])(?:[a-z]:\\[^\s"']*\\)?curl\.exe(?=$|[\s"'])/iu,
  },
  {
    tool: "curl.exe",
    pattern: /^\s*(?:&\s+)?curl(?=$|\s)/iu,
  },
  // Windows Package Manager (WinINet/WinHTTP).
  {
    tool: "winget",
    pattern: /(?:^|[\s"'&])(?:[a-z]:\\[^\s"']*\\)?winget(?:\.exe)?(?=$|[\s"'])/iu,
  },
  // .NET / NuGet restore & package commands (.NET HttpClient -> Schannel).
  {
    tool: "dotnet restore",
    pattern:
      /(?:^|[\s"'&])(?:[a-z]:\\[^\s"']*\\)?dotnet(?:\.exe)?\s+(?:restore|add\s+(?:\S+\s+)?package|nuget\s+(?:locals|list|search|verify|sign|why)|tool\s+(?:install|update|restore))(?=$|\s)/iu,
  },
  {
    tool: "nuget",
    pattern: /(?:^|[\s"'&])(?:[a-z]:\\[^\s"']*\\)?nuget(?:\.exe)?(?=$|[\s"'])/iu,
  },
  // Git explicitly steered to Windows Schannel (srt-win forces OpenSSL by default, so ordinary
  // git works inside the sandbox unless the command overrides http.sslBackend=schannel).
  {
    tool: "git (schannel)",
    pattern: /\bgit(?:\.exe)?\b[^\r\n]*http\.sslbackend\s*=\s*schannel/iu,
  },
  // Cargo's bundled libcurl uses Schannel on Windows when hitting remote registries/crates.io.
  // `cargo publish` stays Level 3 and is handled by the publish rule first.
  {
    tool: "cargo",
    pattern:
      /(?:^|[\s"'&])(?:[a-z]:\\[^\s"']*\\)?cargo(?:\.exe)?\s+(?:fetch|update|install|add|search|build|test|check|run|clippy|doc)(?=$|\s)/iu,
  },
];

const CARGO_OFFLINE_FLAG = /\s--offline(?=$|\s)/u;

/**
 * Returns the matched Windows system-TLS tool when a command is known to require Schannel HTTPS
 * (which fails under `srt-win`'s write-restricted token).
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

const TLS_FAILURE_MARKERS: readonly RegExp[] = [
  /SEC_E_NO_CREDENTIALS/iu,
  /0x8009030[eE]/u,
  /schannel:\s*(?:failed to receive handshake|next InitializeSecurityContext failed|AcquireCredentialsHandle|SEC_E_)/iu,
  /Could not create SSL\/TLS secure channel/iu,
  /The request was aborted:\s*Could not create SSL\/TLS/iu,
  /The SSL connection could not be established/iu,
  /WinHttpSendRequest|ERROR_WINHTTP_SECURE_FAILURE|0x80072f8f/iu,
  /AcquireCredentialsHandle(?:W|A)?\s+failed/iu,
  /CRYPT_E_NO_REVOCATION_CHECK|SEC_E_UNTRUSTED_ROOT/iu,
];

/**
 * Detects a runtime Windows Schannel/TLS handshake failure from stderr/output of a sandboxed
 * command so Pi Bot can offer the plain-language outside-sandbox retry card instead of a cryptic
 * TLS error.
 */
export function isWindowsTlsHandshakeFailure(
  output: string,
  exitCode: number | null | undefined,
): boolean {
  if (exitCode === 0) return false;
  return TLS_FAILURE_MARKERS.some((pattern) => pattern.test(output));
}
