import type { HostComputerResults } from "@pibot/protocol-base";
import { SHADOW, windowFor } from "../core/attached.ts";
import { type Call, isUsableWindow, type ServiceContext, windowsOf } from "../core/context.ts";
import type {
  AppInfo,
  ComputerDriver,
  OwnDialog,
  RawElement,
  Rect,
  WindowInfo,
} from "../core/types.ts";
import { isBlockedWindow } from "../guard/blocklist.ts";
import { TEXT_ROLE } from "./secure-input.ts";

/**
 * The alerts, dialogs and sheets of an app, for a read. A file manager reports a failed move in a
 * small window of its own, while the window the bot works in shows nothing at all: every step then
 * looked done. New windows are told by the app's window list, which a read fetches anyway; only a
 * new one is read. A window to work in is left alone after two reads; an alert is read each time
 * it is open, since right after it opened its text can still be missing.
 */
type Dialog = NonNullable<
  Extract<HostComputerResults["host.computer.uiTree"], { ok: true }>["dialogs"]
>[number];
type Raw = Pick<Awaited<ReturnType<ComputerDriver["readTree"]>>, "elements" | "whole">;

const DIALOG = /^(?:AX(?:Sheet|Dialog|SystemDialog)|sheet|dialog|alert)$/i;
const BUTTON = /^(?:AX)?(?:Button|push button)$/i;
const SHOWN_TEXT = /^(?:AX)?(?:StaticText|Text|label|static)$/i;
const PROGRESS = /progress|busy ?indicator|spinner/i;
/** What a window for working in has and an alert does not. */
const WORK = /web ?area|document|table|outline|list|tree|grid|browser|tool ?bar|tab ?group/i;
/** What the system adds to a window: the title bar on Windows, the app's menu bar on macOS. */
const FRAME = /^(?:AX)?(?:title ?bar|menu ?bar)$/i;
const LIMITS = { maxNodes: 80, maxDepth: 24 };
const ALERT_PARTS = 40;
/** Off only to compare the time. */
const WAIT_ONCE = process.env.PIBOT_COMPUTER_WAIT_ONCE !== "0";
/** An older list may miss an alert; asking again takes much longer on Windows. */
const LIST_AGE_MS = { win32: 1_500, other: 200 };

