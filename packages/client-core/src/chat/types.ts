import type {
  AgentErrorCode,
  AttachmentInput,
  Bot,
  EventPayloads,
  FolderSelection,
  ImageModelInfo,
  Message,
  ModelInfo,
} from "@pibot/protocol";
import type { ClientPeer } from "../rpc/peer.ts";
export interface ChatTarget {
  botId?: string;
  topicId?: string;
  draftId?: string;
}
export type ChatPeer = Pick<ClientPeer, "call" | "on">;
export type RequestError =
  | AgentErrorCode
  | "busy"
  | "uncertain"
  | "image_steer_unsupported"
  | "image_unsupported"
  | "attachment_invalid"
  | "scanned_pdf_unsupported"
  | "attachment_conversion"
  | "attachment_context_full"
  | "mention_unresolved"
  | "quote_unavailable"
  | "topic_busy";
export type ChatRequestError =
  | RequestError
  | "append_unavailable"
  | "append_full"
  | "append_duplicate";
export interface PendingChatAddition {
  requestId: string;
  botId: string;
  topicId: string;
  runId: string;
  text: string;
  attachments: AttachmentInput[];
  attachmentIds: string[];
}
export interface ChatState {
  needsFreshTopic?: boolean;
  bot?: Bot;
  conversationId?: string;
  models: ModelInfo[];
  imageModels: ImageModelInfo[];
  messages: Message[];
  loading: boolean;
  historyReady: boolean;
  historyError: boolean;
  metadataError: boolean;
  metadataLoading: boolean;
  /** A Bot or model read went unanswered (slow start) and is being retried; not an error yet. */
  metadataRetrying?: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  pending: boolean;
  /** `runId` is filled in when the answer names it: speech begun meanwhile still holds this object. */
  pendingSend?: { clientMessageId: string; acceptBefore: number; runId?: string };
  stopping: boolean;
  /** Counts the stops asked for here, so that speech on its way is not sent after one. */
  stops?: number;
  /** Counts the messages sent from here: a stop does not mean those sent after it was said. */
  sends?: number;
  /** The tasks that were stopped, here or from another window; the newest last. */
  stoppedRuns?: readonly string[];
  stopError: boolean;
  requestError?: ChatRequestError;
  retryText?: string;
  /** The message to retry was spoken: it went without what is attached in the composer. */
  retrySpoken?: boolean;
  appendUncertain?: boolean;
  /** The brain says the current model's context is too small for this topic. */
  contextHint?: boolean;
  /** The folders a new-topic draft starts with; sent with its first message. */
  draftWorkplace?: FolderSelection;
}
export type ChatEvent =
  | { kind: "message"; payload: EventPayloads["chat.message"] }
  | { kind: "attachments"; payload: EventPayloads["chat.attachments"] }
  | { kind: "delta"; payload: EventPayloads["chat.delta"] }
  | { kind: "done"; payload: EventPayloads["chat.done"] }
  | { kind: "error"; payload: EventPayloads["chat.error"] };
