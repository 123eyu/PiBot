import { attachedTo } from "../core/attached.ts";
import {
  type Call,
  pickWindow,
  resolveWindow,
  type ServiceContext,
  usableWindows,
  withoutHelpers,
} from "../core/context.ts";
import { ComputerError } from "../core/errors.ts";
import type { AppInfo, CommandCheck, WindowInfo } from "../core/types.ts";
import { normalizedKeys } from "../guard/foreground.ts";

/**
 * Shortcuts and menu items go to an app, which hands them to its own main or key window. With two
 * documents open, "save", "close" or "delete" reaches whichever that is, whatever window the call
 * had in mind. So the window is settled here, checked by the driver right before sending, and named
 * in the answer.
 */
interface LastIn {
  /** Windows this run acted in, the latest last. */
  acted: string[];
  /** The app's windows when it last acted: a later one was opened since. */
  known?: Promise<WindowInfo[]>;
  /** `known` was read in the step itself. Otherwise the person may have opened the later one. */
  exact?: boolean;
  looked?: string;
  /** The app's windows when it last looked. */
  shown?: Promise<WindowInfo[]>;
  /** The step that read the list anew. */
  fresh?: Call;
  /** Lists of this run, for what a window was called that is closed or has another name now. */
  lists?: Set<Promise<WindowInfo[]>>;
  /** The command not sent yet: its window, for the step that brings it forward, and the one before. */
  pending?: { window: string; previous: string | undefined };
}

const lastIn = (ctx: ServiceContext, call: Call, pid: number): LastIn => {
  ctx.lastIn ??= new Map();
  const key = `${call.scope.runId}\u0000${pid}`;
  const last = (ctx.lastIn.get(key) as LastIn | undefined) ?? { acted: [] };
  ctx.lastIn.delete(key);
  ctx.lastIn.set(key, last);
  while (ctx.lastIn.size > 32) ctx.lastIn.delete(ctx.lastIn.keys().next().value as string);
  return last;
};

const LISTS = 32;
/** The list as it is kept now, remembered for the names in it. */
function listNow(ctx: ServiceContext, last: LastIn, pid: number) {
  const list = ctx.windows?.get(pid)?.list;
  if (!list) return undefined;
  last.lists ??= new Set();
  last.lists.delete(list);
  last.lists.add(list);
  for (const old of last.lists) {
    if (last.lists.size <= LISTS) break;
    last.lists.delete(old);
  }
  return list;
}

export function noteActedIn(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const last = lastIn(ctx, call, window.pid);
  last.acted = [...last.acted.filter((id) => id !== window.id), window.id].slice(-16);
  last.known = listNow(ctx, last, window.pid);
  last.exact = last.fresh === call;
}

export function noteLookedAt(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const last = lastIn(ctx, call, window.pid);
  last.looked = window.id;
  last.shown = listNow(ctx, last, window.pid);
}

/** The window a command that needs the foreground was refused for. */
export const meantWindow = (ctx: ServiceContext, call: Call, pid: number) =>
  lastIn(ctx, call, pid).pending?.window;

export const forgetMeant = (ctx: ServiceContext, call: Call, pid: number) => {
  lastIn(ctx, call, pid).pending = undefined;
};

/** These open something or concern the whole app, so no document of the person's can be hit. */
const OF_THE_APP = /^(?:n|o|q|h|,|comma)$/;
const isOfTheApp = (combo: readonly string[] | undefined) => {
  const keys = normalizedKeys(combo ?? []);
  return (
    keys.length === 2 && /^(?:cmd|ctrl)$/.test(keys[0] ?? "") && OF_THE_APP.test(keys[1] ?? "")
  );
};

export interface CommandTarget {
  window: WindowInfo;
  /** Set when the app has several windows: the driver then has to check, and the answer names it. */
  check?: CommandCheck;
  /** What the answer says about the window that took the command. */
  took():
    | { id: string; title: string; other?: true; now?: { id: string; title: string } }
    | undefined;
}

/**
 * The window under a panel. A save panel is a window in the list too, but the app's commands go to
 * the panel through the window it hangs on, and the driver checks that one. Only by structure and
 * within one process. A panel on a window this run has not been in is somebody else's.
 */
async function underPanel(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  chosen: WindowInfo,
  ours: (id: string) => boolean,
): Promise<WindowInfo | undefined> {
  if (!ctx.driver.sheetHosts) return chosen;
  const under = await resolveWindow(ctx, call, app, chosen.id).catch((error: unknown) => {
    if (error instanceof ComputerError && error.code === "window_not_found") return chosen;
    throw error;
  });
  if (under.id === chosen.id || under.pid !== chosen.pid) return chosen;
  return ours(under.id) ? under : undefined;
}

/** A window of its own to the person, not a tooltip or another helper of the app. */
const isPlain = (w: WindowInfo) =>
  w.onScreen &&
  w.onCurrentSpace !== false &&
  w.title.trim() !== "" &&
  w.bounds.width >= 120 &&
  w.bounds.height >= 80;

/**
 * The window a command names. When the name was that of another window, or is an id, the window
 * it means is closed, and the one left may be the person's.
 */
