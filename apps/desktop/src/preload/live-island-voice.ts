import type { IslandState } from "../shared/live-island.ts";

// Conversation mode's row in the live island: what the microphone is doing, mute and off. Kept
// apart from the activity and computer-use pills; it follows whatever they show.

type Send = (action: Record<string, unknown>) => void;
type Slot = {
  el: HTMLDivElement;
  dot: HTMLSpanElement;
  text: HTMLSpanElement;
  undo: HTMLButtonElement;
  mute: HTMLButtonElement;
  off: HTMLButtonElement;
  muted: boolean;
  caption?: boolean;
};
let slot: Slot | undefined;

function button(onClick: () => void) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "guard-btn";
  el.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick();
  });
  return el;
}

function create(send: Send): Slot {
  const el = document.createElement("div");
  el.className = "pill voice";
  const dot = document.createElement("span");
  dot.className = "voice-dot";
  dot.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.className = "voice-text";
  // Asks for the state it shows, not a toggle: a late click cannot open a muted microphone.
  const mute = button(() => send({ kind: "voice", action: created.muted ? "unmute" : "mute" }));
  const off = button(() => send({ kind: "voice", action: "off" }));
  const undo = button(() => send({ kind: "voice", action: "undo" }));
  undo.classList.add("primary");
  el.append(dot, text, undo, mute, off);
  const created: Slot = { el, dot, text, undo, mute, off, muted: false };
  return created;
}

export function renderIslandVoice(voice: NonNullable<IslandState["voice"]>, send: Send) {
  slot ??= create(send);
  const { el, dot, text, undo, mute, off } = slot;
  dot.dataset.state = voice.state;
  dot.dataset.problem = String(voice.problem);
  if (text.textContent !== voice.text) text.textContent = voice.text;
  text.title = voice.text;
  slot.caption = voice.caption;
  undo.hidden = !voice.undoLabel;
  if (voice.undoLabel && undo.textContent !== voice.undoLabel) undo.textContent = voice.undoLabel;
  mute.hidden = !voice.mute;
  if (voice.mute) {
    slot.muted = voice.mute.on;
    mute.classList.toggle("primary", voice.mute.on);
    if (mute.textContent !== voice.mute.label) mute.textContent = voice.mute.label;
  }
  if (off.textContent !== voice.offLabel) off.textContent = voice.offLabel;
  return el;
}

export function eraseCaption() {
  if (slot?.caption) slot.text.textContent = slot.text.title = "";
}

/** Forgets the row, returning it for its exit animation. */
export function dropIslandVoice() {
  eraseCaption();
  const el = slot?.el;
  slot = undefined;
  return el;
}
