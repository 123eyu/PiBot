// Keys and routines that something outside started (a webhook, a new event, a connected app).
import { yoloMustAsk } from "./connection-confirmation.ts";
import type { PolicyTrace } from "./explain.ts";
import { asksAboutHomeFolders, containedIn, looksLikeKeyFile } from "./outside-read.ts";
import { ROUTINE_KEY_READ_CONFIRM } from "./outside-read-reasons.ts";
import type { EvaluationInput, Platform, PolicyResult } from "./types.ts";

/**
 * Text from outside could be what sends such a run to a key, and nobody is watching, so the
 * person is asked before each key file outside the work folders: no auto-approve, remembered
 * folder or routine consent answers it. The person's own routines keep the answers they had.
 */
export function applyRoutineKeyRead(
  input: EvaluationInput,
  result: PolicyResult,
  platform: Platform,
  trace: PolicyTrace,
): void {
  if (
    !input.routineRun ||
    !asksAboutHomeFolders(input) ||
    result.decision === "deny" ||
    yoloMustAsk(result)
  )
    return;
  const { path } = result;
  const reads =
    input.request.category === "read_file" && path?.exists && !path.root
      ? [path.path]
      : (result.outsideReads ?? []);
  if (
    !reads.some(
      (read) =>
        looksLikeKeyFile(read, platform) &&
        !containedIn(input.botData?.allowed ?? [], read, platform),
    )
  )
    return;
  result.decision = "ask";
  result.reason = ROUTINE_KEY_READ_CONFIRM;
  result.canRemember = false;
  delete result.grantScope;
  if (input.request.category === "run_command")
    result.commandNetwork = { allowAll: false, domains: [] };
  trace.result(result, "boundary");
}
