import type { OutboundButton, OutboundMessage, SuggestionItem } from "./types.ts";

export interface FeishuCardBuildOptions {
  streaming?: boolean;
  includeWhoButton?: boolean;
}

function senderName(message: OutboundMessage): string | undefined {
  const name = message.sender?.name ?? message.label;
  return name?.trim() ? name.trim() : undefined;
}

function headerTemplate(message: OutboundMessage): string {
  const kind = message.card?.kind;
  const status = message.card?.status;
  if (kind === "approval") {
    if (status === "resolved") return "grey";
    if (status === "info") return "yellow";
    return "orange";
  }
  if (kind === "notice") return "turquoise";
  if (kind === "picker") return "indigo";
  return "blue";
}

function buttonType(button: OutboundButton): "primary" | "danger" | "default" {
  if (button.data.endsWith(":d")) return "danger";
  if (button.data.endsWith(":o")) return "primary";
  return "default";
}

/**
 * Builds a Feishu interactive card payload for replies, approvals, notices, and pickers.
 * Keeps Bot identity in the card header and maps Pi Bot action buttons to card callbacks.
 */
export function buildFeishuCard(
  message: OutboundMessage,
  options: FeishuCardBuildOptions = {},
): Record<string, unknown> {
  const name = senderName(message);
  const kind = message.card?.kind ?? "reply";
  const title =
    kind === "approval"
      ? (message.card?.title ?? name ?? "审批确认")
      : (name ?? message.card?.title);

  const elements: Record<string, unknown>[] = [
    {
      tag: "markdown",
      content: options.streaming ? `${message.markdown}\n\n*…*` : message.markdown,
    },
  ];

  if (message.buttons?.length) {
    for (const row of message.buttons) {
      if (!row.length) continue;
      elements.push({
        tag: "action",
        actions: row.map((btn) => ({
          tag: "button",
          text: { tag: "plain_text", content: btn.label },
          type: buttonType(btn),
          value: {
            pibot_action: btn.data,
            pibot_card_kind: kind,
          },
        })),
      });
    }
  } else if (options.includeWhoButton && !options.streaming && kind === "reply") {
    elements.push({ tag: "hr" });
    elements.push({
      tag: "action",
      actions: [
        {
          tag: "button",
          text: { tag: "plain_text", content: "找谁" },
          type: "default",
          value: { pibot_who: "open" },
        },
      ],
    });
  }

  return {
    config: { wide_screen_mode: true, update_multi: true },
    ...(title
      ? {
          header: {
            template: headerTemplate(message),
            title: { tag: "plain_text", content: title.slice(0, 100) },
          },
        }
      : {}),
    elements,
  };
}

/**
 * Builds an interactive "找谁" picker card with live keyword search and candidate buttons
 * filtered to Bots and groups the requesting person is allowed to reach.
 */
export function buildFeishuPickerCard(
  items: readonly SuggestionItem[],
  query: string,
  selected?: { name: string; insertText: string },
): Record<string, unknown> {
  if (selected) {
    return {
      config: { wide_screen_mode: true, update_multi: true },
      header: {
        template: "indigo",
        title: { tag: "plain_text", content: `已选择：${selected.name}`.slice(0, 100) },
      },
      elements: [
        {
          tag: "markdown",
          content: `发送 \`${selected.insertText}你的问题\` 即可直达 **${selected.name}**。`,
        },
        {
          tag: "action",
          actions: [
            {
              tag: "button",
              text: { tag: "plain_text", content: "换一个" },
              type: "default",
              value: { pibot_who: "open" },
            },
          ],
        },
      ],
    };
  }

  const elements: Record<string, unknown>[] = [
    {
      tag: "input",
      name: "who_query",
      default_value: query,
      placeholder: { tag: "plain_text", content: "输入 Bot 或群的名字、拼音…" },
      value: { pibot_who: "search" },
    },
  ];

  if (!items.length) {
    elements.push({
      tag: "markdown",
      content: query.trim()
        ? `没有找到匹配「${query.trim()}」的 Bot 或群。`
        : "暂无可联系的 Bot 或群。",
    });
  } else {
    const visible = items.slice(0, 12);
    const listLines = visible.map((item) => {
      const tag = item.kind === "group" ? "群" : "Bot";
      const desc = item.description ? ` — ${item.description.slice(0, 60)}` : "";
      return `• **${item.name}** (${tag})${desc}`;
    });
    elements.push({ tag: "markdown", content: listLines.join("\n") });
    for (let i = 0; i < visible.length; i += 3) {
      const slice = visible.slice(i, i + 3);
      elements.push({
        tag: "action",
        actions: slice.map((item) => ({
          tag: "button",
          text: { tag: "plain_text", content: item.name.slice(0, 40) },
          type: "default",
          value: {
            pibot_who: "pick",
            target_id: item.id,
            target_kind: item.kind,
            target_name: item.name,
            insert_text: item.insertText,
          },
        })),
      });
    }
  }

  return {
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: "indigo",
      title: { tag: "plain_text", content: "找谁" },
    },
    elements,
  };
}
