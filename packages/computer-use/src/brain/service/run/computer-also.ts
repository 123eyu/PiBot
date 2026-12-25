import type { ComputerApp } from "@pibot/computer-use-contract/full";
import { sameAppId } from "@pibot/computer-use-contract/full";
import type { ComputerExecutionRun } from "../../context.ts";
import type { StepInput } from "../steps/computer-steps.ts";
import { rememberTree } from "./computer-observe.ts";
import { failureText, otherWindowsText, treeTruncationText } from "./computer-text.ts";
import { boundedTree } from "./tree-budget.ts";

/**
 * The further apps of one ui_tree call, read after the app it names. Each app passes the same gate
 * as a ui_tree call of its own, except that it never opens a card: an app the person has not
 * allowed is reported as such and the other reads stand. The host checks the grant once more, and
 * its driver leaves out the desktop and other app-level parts as it does for a single read. Every
 * app gets its own step row, so Records and the chat show each window that was read.
 */
export async function readAlso(
  run: ComputerExecutionRun,
  callId: string,
  apps: readonly string[] | undefined,
  signal: AbortSignal,
  record: (step: StepInput) => Promise<unknown>,
): Promise<string> {
  const { local, context } = run;
  const zh = context.language === "zh";
  const note = (app: ComputerApp, result: "done" | "denied" | "error") =>
    record({
      toolCallId: callId,
      app,
      method: "ui",
      stage: "background",
      target: zh ? "读取界面" : "read the window",
      result,
    });
  let text = "";
  for (const raw of new Set(apps ?? [])) {
    const part = await readOne(raw);
    text += `\n\n=== app ${JSON.stringify(raw)} ===\n${part}`;
  }
  return text;

  async function readOne(raw: string): Promise<string> {
    signal.throwIfAborted();
    const decision = await local.computerGrants.authorize(
      context,
      { id: callId, tool: "ui_tree", input: { app: raw }, standingOnly: true },
      signal,
    );
    if (!decision.allow) {
      await note({ id: raw, name: raw }, "denied");
      return decision.reason ?? "未允许 / Not allowed";
    }
    let shown: ComputerApp = { id: raw, name: raw };
    try {
      // Read after the gate: a standing permission may just have replaced the run's token.
      const token = local.computerGrants.token(context.runId);
      const host = local.computerHost(context);
      if (!token || !host) throw new Error("computer_host_unavailable");
      const { app } = await local.computerGrants.dispatchApp(context, "ui_tree", raw, signal);
      shown = local.computerGrants
        .grantedApps(context.runId)
        .find((item) => sameAppId(item.id, app)) ?? { id: app, name: raw };
      // Checked again right before sending, as for a single call: a connection may have changed.
      const restriction = local.connectionRestriction(context, "ui_tree", [app]);
      if (restriction) {
        await note(shown, "denied");
        return restriction;
      }
      const result = await host.call("host.computer.uiTree", { token, app }, signal);
      if (!result.ok) {
        await note(shown, "error");
        return failureText(result);
      }
      await note(shown, "done");
      context.computerElements ??= new Map();
      for (const e of result.elements)
        context.computerElements.set(e.id, `${e.role}${e.name ? ` ${e.name}` : ""}`);
      // Under the name the model used: its next step in that app names it the same way.
      rememberTree(context, raw, {}, result);
      const tree = boundedTree(result.elements, { filtered: false, zh });
      return `window ${JSON.stringify(result.window)}${treeTruncationText(result)}${otherWindowsText(result)}\n${tree.text}${tree.note}`;
    } catch {
      signal.throwIfAborted();
      await note(shown, "error");
      // One app that cannot be read must not cost the reads that worked.
      return "没能读取，请单独对它调用 ui_tree / Could not be read; call ui_tree for it on its own";
    }
  }
}
