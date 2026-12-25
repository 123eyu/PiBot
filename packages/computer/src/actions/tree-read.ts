import type {
  ComputerElement,
  HostComputerParams,
  HostComputerResults,
} from "@pibot/protocol-base";
import {
  type Call,
  type CertifiedInput,
  forgetWindows,
  otherWindows,
  resolveApp,
  resolveWindow,
  type ServiceContext,
  type WindowFacts,
  windowKey,
} from "../core/context.ts";
import { ComputerError } from "../core/errors.ts";
import type { ComputerDriver, RawElement, Rect, WindowInfo } from "../core/types.ts";
import { clock } from "./aimed-at.ts";
import { appDialogs } from "./app-dialogs.ts";
import { calendarOpen } from "./calendar-note.ts";
import { openedWindow } from "./command-window.ts";
import { coverageOf, scrollEnds } from "./coverage.ts";
import { changedByPerson, noteRead, noteShown, ownerOf, writtenByBot } from "./field-guard.ts";
import { openNameField, textHasKeyboard } from "./name-field.ts";
import { keepsId } from "./reidentify.ts";
import { scrolledPart, viewOf } from "./scroll-parts.ts";
import { near, TEXT_ROLE } from "./secure-input.ts";
import { noteLooking } from "./shown-place.ts";
import {
  type ElementIdentity,
  identitiesOf,
  identityKey,
  isSecureElement,
  toElements,
} from "./tree.ts";

/** The read limits `ui_tree` uses when the model gives none; actions verify with the same ones. */
export const DEFAULT_TREE_LIMITS = { maxNodes: 200, maxDepth: 64 };
/** How many nodes a filtered read walks; Safari reads ~2000 nodes in about two seconds. */
const FILTER_READ_NODES = 5000;
/**
 * What a window of an app's own controls is read with once the normal limit has cut it. Finder's
 * sidebar and columns used up 200 nodes before the names of a folder with five files, and the
 * model spent a turn (1.3 s) on asking again; the wider read took no longer, 140 against 151 ms.
 */
const WIDE_NODES = 600;
/** A slower first read is not repeated: the wider one could cost what it saves. */
const WIDE_AFTER_MS = 600;
/**
 * How long a window has to show the same before it counts as at rest, from the end of one read to
 * the start of the next. Two reads this far apart are enough; what comes later is not seen.
 */
const REST_MS = process.env.PIBOT_COMPUTER_REST_MS === "100" ? 100 : 200;
/** Off only to compare the time: a read that hides the values, and one more that shows them. */
const ONE_READ = process.env.PIBOT_COMPUTER_ONE_READ !== "0";
const WEB = /^(?:AXWebArea|Document|document web)$/;

/** How many model-issued tokens a window keeps for later element actions. */
const ISSUED_TOKENS = 2048;

type P<K extends keyof HostComputerParams> = HostComputerParams[K];
type R<K extends keyof HostComputerResults> = HostComputerResults[K];

function rememberElements(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  read: WindowFacts,
  issued: boolean,
) {
  const key = windowKey(window);
  const older = ctx.elements.get(key);
  // Tokens the model already holds stay resolvable however many reads later: actions read the
  // tree themselves before acting, and a bounded snapshot history dropped the model's
  // read after nine of them.
  if (older?.issued) read.issued = older.issued;
  if (older?.issuedTo) read.issuedTo = older.issuedTo;
  if (issued) issue(read, call);
  ctx.elements.delete(key);
  ctx.elements.set(key, read);
  while (ctx.elements.size > 16) ctx.elements.delete(ctx.elements.keys().next().value as string);
}

/** The wider of two reads' limits. */
export const widest = (
  a: WindowFacts["limits"],
  b: WindowFacts["limits"],
): WindowFacts["limits"] =>
  a && b
    ? { maxNodes: Math.max(a.maxNodes, b.maxNodes), maxDepth: Math.max(a.maxDepth, b.maxDepth) }
    : (a ?? b);

/** Adds a read's tokens to the window's ledger of tokens the model holds. */
function issue(read: WindowFacts, call: Call) {
  read.issued ??= new Map();
  read.issuedTo ??= new Set();
  read.issuedTo.add(ownerOf(call));
  for (const [token, facts] of read.facts) {
    facts.limits = widest(facts.limits, read.limits);
    read.issued.delete(token);
    read.issued.set(token, facts);
  }
  while (read.issued.size > ISSUED_TOKENS)
    read.issued.delete(read.issued.keys().next().value as string);
}

