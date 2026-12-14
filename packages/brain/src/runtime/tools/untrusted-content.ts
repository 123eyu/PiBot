import type { PreparedTool, ToolRunContext } from "../../core/local-types.ts";

export function noteUntrustedContent(context: ToolRunContext, source?: string) {
  context.untrustedContent ??= { seen: false };
  context.untrustedContent.seen = true;
  if (source) {
    const clean = source
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
      .trim()
      .slice(0, 200);
    if (clean) context.untrustedContent.source = clean;
  }
}

/**
 * Redacted source label (website domain or connected app / message label, never content)
 * recorded when a tool reads external web, browser, connector, or email content.
 */
export function untrustedContentSource(
  prepared: PreparedTool,
  redactor: { redact(text: string): string },
): string | undefined {
  const tool = prepared.call.tool;
  if (prepared.result.domain) return redactor.redact(prepared.result.domain);
  if (prepared.result.url) {
    try {
      const host = new URL(prepared.result.url).hostname;
      if (host) return redactor.redact(host);
    } catch {
      // Malformed URL falls through to tool-level label below.
    }
  }
  if (prepared.connector?.connector.name) return redactor.redact(prepared.connector.connector.name);
  if (prepared.capabilityConnector?.capabilityId)
    return redactor.redact(prepared.capabilityConnector.capabilityId);
  if (tool === "web_search") return "web_search";
  if (tool.startsWith("browser_")) return "browser";
  if (tool === "read_messages" || tool === "read_bot_chats") return "messages";
  return undefined;
}

/** Record provenance before returned content reaches the model, including journal replays. */
export function readsUntrustedContent(prepared: PreparedTool) {
  const tool = prepared.call.tool;
  return (
    !!prepared.connector ||
    !!prepared.capabilityConnector ||
    tool.startsWith("browser_") ||
    [
      "read_file",
      "review_read",
      "office_inspect",
      "office_read",
      "office_preview",
      "office_render",
      "office_edit",
      "connector_discover",
      "connector_call",
      "search_text",
      "code_navigate",
      "code_outline",
      "code_symbols",
      "code_map",
      "web_fetch",
      "web_search",
      "read_messages",
      "message_bot",
      "read_bot_chats",
      "screenshot",
      "ui_tree",
      "keys",
      "image_result",
      "run_command",
      "background_command",
      "write_stdin",
      "phone_media",
      "phone_media_get",
      "phone_sms_code",
      "phone_calls",
      "phone_notifications",
      "phone_screen",
      "phone_act",
      "phone_run",
      "phone_shortcut",
    ].includes(tool)
  );
}
