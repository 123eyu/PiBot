import { RpcError, RpcErrorCodes } from "@pibot/protocol-base";
import { executeBrowser } from "@pibot/tools/browser";
import type { ToolResult } from "@pibot/tools/runtime";
import type { PreparedTool } from "../../../core/local-types.ts";
import { forgetLook } from "../local-prepare.ts";
import type { LocalRun } from "../local-run.ts";
import type { BrowserInput } from "../tools.ts";
import { onlyFetches, publishSite, recordComposerStep } from "./browser-publish.ts";
import { consumeBrowserSecrets } from "./secret-handles.ts";
import { speechStep } from "./speech-step.ts";

/** These only look at the page; everything else waits while the person is speaking. */
const LOOKS: ReadonlySet<string> = new Set([
  "browser_snapshot",
  "browser_screenshot",
  "browser_inspect",
  "browser_diagnostics",
  "browser_network",
  "browser_wait",
  "browser_scroll",
  "browser_tabs",
  "browser_download_list",
]);
export const onlyLooks = (tool: string) => LOOKS.has(tool);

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
  const held = LOOKS.has(input.tool)
    ? undefined
    : await local.computerUse?.afterSpeech?.(context, signal, speechStep(local, context, prepared));
  if (held) return { text: held, isError: true };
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
  // Uploads take the paths policy resolved and judged, never the model's raw strings. A chat
  // attachment goes under the person's own file name, the one its card showed.
  let uploading = prepared;
  let browserInput: BrowserInput = input;
  if (input.tool === "browser_upload") {
    const paths = prepared.sendPaths ?? [];
    const names = prepared.uploadNames;
    const staged =
      names && names.length === paths.length
        ? await run.stageUploads(
            paths.map((path, index) => ({ path, name: names[index] ?? null })),
            signal,
          )
        : { paths, staged: [] };
    // The staged files are the attachments the card approved, under their shown names; the
    // page's read roots open exactly those files for this call.
    if (staged.staged.length)
      uploading = { ...prepared, uploadFiles: [...staged.staged, ...(prepared.uploadFiles ?? [])] };
    browserInput = { ...input, args: { ...input.args, paths: staged.paths } };
  }
  // Handles, files and the approval of a site take time: asked again now that they are there.
  const late = await run.afterSpeech(prepared, signal);
  if (late) return { text: late, isError: true };
  // A change of the active tab during an approval must not redirect the approved input.
  const page = prepared.browserPage;
  if (page)
    browserInput = {
      ...browserInput,
      args: { ...browserInput.args, tab: page.tab },
    } as BrowserInput;
  forgetLook(context);
  const { tab, ...result } = await executeBrowser(
    run,
    uploading,
    browserInput,
    signal,
    !onlyFetches(local, context, input, page),
  );
  const acted = (input.tool === "browser_close" ? input.args.tab : tab) ?? page?.tab ?? "";
  if (!result.isError) {
    recordComposerStep(
      local,
      context,
      input,
      publishSite(page?.url ?? local.browser.forContext(context).pageUrl(context.botId)),
      result.text,
      acted,
      prepared.browserPublish,
      prepared.uploadNames,
    );
    const published = prepared.browserPublish;
    if (published)
      // Something went out to a website in the person's name: always on the record.
      local.approvals.audit.append({
        botId: context.botId,
        runId: context.runId,
        kind: "exec.finished",
        summary: "Attempted to publish on a website / 已尝试在网站上发布",
        detail: {
          actor: prepared.confirmedNow ? "user" : "automatic",
          toolName: input.tool,
          toolCallId: prepared.call.id,
          target: published.site,
          domain: published.site,
          reason: `publish: ${published.label || "?"} · ${published.entries
            .filter((entry) => !entry.account)
            .map((entry) => (entry.upload ? "files" : `${entry.text.length} chars`))
            .join(", ")}`.slice(0, 500),
          source: context.routineSource ?? context.auditSource ?? "chat",
        },
      });
  }
  if (input.tool === "browser_screenshot" && !result.isError && context.browserFailures)
    context.browserFailures.screenshotTaken = true;
  return result;
}
