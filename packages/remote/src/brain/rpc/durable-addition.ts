import { createHash } from "node:crypto";
import { Methods, type PhoneAdditionTarget, RpcError, RpcErrorCodes } from "@pibot/protocol";
import type { RemoteReceiptsRepo } from "../../store/index.ts";
import type { RemoteKernelPort } from "./port.ts";

interface Delivery {
  deviceId: string;
  kernel: RemoteKernelPort;
  receipts: RemoteReceiptsRepo;
}

/** One phone outbox submission, including any fallback to an ordinary turn, owns one receipt. */
export async function deliverAddition(
  { deviceId, kernel, receipts }: Delivery,
  request: {
    botId: string;
    topicId: string;
    text: string;
    clientMessageId: string;
    addition: PhoneAdditionTarget;
  },
  signal: AbortSignal,
) {
  const {
    botId,
    topicId,
    text,
    clientMessageId: requestId,
    addition: { runId, mode },
  } = request;
  const context = { deviceId, signal };
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(["addition", botId, topicId, runId, mode, text]))
    .digest("hex");
  const accepted = (message: { id: string; conversationId: string; runId: string | null }) => {
    if (message.id !== requestId || message.conversationId !== topicId || message.runId !== runId)
      throw new RpcError(RpcErrorCodes.busy, "remote_message_uncertain");
    // Same projection as a legacy addition receipt. The phone reconciles by the user message ID.
    const result = {
      conversationId: topicId,
      userMessageId: requestId,
      assistantMessageId: requestId,
      runId,
    };
    receipts.complete(deviceId, requestId, result);
    return result;
  };
  try {
    const claim = receipts.begin(deviceId, requestId, fingerprint);
    if (!claim.fresh) return claim.result;
  } catch (error) {
    if (!(error instanceof RpcError) || error.message !== "remote_message_uncertain") throw error;
    // A crash may have occurred after the kernel committed the addition but before complete().
    // 'absent' is not a refusal: another call may still be preparing or starting a fallback.
    const status = Methods["chat.appendStatus"].result.safeParse(
      await kernel
        .dispatch("chat.appendStatus", { botId, topicId, requestId }, context)
        .catch(() => undefined), // A failed lookup tells us nothing about the original write.
    );
    if (status.success && status.data.state === "accepted" && status.data.message)
      return accepted(status.data.message);
    throw error;
  }
  try {
    const message = await kernel.dispatch(
      "chat.append",
      { botId, topicId, runId, requestId, mode, text },
      context,
    );
    return accepted(Methods["chat.append"].result.parse(message));
  } catch (error) {
    // append_unavailable also covers stopped, replaced and approval-blocked runs. Only a
    // live session that explicitly needs new connection tools may start a separate turn.
    if (
      !(error instanceof RpcError) ||
      error.code !== RpcErrorCodes.busy ||
      error.message !== "append_connection_turn"
    ) {
      if (!refused(error)) throw new RpcError(RpcErrorCodes.busy, "remote_message_uncertain");
      receipts.release(deviceId, requestId);
      throw error;
    }
  }
  try {
    const result = await kernel.dispatch(
      "chat.send",
      { botId, topicId, text, phoneAdditionRunId: runId },
      context,
    );
    receipts.complete(deviceId, requestId, result);
    return result;
  } catch (error) {
    if (!refused(error)) throw new RpcError(RpcErrorCodes.busy, "remote_message_uncertain");
    receipts.release(deviceId, requestId);
    throw error;
  }
}

// These named preflight refusals happen before admission. In particular an arbitrary
// busy, timeout, closed transport, malformed result or internal error is not a refusal.
function refused(error: unknown) {
  return (
    error instanceof RpcError &&
    ((error.code === RpcErrorCodes.invalidParams && error.message === "image_steer_unsupported") ||
      (error.code === RpcErrorCodes.noModel && error.message === "no_model") ||
      (error.code === RpcErrorCodes.busy &&
        ["busy", "append_full", "append_duplicate", "remote_kernel_capacity"].includes(
          error.message,
        )))
  );
}
