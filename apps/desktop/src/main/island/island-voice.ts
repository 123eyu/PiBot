import type { createTranslator } from "@pibot/i18n";
import type { VoicePresence } from "@pibot/protocol";
import type { IslandPresentation } from "../../shared/live-island.ts";

/**
 * Conversation mode's row in the live island. An open microphone must be visible whenever its own
 * band is not, so the row shows with the island switched off too, like the computer-use bar.
 */
export function islandVoice(
  presence: VoicePresence | null,
  foreground: boolean,
  t: ReturnType<typeof createTranslator>,
): IslandPresentation["view"]["voice"] {
  if (!presence || (foreground && presence.onPage)) return undefined;
  const { state, notice, unsent, botName: bot } = presence;
  const caption =
    !notice &&
    !unsent &&
    !presence.card &&
    state !== "off" &&
    state !== "muted" &&
    process.platform !== "linux"
      ? presence.caption
      : undefined;
  return {
    state,
    ...(caption ? { caption: true as const } : {}),
    text: unsent
      ? t("voice.conversation.heard", { text: unsent })
      : notice
        ? t(`voice.conversation.notice.${notice}`)
        : caption
          ? t(caption.final ? "voice.conversation.heard" : "voice.conversation.preview", {
              text: caption.text,
            })
          : t("voice.conversation.island", { bot, state: t(`voice.conversation.short.${state}`) }),
    problem:
      !!notice &&
      !["ended", "other_chat", "card_allowed", "card_denied"].includes(notice) &&
      !unsent,
    ...(unsent ? { undoLabel: t("voice.conversation.undo") } : {}),
    // Nothing to mute while nothing is listening.
    ...(state === "off"
      ? {}
      : {
          mute: {
            on: state === "muted",
            label: t(
              state === "muted" ? "voice.conversation.unmuteShort" : "voice.conversation.muteShort",
            ),
          },
        }),
    offLabel: t("voice.conversation.offShort"),
  };
}

/** Its styles, added to the island page's own sheet. */
export const ISLAND_VOICE_STYLE = `
.pill.voice{gap:8px;padding:0 7px 0 14px;max-width:calc(var(--island-room,100vw) - 24px);box-sizing:border-box}
*+.pill.voice{margin-top:6px}
.voice-dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--avatar-green)}
.voice-dot[data-state="hearing"],.voice-dot[data-state="speaking"]{animation:pulse var(--dur-pulse) ease-in-out infinite}
.voice-dot[data-state="muted"],.voice-dot[data-state="off"],.voice-dot[data-state="starting"]{background:currentColor;opacity:.5}
.voice-dot[data-state="paused"],.voice-dot[data-problem="true"]{background:var(--avatar-amber);opacity:1}
.voice-text{min-width:0;max-width:420px;overflow:hidden;text-overflow:ellipsis}
@media (prefers-reduced-motion:reduce){.voice-dot[data-state]{animation:none}}`;
