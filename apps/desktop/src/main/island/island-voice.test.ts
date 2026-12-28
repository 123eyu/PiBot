import { createTranslator } from "@pibot/i18n";
import type { VoicePresence } from "@pibot/protocol";
import { expect, it } from "vitest";
import { islandVoice } from "./island-voice.ts";

const t = createTranslator("zh");
const hearing: VoicePresence = {
  botName: "Pi",
  state: "hearing",
  onPage: true,
  caption: { text: "整理资料", final: false },
};

it("hands captions between the chat band and the live island without showing both", () => {
  expect(islandVoice(hearing, true, t)).toBeUndefined();
  for (const final of [false, true]) {
    const caption = { text: "整理资料", final };
    const background = islandVoice({ ...hearing, caption }, false, t);
    expect(islandVoice({ ...hearing, caption, onPage: false }, true, t)).toEqual(background);
    if (process.platform === "linux") {
      expect(background?.caption).toBeUndefined();
    } else {
      expect(background?.caption).toBe(true);
      expect(background?.text).toBe(
        t(final ? "voice.conversation.heard" : "voice.conversation.preview", {
          text: caption.text,
        }),
      );
    }
  }
});

it("keeps stale words out of the island while muted, stopped, or awaiting a decision", () => {
  const changes: Partial<VoicePresence>[] = [
    { state: "muted" },
    { state: "off" },
    { notice: "mic_lost" },
    { card: { approvalId: "approval", note: "Review" } },
    { unsent: "待发送" },
  ];
  for (const change of changes) {
    const row = islandVoice({ ...hearing, ...change }, false, t);
    expect(row?.caption).toBeUndefined();
    expect(row?.text).not.toContain("整理资料");
  }
  expect(islandVoice(null, false, t)).toBeUndefined();
});
