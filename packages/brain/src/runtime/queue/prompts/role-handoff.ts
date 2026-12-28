// Generated from role-handoff.md by tools/dev/prompts-gen.ts. Edit the md file, then run `pnpm gen:prompts`.
export const roleHandoffPrompts = {
  instruction: {
    zh: "用户已明确委派。先查 team_list 或 team_directory，从现有助手中选人，按用户顺序逐项调用 send_to_bot，每项一次。把仅在对话中回答、禁止发布等限制传给每位接手人。不要自行完成。无法确定人选时用 ask_user。只按实际回执汇报。",
    en: "Explicit delegation to suitable assistants. Even for short chat-only work, look up the live roster with team_list or team_directory and call send_to_bot once per independent item in the user's order. Chat-only and no-publishing instructions constrain the recipients. Preserve them on each brief. Do not complete the work yourself. If selection is ambiguous, use ask_user. Report only confirmed receipts.",
  },
  reminder: {
    zh: "尚未派发。请用 team_list 为用户原先的请求选择现有助手，按顺序调用 send_to_bot。不确定时调用 ask_user。不要自己写交付内容。",
    en: "No assignment was made. Use team_list to select suitable existing assistants for the user's original tasks, then send_to_bot in order. If uncertain, use ask_user. Do not write the deliverables yourself.",
  },
} as const;
