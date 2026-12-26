import { useSettings, useTask } from "@pibot/renderer-kit";
import { Icon, IconButton } from "@pibot/ui";
import chatStyles from "../chat/chat.module.css";
import { type ConversationChat, useStartConversation } from "./ConversationProvider.tsx";
import { endConversation, useConversationReady } from "./use-voice-status.ts";

/**
 * Starts conversation mode from the chat box, next to the microphone, once its models are
 * downloaded; the chat it is pressed in is the one it talks to. Pressed again, it turns it off.
 */
export function ConversationButton({
  chat,
  disabled,
}: {
  chat: ConversationChat;
  disabled: boolean;
}) {
  const { t, update } = useSettings();
  const { ready, on } = useConversationReady();
  // A start from the quick-ask panel has its own chat; until it is there this cannot choose another.
  const { start, starting } = useStartConversation();
  const task = useTask();
  if (!ready && !on) return null;
  const label = t(on ? "voice.conversation.off" : "voice.conversation.start");
  return (
    <IconButton
      className={chatStyles.composerButton}
      type="button"
      variant={on ? "primary" : "secondary"}
      label={label}
      title={label}
      aria-pressed={on}
      disabled={task.busy || (!on && (disabled || !!starting))}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        // Its own chat, whichever page is open by the time it listens.
        if (!on) return void start(chat);
        endConversation();
        void task.run(() => update({ voiceConversation: false }));
      }}
    >
      <Icon name="voice" size={18} />
    </IconButton>
  );
}
