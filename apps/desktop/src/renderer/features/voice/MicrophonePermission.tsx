import { SystemPermissionRow } from "@pibot/computer-use/ui";
import { useSettings } from "@pibot/renderer-kit";
import { useCallback, useEffect, useState } from "react";
import type { VoiceMicrophoneStatus } from "../../../shared/voice.ts";

/**
 * The system's microphone permission, while voice input is on. Reading it never prompts; the
 * button asks the system first and opens its settings only for an earlier refusal.
 */
export function MicrophonePermission() {
  const { t, settings } = useSettings();
  const on = settings?.voiceInput === true;
  const [status, setStatus] = useState<VoiceMicrophoneStatus>();
  const [opening, setOpening] = useState(false);
  const read = useCallback(async () => {
    const next = await window.pibotVoice?.microphoneStatus();
    if (next) setStatus(next);
  }, []);
  useEffect(() => {
    if (!on) return;
    void read();
    // The person comes back from System Settings.
    const refresh = () => void read();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [on, read]);
  if (!on || !status || status === "unsupported") return null;
  return (
    <SystemPermissionRow
      icon="shield"
      tone="orange"
      label={t("voice.permission")}
      note={t(
        settings?.voiceConversation === true
          ? "voice.permissionNoteConversation"
          : "voice.permissionNote",
      )}
      status={status}
      disabled={opening}
      onOpen={() => {
        setOpening(true);
        void Promise.resolve(window.pibotVoice?.openMicrophoneSettings())
          .then(read)
          .finally(() => setOpening(false));
      }}
    />
  );
}
