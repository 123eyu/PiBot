import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import type { KnownAgentId } from "@pibot/external-agents-contract";
import { type LaunchDeps, launchAgent } from "./acp/launch.ts";

export async function probeAccount(
  deps: LaunchDeps,
  agentId: KnownAgentId,
  program: string,
  signal: AbortSignal,
  isolation: "sandbox" | "unisolated",
  botId?: string,
  wsl?: { distro: string; nodePath?: string; isNodeEntry?: boolean; appVersion?: string },
): Promise<"unknown" | "login_required" | "signed_in"> {
  // Antigravity has no status command, and its plain start opens a Google sign-in in the browser
  // when no login is saved. Its state comes from the ACP start instead: signed out, session/new
  // answers auth_required (-32000) without opening anything (agy 1.5.17, 2026-11-25).
  if (agentId === "antigravity") return "unknown";
  // DeepSeek Harness has no status command either, and its ACP start needs no sign-in (it reads
  // its saved key per request): a missing key shows as an auth failure of the first turn.
  if (agentId === "dsh") return "unknown";
  // OpenCode exposes provider/account listings rather than a boolean sign-in status.
  if (agentId === "opencode") return "unknown";
  const args =
    agentId === "codex"
      ? ["login", "status"]
      : agentId === "claude"
        ? ["auth", "status"]
        : ["status"];
  const folder = await realpath(await mkdtemp(join(deps.tempDir, "agent-status-")));
  try {
    const stream = await launchAgent(deps, {
      agent: { id: agentId, custom: null },
      target: { kind: "program", path: program, args },
      cwd: folder,
      writeRoots: [folder],
      isolation,
      ...(botId ? { botId } : {}),
      ...(wsl ? { wsl } : {}),
      signal,
    });
    // Keep only a boolean status observation. Do not retain the vendor's account output
    // (some versions put an account name alongside their status).
    let status: "unknown" | "login_required" | "signed_in" = "unknown";
    const observe = (line: string) => {
      if (/not (?:logged|signed) in|not authenticated|"loggedIn"\s*:\s*false/i.test(line))
        status = "login_required";
      else if (
        status !== "login_required" &&
        /\b(?:logged|signed) in\b|\bauthenticated\b|"loggedIn"\s*:\s*true/i.test(line)
      )
        status = "signed_in";
    };
    try {
      await new Promise<void>((resolve) => {
        const finish = () => {
          off();
          closed();
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const off = stream.onMessage((line) => {
          observe(line);
        });
        const closed = stream.onClose(finish);
        signal.addEventListener("abort", finish, { once: true });
        if (signal.aborted) finish();
      });
      signal.throwIfAborted();
      observe(stream.stderrTail());
      return status;
    } finally {
      await stream.close();
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