async function namedWindow(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  last: LastIn,
  all: WindowInfo[],
  named: string,
): Promise<WindowInfo> {
  if (pickWindow(all, named, false)) return resolveWindow(ctx, call, app, named);
  const needle = named.toLowerCase();
  const lists = await Promise.all([...(last.lists ?? [])].map((list) => list.catch(() => [])));
  const once = new Set(
    lists
      .flat()
      .filter((w) => w.id === named || w.title.toLowerCase().includes(needle))
      .map((w) => w.id),
  );
  const [only, another] = all.filter((w) => once.has(w.id));
  // It has another title now, as after its document was saved.
  if (only && !another) return resolveWindow(ctx, call, app, only.id);
  if (once.size || /^\d+$/.test(named))
    throw new ComputerError(
      "window_not_found",
      only ? "command_window_unclear" : "command_window_named_closed",
      undefined,
      undefined,
      { windows: all.slice(0, 20).map(label) },
      { delivered: "no", retry: "safe" },
    );
  return resolveWindow(ctx, call, app, named);
}

/**
 * The one window that came up since the last step in this app and is neither the one read nor a
 * message or panel. Undefined with several: which of them the step opened is a guess.
 */
export async function openedWindow(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  read: WindowInfo,
  dialogs: readonly { window?: string }[],
) {
  const known = await lastIn(ctx, call, app.pid).known?.catch(() => []);
  if (!known?.length) return undefined;
  const before = new Set(known.map((w) => w.id));
  const all = await usableWindows(ctx, call, app);
  let newer = all.filter(
    (w) =>
      !before.has(w.id) &&
      w.id !== read.id &&
      w.pid === read.pid &&
      isPlain(w) &&
      !dialogs.some((d) => d.window === w.id),
  );
  if (newer.length && ctx.driver.sheetHosts) {
    const hosts = await ctx.driver.sheetHosts(app.pid, call.signal).catch(() => []);
    call.signal.throwIfAborted();
    const on = attachedTo(all, hosts);
    newer = newer.filter((w) => !on.has(w.id));
  }
  const [one, another] = newer;
  return one && !another ? { id: one.id.slice(0, 64), title: one.title.slice(0, 200) } : undefined;
}

/**
 * The window a command is for: the one named, else one opened since the last step, else the one last
 * acted in or read. When these differ, none was, it is closed, or a window came up that no step of
 * ours is known to have opened, what is there may be the person's: then the call has to name it.
 */
export async function commandWindow(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  named: string | undefined,
  combo?: readonly string[],
  /** `named` comes from an element, which can be in a small list that is a window of its own. */
  byElement = false,
): Promise<CommandTarget> {
  const last = lastIn(ctx, call, app.pid);
  // A list read moments ago can lack the window a command would now reach.
  const every = await usableWindows(ctx, call, app, true);
  const all = byElement ? every : withoutHelpers(every);
  last.fresh = call;
  const open = (id: string | undefined) => all.find((w) => w.id === id);
  // A helper is nobody's document: naming it says no more than naming none.
  const asked = every.some((w) => w.id === named) && !open(named) ? undefined : named;
  const previous = last.acted.map(open).findLast((w) => w !== undefined);
  let window: WindowInfo;
  if (asked !== undefined) window = await namedWindow(ctx, call, app, last, all, asked);
  else {
    const ours = (id: string) => last.acted.includes(id) || last.looked === id;
    const then = last.known ?? last.shown;
    const known = then && new Set((await then.catch(() => [])).map((w) => w.id));
    const sure = !!last.known && !!last.exact;
    const newer = known?.size ? all.filter((w) => !known.has(w.id) && (sure || isPlain(w))) : [];
    const latest = newer.length ? pickWindow(newer, undefined) : undefined;
    let opened = typeof latest === "object" ? latest : undefined;
    let stranger = false;
    if (opened && !sure) {
      // A panel on a window of this run belongs to it, whoever let it come up.
      const under = await underPanel(ctx, call, app, opened, ours);
      stranger = !under || under.id === opened.id;
      if (stranger) opened = undefined;
    }
    const meant = opened ?? previous;
    const seen = open(last.looked);
    // One was edited and another read since; or none was ever looked at: which is meant is a guess.
    const unclear =
      all.length > 1 && (stranger || (!opened && (meant ? !!seen && seen.id !== meant.id : !seen)));
    const gone = !meant && last.acted.length > 0 && all.length > 0;
    const chosen = meant ?? seen;
    const under = chosen && (await underPanel(ctx, call, app, chosen, ours));
    const theirs = !!chosen && !under;
    if ((gone || unclear || theirs) && !isOfTheApp(combo))
      throw new ComputerError(
        "window_not_found",
        gone ? "command_window_closed" : "command_window_unclear",
        undefined,
        undefined,
        { windows: all.slice(0, 20).map(label) },
        { delivered: "no", retry: "safe" },
      );
    window = under ?? chosen ?? (await resolveWindow(ctx, call, app, undefined));
  }
  // The same command once more, now in the foreground: its first try counts as no step.
  const before = last.pending?.window === window.id ? last.pending.previous : previous?.id;
  last.pending = { window: window.id, previous: before };
  const sent = () => {
    last.pending = undefined;
  };
  if (every.length < 2)
    return {
      window,
      took: () => {
        sent();
        return undefined;
      },
    };
  let now: WindowInfo | undefined;
  return {
    window,
    check: {
      among: every,
      after: (main) => {
        now = main;
      },
    },
    took: () => {
      sent();
      return {
        ...label(window),
        ...(before && before !== window.id ? { other: true as const } : {}),
        ...(now && now.id !== window.id ? { now: label(now) } : {}),
      };
    },
  };
}

const label = (w: WindowInfo) => ({ id: w.id.slice(0, 200), title: w.title.slice(0, 200) });
