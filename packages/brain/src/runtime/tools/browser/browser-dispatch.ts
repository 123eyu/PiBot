import { RpcError, RpcErrorCodes } from "@pibot/protocol-base";
import { executeBrowser } from "@pibot/tools/browser";
import type { ToolResult } from "@pibot/tools/runtime";
import type { PreparedTool } from "../../../core/local-types.ts";
import type { LocalRun } from "../local-run.ts";
import type { BrowserInput } from "../tools.ts";
import { consumeBrowserSecrets } from "./secret-handles.ts";

/**
 * One authorized browser tool call: a single tool, or one step of a browser script. Both take
 * this path, so a step does exactly what the single tool does after the same gate.
 */
export async function dispatchBrowser(
  run: LocalRun,
  prepared: PreparedTool,
  input: BrowserInput,
  signal: AbortSignal,
): Promise<ToolResult> {
  const { local, context } = run;
  if (prepared.browserSecretUses?.length) {
    run.assertDispatch(prepared);
    if (!prepared.confirmedNow)
      throw new RpcError(RpcErrorCodes.invalidParams, "secret_handle_refused");
    await consumeBrowserSecrets(local, context, prepared, signal);
    run.assertDispatch(prepared);
    for (const use of prepared.browserSecretUses)
      local.approvals.audit.append({
        botId: context.botId,
        runId: context.runId,
        kind: "exec.started",
        summary: "Secret handle used / 使用秘密句柄",
        detail: {
          actor: "automatic",
          toolName: input.tool,
          target: use.destination,
          domain: use.site,
          reason: `${use.kind}: ${use.name}`,
        },
      });
  }
  // Uploads take the paths policy resolved and judged, never the model's raw strings.
  const browserInput =
    input.tool === "browser_upload"
      ? { ...input, args: { ...input.args, paths: prepared.sendPaths ?? [] } }
      : input;
  const result = await executeBrowser(run, prepared, browserInput, signal);
  if (input.tool === "browser_screenshot" && !result.isError && context.browserFailures)
    context.browserFailures.screenshotTaken = true;
  return result;
}
