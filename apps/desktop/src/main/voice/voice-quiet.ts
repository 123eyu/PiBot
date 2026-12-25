import type { VoiceConversationState, VoicePresence } from "@pibot/protocol";

const TALKING: readonly VoiceConversationState[] = [
  "listening",
  "hearing",
  "thinking",
  "speaking",
  "paused",
];
/** Over a change of chat or a restarted microphone, and until a last line has been said. */
const SETTLE_MS = 3_000;
const OPEN_CARDS_MS = 5_000;

/** Something in the brain's inbox that waits for the person. */
export interface OpenCard {
  /** When it came up. */
  at: number;
  approvalId?: string | undefined;
  routineRunId?: string | undefined;
  /** The Bot of a "needs you" card. */
  handoffBotId?: string | undefined;
}

/**
 * No Pi Bot notification while the person talks with a Bot: its sound would go into the open
 * microphone and over what is being said. Muted, off or broken, notifications come as always.
 * Each process that shows notifications has its own; what still waits for the
 * person is told after it, from the brain's own list.
 */
export function createVoiceQuiet(
  openCards?: (signal: AbortSignal) => Promise<OpenCard[]>,
  settleMs = SETTLE_MS,
) {
  let active = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<(active: boolean) => void>();
  const change = (next: boolean) => {
    if (active === next) return;
    active = next;
    for (const listener of listeners) listener(next);
  };
  return {
    presence(value: VoicePresence | null) {
      if (value && TALKING.includes(value.state)) {
        clearTimeout(timer);
        timer = undefined;
        change(true);
      } else if (active)
        timer ??= setTimeout(() => {
          timer = undefined;
          change(false);
        }, settleMs);
    },
    active: () => active,
    onChange(listener: (active: boolean) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async openCards(): Promise<OpenCard[]> {
      if (!openCards) throw new Error("open_cards_unavailable");
      return openCards(AbortSignal.timeout(OPEN_CARDS_MS));
    },
    dispose() {
      clearTimeout(timer);
      listeners.clear();
    },
  };
}
export type VoiceQuiet = ReturnType<typeof createVoiceQuiet>;