/**
 * The view after an action is shown to the model as a diff against its last ui_tree: unchanged
 * elements are not repeated, so the model keeps acting with the ids it already holds. Each read
 * mints new ids; issuing them all would push the model's ids out of the ledger after a few
 * steps (a 200-element window fills it in ten reads). So an element whose identity (role, label,
 * place among siblings, ancestors: what an action re-identifies by) matches an id already
 * issued answers with that id, which is refreshed instead of a new one added. That is no new
 * trust: the action resolves the old id exactly as it would have if the model had kept it from
 * its own ui_tree, against a fresh read and a fresh password-field check. One that such an action
 * would refuse, because it has no name and is in another place now, gets the new id.
 */
function keepIssuedIds(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  elements: ComputerElement[],
  /** The model asked for this read. */
  shown: boolean,
) {
  const read = ctx.elements.get(windowKey(window));
  if (!read) return elements;
  read.issued ??= new Map();
  read.issuedTo ??= new Set();
  read.issuedTo.add(ownerOf(call));
  const held = new Map<string, string>();
  for (const [token, facts] of read.issued) {
    const key = identityKey(facts);
    if (key) held.set(key, token);
  }
  // An identity seen twice in this read cannot be told apart: those keep their new ids.
  const seen = new Map<string, number>();
  const keyOf = new Map<string, string>();
  for (const e of elements) {
    const key = identityKey(read.facts.get(e.id));
    if (!key) continue;
    keyOf.set(e.id, key);
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const ids = new Map<string, string>();
  for (const e of elements) {
    const key = keyOf.get(e.id);
    const now = read.facts.get(e.id);
    const same = key && seen.get(key) === 1 ? held.get(key) : undefined;
    const was = same ? read.issued.get(same) : undefined;
    const old = was && now && keepsId(was, now) ? same : undefined;
    const facts = old ? was : now;
    if (old) ids.set(e.id, old);
    if (!facts) continue;
    // The model is shown what the row holds now, not what it held when the id was new.
    const row = now?.row;
    if (row) facts.row = row;
    else delete facts.row;
    if (now?.unread) facts.unread = true;
    // Only a read the model gets to see: one of a plan's own would let it type behind the text.
    else if (shown) delete facts.unread;
    const token = old ?? e.id;
    facts.limits = widest(facts.limits, read.limits);
    read.issued.delete(token);
    read.issued.set(token, facts);
  }
  while (read.issued.size > ISSUED_TOKENS)
    read.issued.delete(read.issued.keys().next().value as string);
  return elements.map((e) => ({
    ...e,
    id: ids.get(e.id) ?? e.id,
    ...(e.parent ? { parent: ids.get(e.parent) ?? e.parent } : {}),
  }));
}

/**
 * A read as the model sees it, without the per-read element ids (own and parent's). `values`: also
 * compares what the elements hold, which a read that reused a password scan does not show.
 */
function sameView(a: ComputerElement[], b: ComputerElement[], values: boolean) {
  if (a.length !== b.length) return false;
  const strip = (list: ComputerElement[]) =>
    JSON.stringify(
      list.map(({ id: _id, parent: _parent, value, ...rest }) =>
        values ? { ...rest, value } : rest,
      ),
    );
  return strip(a) === strip(b);
}

/**
 * One window read end to end: driver tree, OS password-field marking, protocol mapping and the
 * facts snapshot later actions re-identify against. `ui_tree` and the pre-action element check
 * share it, so an action is verified against exactly the kind of read the model saw —
 * including the password-field marks, which a lighter read could not be trusted to authorize
 * input.
 */
export async function readWindow(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  limits: { maxNodes: number; maxDepth: number },
  filter?: string,
  options: { issued?: boolean; freshScan?: boolean } = {},
): Promise<{
  raw: Awaited<ReturnType<ComputerDriver["readTree"]>>;
  mapped: ReturnType<typeof toElements>;
  scanned: boolean;
  /** The password-field scan was reused, so every text value was withheld. */
  reused: boolean;
  /** How many values this read held back. */
  withheld: number;
}> {
  const readStarted = performance.now();
  const at = clock(ctx);
  // A filter searches past the response budget: the model filters precisely because what it
  // wants is not in the first few hundred nodes. B3 filtered a 400-row table for "R-0317" five
  // times at maxNodes up to 2000 and never reached row 317. The response stays bounded by
  // maxNodes; only matches (and their context) come back.
  const readNodes = filter ? Math.max(limits.maxNodes, FILTER_READ_NODES) : limits.maxNodes;
  let raw: Awaited<ReturnType<ComputerDriver["readTree"]>>;
  try {
    raw = await ctx.driver.readTree(
      window,
      {
        maxNodes: readNodes,
        maxDepth: limits.maxDepth,
        onDisplayRead: (value) => {
          call.displayRead = value;
        },
      },
      call.signal,
    );
  } catch (error) {
    // A reused window list can still name a window that closed since it was read; drop it so the
    // next resolution asks the OS instead of aiming at the same gone window.
    if (error instanceof ComputerError && error.code === "window_not_found")
      forgetWindows(ctx, window.pid);
    if (error instanceof ComputerError && error.detail === "window_tree_empty") {
      const calendar = await calendarOpen(ctx, call, window);
      if (calendar) throw new ComputerError("driver_error", calendar, error.diagnostic);
    }
    throw error;
  } finally {
    // A failed read can account for most of a batch's time.
    const timing = call.treeTiming;
    if (timing) {
      timing.readMs = (timing.readMs ?? 0) + (performance.now() - readStarted);
      timing.reads = (timing.reads ?? 0) + 1;
    }
  }
  if (ctx.calendarIn?.window === windowKey(window)) ctx.calendarIn = undefined;
  call.calendar = undefined;
  if (raw.displayRead) call.displayRead = raw.displayRead;
  const secureStarted = performance.now();
  // One identity pass for the whole read: the scan's certification and the facts the model's
  // tokens are later checked against must agree on what an element is.
  const identities = identitiesOf(raw.elements);
  const { scanned, uncertified, reused, withheld } = await markSecure(
    ctx,
    call,
    window,
    raw.elements,
    identities,
    raw.truncated,
    raw.requireFreshSecureScan || options.freshScan,
  );
  if (call.treeTiming)
    call.treeTiming.secureMs =
      (call.treeTiming.secureMs ?? 0) + (performance.now() - secureStarted);
  const mapStarted = performance.now();
  const mapped = toElements(raw.elements, {
    filter,
    maxNodes: limits.maxNodes,
    maxDepth: limits.maxDepth,
    identities,
    whole: scanned && (!raw.truncated || !!raw.whole),
  });
  if (call.treeTiming)
    call.treeTiming.mapMs = (call.treeTiming.mapMs ?? 0) + (performance.now() - mapStarted);
  for (const e of raw.elements)
    if (e.token && uncertified.has(e.index)) {
      const facts = mapped.facts.get(e.token);
      if (facts) facts.secureUnverified = true;
    }
  // Offline work-cost probe: filter caused 1600 driver nodes for a 400-node response.
  rememberElements(
    ctx,
    call,
    window,
    {
      facts: mapped.facts,
      view: viewOf(raw.elements),
      secureScanIncomplete: uncertified.size > 0,
      grantKey: call.grantKey,
      ...(filter ? {} : { at, ended: clock(ctx) }),
      // An action re-reads with these limits to verify its element: a token from deep in a
      // filtered read must still be inside that read.
      limits: { maxNodes: readNodes, maxDepth: limits.maxDepth },
    },
    options.issued === true,
  );
  if (!filter && at >= (ctx.steppedAt ?? 0))
    ctx.frames.showed(call.grantKey, window.pid, window.id, { facts: mapped.facts, limits, at });
  noteRead(ctx, call, window, {
    elements: raw.elements,
    facts: mapped.facts,
    // macOS marks every read as cut short, and says apart when this one was not.
    unbroken: !raw.truncated || raw.whole !== undefined,
    texts: raw.whole?.texts,
    // A reused or unfinished password scan says nothing about any field's value.
    withheld: !scanned,
  });
  return { raw, mapped, scanned, reused, withheld };
}

/**
 * How long a complete scan vouches for the text fields it saw. Forms are replaced in place — a
 * login page swaps its fields after submit, a single-page app swaps its whole view — so geometry
 * plus identity is evidence about *this* form only while it has not had time to be replaced. One
 * minute is longer than any action loop (a click is ~1 s) and shorter than a user's form filling;
 * after that input goes back to the OS focus check (fail closed).
 */
const CERTIFIED_TTL_MS = 60_000;

/** The state of a control: how far a scroll bar is, whether a row is open or a box ticked. */
const STATE = /^(?:[+-]?\d+(?:[.,]\d+)?\s*%?|true|false)$/i;

/**
 * How many texts a read holds back that its answer does not say anyway. A number or a tick on a
 * control that holds no text is not one, nor is a value that the element around it is named after:
 * Finder's rows show each file name as the cell's name and again as the field inside it.
 */
function withheldTexts(
  raw: RawElement[],
  identities: Map<number, ElementIdentity>,
  marks: Rect[],
): number {
  const byIndex = new Map(raw.map((e) => [e.index, e]));
  // What a password field holds counts whatever is around it, and names nothing.
  const secret = (e: RawElement) =>
    isSecureElement(e) || marks.some((mark) => !!e.frame && near(mark, e.frame));
  return raw.filter((e) => {
    const held = [e.value?.trim(), e.valueDescription?.trim()].filter((v): v is string => !!v);
    if (!held.length) return false;
    if (secret(e)) return true;
    if (!TEXT_ROLE.test(e.role) && held.every((v) => STATE.test(v))) return false;
    let at = e.parentIndex === undefined ? undefined : byIndex.get(e.parentIndex);
    for (let hops = 0; at && hops < 64; hops++) {
      if (secret(at)) return true;
      const name = identities.get(at.index)?.label?.trim();
      if (name && held.every((v) => v === name)) return false;
      at = at.parentIndex === undefined ? undefined : byIndex.get(at.parentIndex);
    }
    return true;
  }).length;
}

/**
 * Marks elements sitting exactly on an OS-reported password field (and their descendants), and
 * reports which text elements this read could not vouch for.
 *
 * Whether an input field is a password field is a property of the newest *complete* scan of that
 * window, not of this particular read. Element actions read the tree before acting, so
 * most reads reuse a scan from a second ago, and calling a reused scan "not scanned" refused
 * every background write on macOS.
 *
 * A text element is certified only when a complete scan covered **that element**: same identity
 * (role, ancestors, label, place among identical siblings) at the same place, within
 * `CERTIFIED_TTL_MS`. Geometry alone is not enough — the field at a position can be replaced by a
 * password field (submit, or a view swapped in place), and an identity-and-place match is what
 * tells the scan looked at this very element. A text field that appeared after that scan, sits
 * somewhere else, or a window we never got a complete scan for, stays uncertified and needs the OS
 * focus check.
 */
async function markSecure(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  raw: RawElement[],
  identities: Map<number, ElementIdentity>,
  partialTree: boolean,
  requireFresh = false,
): Promise<{
  scanned: boolean;
  uncertified: Set<number>;
  reused: boolean;
  withheld: number;
}> {
  // The OS walk costs ~10 ms per node; only pay it when there is a text input to protect.
  if (!ctx.driver.secureFrames || !raw.some((e) => TEXT_ROLE.test(e.role)))
    return { scanned: true, uncertified: new Set(), reused: false, withheld: 0 };
  ctx.secureScans ??= new Map();
  ctx.secureKnown ??= new Map();
  const scans = ctx.secureScans;
  const known = ctx.secureKnown;
  const key = windowKey(window);
  const previous = scans.get(key);
  const now = (ctx.now ?? Date.now)();
  // A scan belongs to the window named by pid + window id (the map key), under the same grant. Its
  // geometry is deliberately not compared: on macOS the window server reports a background app's
  // window as Stage Manager's side-strip thumbnail, which changes as windows come forward, and an
  // equality test on it discarded certifications that still held. A window that
  // really moved takes its elements with it, so the identity-and-place check below fails on the
  // frames alone — the stricter test stays, the misleading one goes.
  const sameGrant = (scan: { grantKey: string }) => scan.grantKey === call.grantKey;
  const cached =
    !requireFresh &&
    previous !== undefined &&
    // A complete small tree needs live values (e.g. Calculator's display). Do not reuse a
    // positive scan whose safe cache rule would suppress every value in that whole window.
    (!previous.complete || partialTree) &&
    sameGrant(previous) &&
    now - previous.at >= 0 &&
    now - previous.at < 10_000;
  const certifiedInputs: CertifiedInput[] = [];
  for (const e of raw) {
    if (!TEXT_ROLE.test(e.role) || !e.frame) continue;
    // No identity means no way to tell this field from a replacement later: not certified.
    const identity = identityKey(identities.get(e.index));
    if (identity !== undefined) certifiedInputs.push({ key: identity, frame: e.frame });
  }
  const result =
    cached && previous
      ? previous
      : await ctx.driver.secureFrames(
          window.pid,
          // The id lets the native scan find a window on another Space, which the app's
          // accessibility window list leaves out.
          { title: window.title, bounds: window.bounds, id: window.id },
          call.signal,
        );
  call.signal.throwIfAborted();
  if (!cached) {
    if (call.treeTiming && "timing" in result && result.timing) {
      const timing = call.treeTiming;
      timing.secureWindowMs = (timing.secureWindowMs ?? 0) + result.timing.windowMs;
      timing.secureAttributesMs = (timing.secureAttributesMs ?? 0) + result.timing.attributesMs;
      timing.secureQueueMs = (timing.secureQueueMs ?? 0) + result.timing.queueMs;
    }
    scans.delete(key);
    scans.set(key, {
      ...result,
      at: now,
      grantKey: call.grantKey,
      certified: certifiedInputs,
    });
    while (scans.size > 16) scans.delete(scans.keys().next().value as string);
  }
  const { frames, complete } = result;
  // The newest complete geometry outlives the cache: password fields do not disappear on a timer,
  // and forgetting them both unmarks them in the tree and withdraws the certification of every
  // plain text field in that window.
  if (complete)
    known.set(key, {
      grantKey: call.grantKey,
      frames,
      // A cached scan keeps the moment it ran: its certification must age from then, not from now.
      at: cached && previous ? previous.at : now,
      // A remembered scan keeps the fields it saw; the current read's list is the fallback for an
      // entry recorded before this field existed.
      certified: cached && previous ? (previous.certified ?? certifiedInputs) : certifiedInputs,
    });
  while (known.size > 16) known.delete(known.keys().next().value as string);
  const remembered = known.get(key);
  const trusted = remembered && sameGrant(remembered) ? remembered : undefined;
  // Values from a reused or partial scan cannot be shown: the geometry that suppressed them may
  // be older than the window's contents.
  let withheld = 0;
  if (cached || !complete) {
    // Counted while the values are still there.
    withheld = withheldTexts(raw, identities, [...frames, ...(trusted?.frames ?? [])]);
    for (const e of raw) {
      if (isSecureElement(e)) e.secure = true;
      e.value = undefined;
      e.valueDescription = undefined;
    }
  }
  const freshTrust =
    trusted !== undefined && now - trusted.at >= 0 && now - trusted.at < CERTIFIED_TTL_MS;
  // Password fields do not disappear on a timer, so the newest complete scan's geometry outlives
  // the scan cache — but only while it is fresh: geometry from a minute ago can describe a window
  // that has since moved.
  const marks = complete || !trusted || !freshTrust ? frames : [...frames, ...trusted.frames];
  const secure = new Set<number>();
  for (const e of raw) {
    const parentSecure = e.parentIndex !== undefined && secure.has(e.parentIndex);
    if (
      isSecureElement(e) ||
      parentSecure ||
      (e.frame && marks.some((f) => near(f, e.frame as Rect)))
    ) {
      secure.add(e.index);
      e.secure = true;
    }
  }
  const scannedNow = !cached && complete;
  // A scan that ran over this very tree covered all of its text inputs; a remembered one covers
  // only the elements it saw, in the place it saw them, and only while it is still fresh.
  const covered = (e: RawElement): boolean => {
    if (secure.has(e.index) || !e.frame) return false;
    if (scannedNow) return true;
    if (!freshTrust || !trusted) return false;
    const identity = identityKey(identities.get(e.index));
    return (
      identity !== undefined &&
      trusted.certified.some((c) => c.key === identity && near(c.frame, e.frame as Rect))
    );
  };
  const uncertified = new Set<number>();
  for (const e of raw) {
    if (!TEXT_ROLE.test(e.role) || secure.has(e.index)) continue;
    if (!covered(e)) uncertified.add(e.index);
  }
  // Uncensored text fields stay plain: `secure` comes only from a scan that saw a password field
  // there (or from the newest complete scan of the same element). Marking every user of a window
  // that was never scanned as a password field — an earlier fallback — made the model treat
  // each input box as a password box and reported `secure_field` for input refused for a wholly
  // different reason. The refusal itself is unchanged: `uncertified` becomes
  // `secureUnverified`, and input still needs the OS focus check, which reports
  // `secure_scan_incomplete` when it cannot be made.
  return { scanned: scannedNow, uncertified, reused: cached, withheld };
}

/**
 * A window the bench (or the person) opened a moment ago reads as empty and is listed off screen
 * while it animates in; the cached list then said "another Space or full screen", and the run
 * stopped on a "bring the window forward" card for a window that was in plain sight (B1, B5, B6
 * of a batch: 81–113 s each, until the task's budget ran out). Before that verdict stands, the
 * window list is asked again for up to 1.5 s; a window that is on screen now is read once more.
 */
async function readSettled(
  ctx: ServiceContext,
  call: Call,
  app: Awaited<ReturnType<typeof resolveApp>>,
  asked: string | undefined,
  window: WindowInfo,
  read: (window: WindowInfo) => ReturnType<typeof readWindow>,
): Promise<{ window: WindowInfo; read: Awaited<ReturnType<typeof readWindow>> }> {
  try {
    return { window, read: await read(window) };
  } catch (error) {
    if (
      !(error instanceof ComputerError) ||
      error.code !== "window_not_found" ||
      !/^window_(?:on_other_space|hidden)/.test(error.detail ?? "")
    )
      throw error;
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      call.signal.throwIfAborted();
      forgetWindows(ctx, app.pid);
      const fresh = await resolveWindow(ctx, call, app, asked ?? window.id).catch(() => undefined);
      if (fresh?.onScreen && fresh.onCurrentSpace && !fresh.minimized)
        return { window: fresh, read: await read(fresh) };
    }
    throw error;
  }
}

