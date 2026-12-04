import { markdownToPlain } from "./markdown.ts";
import type { OutboundButton, OutboundMessage, SuggestionItem } from "./types.ts";

/** Maximum UTF-8 bytes allowed in one WeCom `replyStream` chunk is 20,480; keep a safe margin. */
const MAX_STREAM_UTF8_BYTES = 19_500;

function senderName(message: OutboundMessage): string | undefined {
  const name = message.sender?.name ?? message.label;
  return name?.trim() ? name.trim() : undefined;
}

function truncateUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let end = maxBytes;
  // Avoid splitting a multi-byte UTF-8 sequence.
  while (end > 0 && ((buf[end] as number) & 0xc0) === 0x80) end--;
  return `${buf.subarray(0, end).toString("utf8")}…`;
}

/** Formats Markdown for WeCom Smart Bot `replyStream` with a bold Bot identity header. */
export function formatWeComStreamMarkdown(message: OutboundMessage): string {
  const name = senderName(message);
  const full = name ? `**【${name}】**\n${message.markdown}` : message.markdown;
  return truncateUtf8(full, MAX_STREAM_UTF8_BYTES);
}

function buttonStyle(button: OutboundButton): number {
  if (button.data.endsWith(":d")) return 3; // Danger / red
  if (button.data.endsWith(":o")) return 1; // Primary / blue
  return 2; // Neutral / gray
}

/**
 * Builds a WeCom Smart Bot `template_card` (`button_interaction` when interactive buttons are
 * present, `text_notice` for resolved states and status notices) with Bot header metadata.
 */
export function buildWeComTemplateCard(
  message: OutboundMessage,
  taskId: string,
): Record<string, unknown> {
  const name = senderName(message) ?? "Pi";
  const plain = markdownToPlain(message.markdown).trim();
  const lines = plain.split("\n").filter((line) => line.trim().length > 0);
  const title = (message.card?.title ?? lines[0] ?? name).slice(0, 64);
  const bodyLines = message.card?.title ? lines : lines.slice(1);
  const body = (bodyLines.length ? bodyLines.join("\n") : plain).slice(0, 512);
  const flatButtons = (message.buttons ?? []).flat().slice(0, 6);

  if (flatButtons.length > 0) {
    return {
      card_type: "button_interaction",
      source: { desc: name.slice(0, 32), desc_color: 0 },
      main_title: { title, desc: body.slice(0, 128) },
      ...(body.length > 128 ? { sub_title_text: body } : {}),
      task_id: taskId,
      button_list: flatButtons.map((btn) => ({
        text: btn.label.slice(0, 20),
        style: buttonStyle(btn),
        key: btn.data,
      })),
    };
  }

  return {
    card_type: "text_notice",
    source: { desc: name.slice(0, 32), desc_color: 0 },
    main_title: { title, desc: body.slice(0, 128) },
    ...(body.length > 128 ? { sub_title_text: body } : {}),
    task_id: taskId,
  };
}

/**
 * Builds a WeCom Smart Bot "找谁" candidate picker template card. WeCom allows up to 6 buttons
 * on a `button_interaction` card; extra candidates are listed in the body text as `@Name` hints.
 */
export function buildWeComPickerCard(
  items: readonly SuggestionItem[],
  taskId: string,
  selectedName?: string,
): Record<string, unknown> {
  if (selectedName) {
    return {
      card_type: "text_notice",
      source: { desc: "Pi", desc_color: 0 },
      main_title: {
        title: `已选择：${selectedName}`.slice(0, 64),
        desc: `发送「@${selectedName} 你的问题」即可直达。`,
      },
      task_id: taskId,
    };
  }

  if (!items.length) {
    return {
      card_type: "text_notice",
      source: { desc: "Pi", desc_color: 0 },
      main_title: { title: "找谁", desc: "暂无可联系的 Bot 或群。" },
      task_id: taskId,
    };
  }

  const buttonItems = items.slice(0, 6);
  const extraNames = items.slice(6, 16).map((item) => `@${item.name}`);
  const desc = extraNames.length
    ? `点击选择，或直接输入：${extraNames.join(" ")}`
    : "点击要联系的 Bot 或群：";

  return {
    card_type: "button_interaction",
    source: { desc: "Pi", desc_color: 0 },
    main_title: { title: "找谁", desc: desc.slice(0, 128) },
    task_id: taskId,
    button_list: buttonItems.map((item) => ({
      text: item.name.slice(0, 20),
      style: 2,
      key: `pibot_who_pick:${item.name}`.slice(0, 60),
    })),
  };
}