const clean = (text: string | undefined, max: number) =>
  (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** Everything in the window. A text can come without a parent, so nobody has to vouch for it. */
function allOf(raw: Raw, root: RawElement) {
  const frame = new Set<number>();
  const parts = raw.elements.filter((e) => {
    if (!FRAME.test(e.role) && !(e.parentIndex !== undefined && frame.has(e.parentIndex)))
      return e !== root;
    frame.add(e.index);
    return false;
  });
  const texts = (raw.whole?.texts ?? []).filter(
    (t) => t.parentIndex === undefined || !frame.has(t.parentIndex),
  );
  return { parts, texts: texts.map((t) => t.text) };
}

function inside(raw: Raw, root: RawElement) {
  const ids = new Set([root.index]);
  const parts = raw.elements.filter((e) => {
    if (e.parentIndex === undefined || !ids.has(e.parentIndex) || FRAME.test(e.role)) return false;
    ids.add(e.index);
    return true;
  });
  const texts = (raw.whole?.texts ?? [])
    .filter((t) => t.parentIndex !== undefined && ids.has(t.parentIndex))
    .map((t) => t.text);
  return { parts, texts };
}

/** Undefined while it shows progress: copying or loading closes by itself and asks nothing. */
function describe({ parts, texts }: ReturnType<typeof inside>, root: RawElement, name?: string) {
  if (parts.some((e) => PROGRESS.test(e.role))) return undefined;
  const title = clean(name || root.label, 200);
  const buttons = parts.filter((e) => BUTTON.test(e.role)).map((e) => clean(e.label, 100));
  // Texts that are only shown. What a field holds is never repeated here.
  const shown = parts.filter((e) => SHOWN_TEXT.test(e.role) && !e.secure);
  // The value is what a text shows; its label can be a note for screen readers.
  const said = [...shown.map((e) => e.value), ...shown.map((e) => e.label), ...texts].map((t) =>
    clean(t, 400),
  );
  const text = [...new Set(said)]
    .filter((t) => t && t !== title && !buttons.includes(t))
    .slice(0, 2)
    .join(" ");
  const about = {
    title,
    ...(text ? { text: text.slice(0, 400) } : {}),
    buttons: [...new Set(buttons)].filter(Boolean).slice(0, 8),
    fields: parts.filter((e) => TEXT_ROLE.test(e.role) && !SHOWN_TEXT.test(e.role)).length,
  };
  return { about, parts };
}

/** A window of its own counts when the system calls it a dialog, or when it is only text and buttons. */
function alertIn(raw: Raw, title: string) {
  const root = raw.elements.find((e) => e.depth === 0) ?? raw.elements[0];
  const found = root && describe(allOf(raw, root), root, title);
  if (!root || !found) return null;
  const { about, parts } = found;
  const alert =
    DIALOG.test(root.role) ||
    (!!about.text &&
      about.buttons.length > 0 &&
      about.buttons.length <= 4 &&
      about.fields === 0 &&
      parts.length <= ALERT_PARTS &&
      !parts.some((e) => WORK.test(e.role)));
  return alert ? about : null;
}

/** What the system itself calls a dialog: a modal one has to be answered, whatever is in it. */
function ownAlert(d: OwnDialog) {
  const small = d.fields === 0 && !d.work && d.parts <= ALERT_PARTS;
  if (!d.modal && !(small && (d.texts.some(Boolean) || d.buttons.length > 0))) return null;
  const title = clean(d.title, 200);
  const buttons = [...new Set(d.buttons.map((b) => clean(b, 100)))].filter(Boolean).slice(0, 8);
  const texts = [...new Set(d.texts.map((t) => clean(t, 400)))].filter((t) => t && t !== title);
  const text = texts.slice(0, 2).join(" ").slice(0, 400);
  return { title, ...(text ? { text } : {}), buttons, fields: d.fields };
}

/**
 * The system can draw a message through a second, larger window around it, shadow included. That
 * one is on screen but cannot be read or pressed; the message's own window can, and is listed as
 * not on screen.
 */
const standsFor = (shown: WindowInfo, real: WindowInfo) => {
  const left = real.bounds.x - shown.bounds.x;
  const top = real.bounds.y - shown.bounds.y;
  const right = shown.bounds.width - real.bounds.width - left;
  const bottom = shown.bounds.height - real.bounds.height - top;
  return (
    shown.id !== real.id &&
    shown.title === "" &&
    Math.min(left, top, right, bottom) >= 0 &&
    Math.max(left, top, right, bottom) <= SHADOW &&
    Math.abs(left - right) <= 2
  );
};

export async function appDialogs(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  window: WindowInfo,
  raw: Raw,
): Promise<Dialog[]> {
  const found: Dialog[] = raw.elements
    .filter((e) => e.depth > 0 && DIALOG.test(e.role))
    .flatMap((e) => describe(inside(raw, e), e)?.about ?? []);
  const known = ctx.firstWindows?.get(`${call.scope.runId}\u0000${app.pid}`);
  if (!known) return found.slice(0, 5);
  const cached = ctx.windows?.get(app.pid);
  const age = cached ? (ctx.now ?? Date.now)() - cached.at : Number.POSITIVE_INFINITY;
  const most = ctx.driver.platform === "win32" ? LIST_AGE_MS.win32 : LIST_AGE_MS.other;
  const list = await windowsOf(ctx, call.signal, app.pid, age > most);
  const showing = list.filter((w) => isUsableWindow(w) && w.onScreen);
  // Closed or hidden since: the same id coming back is news again.
  const ids = new Set(showing.map((w) => w.id));
  for (const id of known.ids) if (!ids.has(id)) known.ids.delete(id);
  for (const id of known.newer.keys()) if (!ids.has(id)) known.newer.delete(id);
  known.silent ??= new Set();
  const { silent } = known;
  for (const id of silent) if (!ids.has(id)) silent.delete(id);
  // A panel on the window read is a window in the list too, one that cannot be read by itself:
  // it is in this tree already, and trying cost every step the wait for a window still opening.
  const panels = new Set(
    raw.elements
      .filter((e) => e.depth > 0 && DIALOG.test(e.role) && e.frame)
      .map((e) => windowFor(showing, { title: "", bounds: e.frame as Rect })?.id),
  );
  const fresh = showing.filter(
    (w) =>
      !known.ids.has(w.id) && !isBlockedWindow(app, w) && (w.id === window.id || !panels.has(w.id)),
  );
  let named = false;
  for (const w of fresh) {
    let about: ReturnType<typeof alertIn> = null;
    const plainReads = known.newer.get(w.id) ?? 0;
    if (plainReads < 2) {
      const read =
        w.id === window.id
          ? raw
          : await ctx.driver
              // The wait for a window that is just opening is worth it once. Some never answer, such
              // as the one a message is drawn in, and cost every later read the same wait.
              .readTree(w, { ...LIMITS, noWait: WAIT_ONCE && silent.has(w.id) }, call.signal)
              .catch(() => undefined);
      call.signal.throwIfAborted();
      if (read?.elements.length) silent.delete(w.id);
      else silent.add(w.id);
      // Not there for accessibility yet, or still at work: looked at again with the next read.
      if (!read?.elements.length || read.elements.some((e) => PROGRESS.test(e.role))) continue;
      about = alertIn(read, w.title);
      known.newer.set(w.id, about ? 0 : plainReads + 1);
    }
    if (!about) continue;
    named = true;
    found.unshift({ window: w.id.slice(0, 64), ...about });
  }
  // The app itself is asked only when its windows told of no dialog: this is one more question on
  // most reads. It knows the dialogs that are missing from the list or could not be read.
  if (named || !ctx.driver.ownDialogs) return found.slice(0, 5);
  const own = await ctx.driver.ownDialogs(app.pid, call.signal).catch(() => []);
  call.signal.throwIfAborted();
  const hidden = list.filter((w) => !w.onScreen);
  for (const d of own) {
    const real = list.find((w) => w.id === d.windowId && isUsableWindow(w));
    const drawn = real && !real.onScreen && showing.find((s) => standsFor(s, real));
    const w = real?.onScreen || drawn ? real : windowFor(showing, d);
    if (w && drawn) {
      // Open since before this run when the window drawn for it already was.
      if (d.busy || w.id === window.id || known.ids.has(drawn.id) || isBlockedWindow(app, w))
        continue;
      const about = ownAlert(d);
      if (about) found.unshift({ window: w.id.slice(0, 64), ...about });
      continue;
    }
    if (d.busy || (w ? !fresh.includes(w) || w.id === window.id : windowFor(hidden, d))) continue;
    if (!w && isBlockedWindow(app, { title: d.title })) continue;
    const about = ownAlert(d);
    if (about)
      found.unshift({ ...(w ? { window: w.id.slice(0, 64) } : { unlisted: true }), ...about });
  }
  return found.slice(0, 5);
}