/**
 * How many of the texts a window only displays are news next to its elements. The text inside a
 * button or a cell of that name is the same thing to the person. Only the number leaves the host.
 */
function unlistedTexts(
  elements: RawElement[],
  texts: { text: string; parentIndex?: number }[],
  filter: string | undefined,
): number {
  const needle = filter?.toLowerCase();
  const byIndex = new Map(elements.map((e) => [e.index, e]));
  return texts.filter(({ text, parentIndex }) => {
    if (needle && !text.toLowerCase().includes(needle)) return false;
    const parts = text.split("\n");
    let at = parentIndex === undefined ? undefined : byIndex.get(parentIndex);
    for (let hops = 0; at && hops < 64; hops++) {
      const { label, value } = at;
      if (parts.every((part) => part === label || part === value)) return false;
      at = at.parentIndex === undefined ? undefined : byIndex.get(at.parentIndex);
    }
    return true;
  }).length;
}

export async function uiTree(ctx: ServiceContext, call: Call, p: P<"host.computer.uiTree">) {
  const app = await resolveApp(ctx, call, p.app);
  const resolved = await resolveWindow(ctx, call, app, p.window, p.onlyWindow);
  noteLooking(ctx, call, resolved);
  // Keep the read budget explicit; Intel Notes phase timings still require host validation.
  let maxNodes = p.maxNodes ?? DEFAULT_TREE_LIMITS.maxNodes;
  // Small SwiftUI windows can put their display behind >12 structural containers.
  // Depth is not a work-size estimate: the node budget still bounds the whole read.
  const maxDepth = p.depth ?? DEFAULT_TREE_LIMITS.maxDepth;
  // These are the tokens the model will act on; internal reads must not evict them.
  // A read the model asked for scans for password fields afresh, as a complete tree always did: a
  // reused scan withholds every text value, and on a page past the node limit every read within
  // ten seconds of the last one came back without values. The model then saw "计数 0" become no
  // value at all, re-read with a filter that matched nothing, and spent a screenshot turn to
  // learn the counter said 3. A fresh scan costs 0.2-0.4 s; a model turn costs seconds.
  const mayWiden =
    p.maxNodes === undefined && !p.filter && ctx.driver.platform === "darwin" && !p.depth;
  const first = await readSettled(ctx, call, app, p.window, resolved, async (target) => {
    const read = () =>
      readWindow(ctx, call, target, { maxNodes, maxDepth }, p.filter, {
        issued: !p.settle && !p.keepIds,
        // Without a rest to wait for, this read is the answer: one that hides the values would
        // only be taken once more.
        freshScan: !p.settle || (ONE_READ && !p.settle.budgetMs),
      });
    const at = windowKey(target);
    if (mayWiden && ctx.wide?.has(at)) maxNodes = WIDE_NODES;
    const started = performance.now();
    const seen = await read();
    if (
      !mayWiden ||
      maxNodes >= WIDE_NODES ||
      seen.raw.truncation?.reason !== "node_limit" ||
      performance.now() - started > WIDE_AFTER_MS ||
      seen.raw.elements.some((e) => WEB.test(e.role))
    )
      return seen;
    call.signal.throwIfAborted();
    maxNodes = WIDE_NODES;
    ctx.wide = new Set([...(ctx.wide ?? []), at].slice(-50));
    return read();
  });
  const window = first.window;
  let { raw, mapped, scanned, reused, withheld } = first.read;
  let settled: { stable: boolean; reads: number; ms: number } | undefined;
  if (p.settle) {
    // After an action the app may still be redrawing (a page loading, a list refilling). Two
    // equal reads in a row are taken as settled; the budget bounds the wait. Measured on Safari
    // and TextEdit: most actions are settled at the first read, script-driven changes land
    // 250-700 ms later and a page navigation about 1.1 s later. The reads in between are not
    // issued, so they do not push the model's own tokens out of the ledger.
    const started = performance.now();
    let reads = 1;
    let stable = false;
    let valuesMoved = false;
    const { intervalMs } = p.settle;
    const pause = ONE_READ ? Math.max(REST_MS, intervalMs) : intervalMs;
    while (performance.now() - started < p.settle.budgetMs) {
      await new Promise((resolve) => setTimeout(resolve, pause));
      call.signal.throwIfAborted();
      // Scanned afresh, so that the read that finds the window at rest is also the answer.
      const next = await readWindow(ctx, call, window, { maxNodes, maxDepth }, p.filter, {
        freshScan: ONE_READ,
      });
      reads++;
      stable = sameView(mapped.elements, next.mapped.elements, !ONE_READ);
      // Values that still change get one more look, and no more: a clock or a player never rests.
      if (
        ONE_READ &&
        stable &&
        !valuesMoved &&
        !reused &&
        !next.reused &&
        !sameView(mapped.elements, next.mapped.elements, true)
      ) {
        valuesMoved = true;
        stable = false;
      }
      ({ raw, mapped, scanned, reused, withheld } = next);
      if (stable) break;
    }
    // A first read that used up the time may have reused a scan, but the read the model gets is the
    // step's readback: it has to show the values that changed (a counter, a result field), or the
    // step looks like it did nothing and the model checks again by hand.
    if (reused) {
      call.signal.throwIfAborted();
      ({ raw, mapped, scanned, reused, withheld } = await readWindow(
        ctx,
        call,
        window,
        { maxNodes, maxDepth },
        p.filter,
        {
          freshScan: true,
        },
      ));
      reads++;
    }
    settled = { stable, reads, ms: Math.round(performance.now() - started) };
  }
  noteLooking(ctx, call, window, raw);
  // What the model now knows each text field holds; a write over anything else is refused.
  if (!reused)
    noteShown(
      ctx,
      call,
      window,
      mapped.facts,
      mapped.elements.map((e) => e.id),
    );
  if (call.displayRead) {
    const displayIds = new Set(raw.displayElementIndexes?.map((index) => `#${index}`));
    call.displayRead.visible = mapped.elements.filter(
      (element) => displayIds.has(element.id) && element.value !== undefined,
    ).length;
    call.displayRead.visibility = !call.displayRead.found
      ? "no_values"
      : !scanned
        ? "secure_scan_incomplete"
        : call.displayRead.visible
          ? "visible"
          : "filtered_or_hidden";
  }
  const naming = await openNameField(ctx, call, window, raw.elements, p.naming === true);
  const typing = p.naming === true && (!!naming || (await textHasKeyboard(ctx, call, window)));
  // What cannot be looked at is left out; the read itself stands.
  const dialogs = await appDialogs(ctx, call, app, window, raw).catch(() => []);
  call.signal.throwIfAborted();
  const others = p.window ? [] : await otherWindows(ctx, call, app, window);
  const newWindow = p.newWindow
    ? await openedWindow(ctx, call, app, window, dialogs).catch(() => undefined)
    : undefined;
  call.signal.throwIfAborted();
  const listed =
    settled || p.keepIds
      ? keepIssuedIds(ctx, call, window, mapped.elements, p.keepIds === true)
      : mapped.elements;
  // By place in the list: a settled read answers with ids the model already holds.
  const theirs = changedByPerson(ctx, call, window, mapped.facts);
  const elements = listed.map((e, i) => {
    const whose = theirs.get(mapped.elements[i]?.id ?? "");
    if (!whose) return e;
    return whose === "person"
      ? { ...e, changedByPerson: true as const }
      : { ...e, changeUnexplained: true as const };
  });
  const personFields = elements
    .filter((e) => "changedByPerson" in e)
    .map((e) => e.id)
    .slice(0, 50);
  // Only a read whose values are shown says what a field holds.
  const own = scanned || reused ? writtenByBot(ctx, call, window, mapped.facts) : new Set<string>();
  const botFields = elements
    .filter((_e, i) => own.has(mapped.elements[i]?.id ?? ""))
    .map((e) => e.id);
  // Matches alone, or the first part, look like all there is.
  const partly = !!p.filter || (raw.truncated && !raw.whole) || mapped.truncated;
  const uncovered = partly ? coverageOf(raw.elements, identitiesOf(raw.elements)) : undefined;
  const ends = scrollEnds(raw.elements);
  // A page that still loads, or has a control for more, goes on after its end.
  const goesOn = () =>
    raw.busy || !!uncovered || !!coverageOf(raw.elements, identitiesOf(raw.elements));
  if (ends?.end && goesOn()) delete ends.end;
  const scrolled = p.settle
    ? scrolledPart(
        ctx,
        call,
        window,
        viewOf(raw.elements),
        settled?.stable === true && (!raw.truncated || !!raw.whole),
        goesOn,
      )
    : undefined;
  const result = {
    ok: true,
    window: {
      id: window.id,
      title: window.title.slice(0, 500),
      ...(raw.document ? { document: raw.document } : {}),
    },
    ...(others.length ? { otherWindows: others } : {}),
    ...(dialogs.length ? { dialogs } : {}),
    ...(newWindow ? { newWindow } : {}),
    elements,
    ...(personFields.length ? { personFields } : {}),
    ...(botFields.length ? { botFields: botFields.slice(0, 200) } : {}),
    truncated: raw.truncated || mapped.truncated,
    ...(raw.busy ? { busy: true as const } : {}),
    ...(settled ? { settled } : {}),
    ...(naming ? { naming } : {}),
    ...(typing ? { typing: true as const } : {}),
    ...(raw.truncated || mapped.truncated
      ? {
          truncation: raw.truncation ?? {
            reason:
              raw.elements.length >= maxNodes
                ? ("node_limit" as const)
                : raw.elements.some((e) => e.depth >= maxDepth)
                  ? ("depth_limit" as const)
                  : ("driver" as const),
            depthReached: raw.elements.reduce((depth, e) => Math.max(depth, e.depth), 0),
            // Native partial trees do not expose an exact count; never invent one.
            remainingNodes: raw.truncated ? null : mapped.omitted,
          },
        }
      : {}),
    // Without a budget nothing was compared, which says nothing about rest.
    ...(raw.whole && !mapped.truncated && (!p.settle?.budgetMs || settled?.stable)
      ? {
          whole: {
            // A text held back by the password rule is one nobody can call absent, whatever the filter.
            unlisted: unlistedTexts(raw.elements, raw.whole.texts, p.filter) + withheld,
            ...(withheld ? { withheld } : {}),
          },
        }
      : {}),
    ...(uncovered ? { uncovered } : {}),
    ...(ends?.start || ends?.end ? { ends } : {}),
    ...(scrolled ? { scrolled } : {}),
  } satisfies R<"host.computer.uiTree">;
  // Measure the bounded DTO encoding cost, not IPC/network latency or any UI text in logs.
  const serializeStarted = performance.now();
  JSON.stringify(result);
  if (call.treeTiming)
    call.treeTiming.serializeMs =
      (call.treeTiming.serializeMs ?? 0) + (performance.now() - serializeStarted);
  return result;
}
