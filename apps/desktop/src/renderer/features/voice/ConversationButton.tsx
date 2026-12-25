import { useSettings, useTask } from "@pibot/renderer-kit";
import { Icon, IconButton } from "@pibot/ui";
import chatStyles from "../chat/chat.module.css";
import { endConversation, useConversationReady } from "./use-voice-status.ts";

/**
 * Starts conversation mode from the chat box, next to the microphone, once its models are
 * downloaded; the chat it is pressed in is the one it talks to. Pressed again, it turns it off.
 */
export function ConversationButton({ disabled }: { disabled: boolean }) {
  const { t, update } = useSettings();
  const { ready, on } = useConversationReady();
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
      disabled={task.busy || (disabled && !on)}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        if (on) endConversation();
        void task.run(() => update({ voiceConversation: !on }));
      }}
    >
      <Icon name="voice" size={18} />
    </IconButton>
  );
}
