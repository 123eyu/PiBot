// Private chats and runs whose answer everybody in a messenger group can read.
import { yoloMustAsk } from "./connection-confirmation.ts";
import type { PolicyTrace } from "./explain.ts";
import { containedIn } from "./outside-read.ts";
import { MESSENGER_GROUP_PRIVATE } from "./outside-read-reasons.ts";
import type { EvaluationInput, Platform, PolicyResult } from "./types.ts";

/**
 * Other people write in that group too, and what they write can steer the Bot. Reading a private
 * topic, another Bot's chats or a private chat's attachment is therefore asked each time: no
 * permission level, remembered answer or auto-approve speaks for the person here.
 */
export function applyMessengerGroup(
  input: EvaluationInput,
  result: PolicyResult,
  platform: Platform,
  trace: PolicyTrace,
): PolicyResult {
  const { messengerGroup: group, request } = input;
  if (!group || result.decision === "deny") return result;
  const file =
    (request.category === "read_file" || request.category === "list_dir") &&
    result.reason === "bot_attachment"
      ? result.path?.path
      : undefined;
  const isPrivate =
    (request.category === "read_messages" && request.privateTopic === true) ||
    (request.category === "bot_contact" && request.operation === "read") ||
    (file !== undefined && !containedIn(group.files, file, platform));
  if (!isPrivate) return result;
  result.messengerGroup = group.name;
  if (yoloMustAsk(result)) return result;
  result.decision = "ask";
  result.reason = MESSENGER_GROUP_PRIVATE;
  result.canRemember = false;
  delete result.grantScope;
  return trace.result(result, "boundary");
}
