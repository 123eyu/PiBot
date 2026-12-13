// The keyboard half of the shield the overlay puts over a page while a Bot works there (the
// overlay's own element takes pointer, wheel and drops). Keys and edits the person makes in that
// tab do not reach the page. The Bot's own trusted keys (debugger steps) are trusted events too,
// so the background says when they run (`botTyping`). Browser shortcuts stay the browser's: keys
// with Ctrl or Cmd are kept from the page's listeners but not cancelled, and the edits they would
// make (paste, cut, undo) are stopped below; function keys pass. Only this tab's page is
// affected, and nothing is held once the overlay is gone.

/** Longest a Bot typing step may claim the keyboard: a lost "done" never leaves keys open. */
const TYPING_MAX_MS = 60_000;
let typingUntil = 0;
/** Bot actions this script is running now (its edits are the Bot's, not the person's). */
let acting = 0;

/** The background is typing for the Bot here (`on`), or has finished. */
export function botTyping(on: boolean) {
  typingUntil = on ? Date.now() + TYPING_MAX_MS : 0;
}

/** Runs one Bot action; the edits it makes on the page pass the shield. */
export async function asBot<T>(work: () => Promise<T>): Promise<T> {
  acting++;
  try {
    return await work();
  } finally {
    acting--;
  }
}

/**
 * Keeps the person's keyboard input off the page while `active()` says the Bot works here.
 * `own` names the overlay's host, whose pill buttons still take Enter and Space.
 */
export function keepInputOff(input: { active(): boolean; own(node: EventTarget): boolean }) {
  const blocking = (event: Event) =>
    event.isTrusted &&
    acting === 0 &&
    Date.now() >= typingUntil &&
    input.active() &&
    !event.composedPath().some((node) => input.own(node));
  for (const type of ["keydown", "keypress", "keyup"])
    window.addEventListener(
      type,
      (event) => {
        if (!blocking(event)) return;
        const key = event as KeyboardEvent;
        if (/^F\d{1,2}$/.test(key.key)) return;
        event.stopImmediatePropagation();
        if (!key.ctrlKey && !key.metaKey) event.preventDefault();
      },
      true,
    );
  for (const type of ["beforeinput", "paste", "cut", "drop"])
    window.addEventListener(
      type,
      (event) => {
        if (!blocking(event)) return;
        event.stopImmediatePropagation();
        event.preventDefault();
      },
      true,
    );
  // An input method composes text without a cancellable key; leaving the field ends it.
  window.addEventListener(
    "compositionstart",
    (event) => {
      if (!blocking(event)) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement) active.blur();
    },
    true,
  );
}
