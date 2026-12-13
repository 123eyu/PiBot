/**
 * Suggestion sets a built-in role shipped before. A Bot keeps the set it was created with, and the
 * empty chat only swaps in the role's current set while the saved one is still the role's own; a
 * changed set would otherwise strand every existing Bot on the old cards. Append the old set here
 * whenever a role's `quickPrompts` change.
 */
export const FORMER_QUICK_PROMPTS: Readonly<
  Record<string, readonly { zh: readonly string[]; en: readonly string[] }[]>
> = {
  "social-media": [
    {
      zh: ["下周发什么？给我 5 个选题", "把这篇长文改成一篇小红书笔记", "排一个月的内容日历"],
      en: [
        "What should we post next week? Give me 5 topics",
        "Turn this long article into a short social post",
        "Plan a month-long content calendar",
      ],
    },
    {
      zh: [
        "写一篇小红书图文笔记，配好图，发之前给我看",
        "把这件事写成一条带图的 X 帖子，发之前给我看",
        "给这段视频写抖音标题和简介并上传，发之前给我看",
      ],
      en: [
        "Write a RedNote (Xiaohongshu) post with images; show me before it goes out",
        "Turn this into an X post with an image; show me before it goes out",
        "Write a Douyin title and caption for this video and upload it; show me before it goes out",
      ],
    },
  ],
};
