// A Bot step must never open the system file picker in the user's browser: an open picker holds
// that window's tabs ("Tabs cannot be edited right now") until someone closes it, and the Bot
// cannot. A page may open one only within a few seconds of trusted input (its "user activation"),
// which a Bot's debugger keys give it as well; a click on the upload button soon after then
// opened the picker and wedged the Bot's tabs. Uploads go through `upload`, which sets the files
// without any picker.

/** How long the browser treats a page as just used after trusted input, with a margin. */
const ACTIVATION_MS = 6_000;
let guardUntil = 0;
let blockedAt = 0;
let whileBotWorks: () => boolean = () => false;

/** A Bot action just happened here: pickers stay closed for the activation it may have given. */
export function guardFileChooser() {
  guardUntil = Date.now() + ACTIVATION_MS;
}

/** The person took the page over: from now on a picker is theirs to open. */
export function releaseFileChooser() {
  guardUntil = 0;
}

/** Pickers also stay closed for as long as this says a Bot works on the page. */
export function guardFileChooserWhile(predicate: () => boolean) {
  whileBotWorks = predicate;
}

/** Whether a picker was kept closed at or after `since` (Date.now() milliseconds). */
export function fileChooserBlockedSince(since: number) {
  return blockedAt >= since;
}

const fileInput = (node: unknown): node is HTMLInputElement =>
  node instanceof HTMLInputElement && node.type === "file";

// Capture on the window sees the click before the input acts on it; a cancelled click on a file
// input (also the one a label or a page script passes on) never opens the picker.
window.addEventListener(
  "click",
  (event) => {
    if (Date.now() > guardUntil && !whileBotWorks()) return;
    if (!fileInput(event.composedPath()[0]) && !fileInput(event.target)) return;
    event.preventDefault();
    blockedAt = Date.now();
  },
  true,
);
