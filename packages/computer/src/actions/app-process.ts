import {
  AMBIGUOUS,
  type Call,
  type LastProcess,
  namesApp,
  pickWindow,
  resolveApp,
  runningApps,
  type ServiceContext,
  siblingsOf,
  usableWindows,
  windowsOfAll,
} from "../core/context.ts";
import { ComputerError } from "../core/errors.ts";
import type { AppInfo, WindowInfo } from "../core/types.ts";
import { earlierWindow } from "./earlier-ids.ts";

/** What a call says about where it is for. */
interface Named {
  app: string;
  window?: string | undefined;
  elementId?: string | undefined;
  screenshotId?: string | undefined;
  /** A batch is for the window of its first element. */
  actions?: readonly { elementId?: string | undefined }[] | undefined;
  /** With time to come to rest: the look that follows a step by itself. */
  settle?: { budgetMs: number } | undefined;
}

const keyOf = (call: Call, app: AppInfo) => `${call.scope.runId}\u0000${app.id.toLowerCase()}`;

/**
 * Some programs start a process for every document. All of them are the same app for the person and
 * for the grant, but each has only its own windows, and whichever came first used to answer for
 * all: asked for document B, a call read or changed document A. So the process is found first, by
 * what the call names (an element, a picture, a window), else by where this run looked last.
 * `acts`: input is sent, which never goes to a process that was guessed.
 */
export async function aimProcess(ctx: ServiceContext, call: Call, p: Named, acts: boolean) {
  call.app = p.app;
  const app = await resolveApp(ctx, call, p.app);
  const all = [app, ...(await siblingsOf(ctx, call, app))];
  const last = ctx.processes?.get(keyOf(call, app));
  const of = processOfThing(ctx, call, p, all, last);
  let found: Found = {};
  if (p.window === undefined) {
    found.pid = of ?? (await processWithoutName(ctx, call, p, all, last, acts));
    if (found.pid === undefined && last?.several) found.missed = true;
  } else {
    // The step before gave the window another title: the look that follows by itself, and a step
    // on something read from or seen in that very window, still mean it.
    const once = last?.named?.name === p.window ? last?.named?.id : undefined;
    const follows =
      !!last && !!once && (!!p.settle?.budgetMs || isFrom(ctx, call, p, last.pid, once));
    const before = follows ? once : undefined;
    found = await windowNamed(ctx, call, p.window, all, of, before);
    // The name is that of one process's window, the element another's: refused where it is used.
    if (of !== undefined && found.pid !== of) found.missed = true;
    if (before !== undefined && found.window?.id === before)
      call.renamed = { name: p.window, id: before };
  }
  call.pid = of ?? found.pid ?? app.pid;
  // A look taken for the caller's own checks does not move the run to another window, nor does a
  // name nothing answered to: the next keys would go to a window that was never meant.
  if (last && ((p.settle && !p.settle.budgetMs) || found.missed)) return;
  ctx.processes ??= new Map();
  ctx.processes.set(keyOf(call, app), {
    pid: call.pid,
    several: all.length > 1,
    named:
      p.window !== undefined && found.window ? { name: p.window, id: found.window.id } : undefined,
  });
  while (ctx.processes.size > 64) ctx.processes.delete(ctx.processes.keys().next().value as string);
}

/** `missed`: no window answered to what the call says. */
interface Found {
  pid?: number | undefined;
  window?: WindowInfo;
  missed?: true;
}

/** Whether a read of that window gave out the element. */
const issuedIn = (ctx: ServiceContext, call: Call, pid: number, window: string, id: string) => {
  const read = ctx.elements.get(`${pid}:${window}`);
  return (
    !!read?.facts.has(id) ||
    !!read?.issued?.has(id) ||
    earlierWindow(ctx, call, `${pid}:`, id) === window
  );
};

/** Whether the step is for an element of that window or a place on a picture of it. */
function isFrom(ctx: ServiceContext, call: Call, p: Named, pid: number, window: string) {
  if (p.screenshotId) return ctx.frames.get(p.screenshotId, call.grantKey)?.windowId === window;
  const id = p.elementId ?? p.actions?.[0]?.elementId;
  return id !== undefined && issuedIn(ctx, call, pid, window, id);
}

/** Something was opened: where this run looked last says nothing about where that is. */
export function forgetProcess(ctx: ServiceContext, call: Call) {
  for (const key of [...(ctx.processes?.keys() ?? [])])
    if (key.startsWith(`${call.scope.runId}\u0000`)) ctx.processes?.delete(key);
}

/** The process whose window the picture shows, or whose read gave out the element. */
function processOfThing(
  ctx: ServiceContext,
  call: Call,
  p: Named,
  all: AppInfo[],
  last: LastProcess | undefined,
) {
  // The one that is left of several still has to be the one the element or picture is from.
  if (all.length < 2 && !last?.several) return undefined;
  if (p.screenshotId) {
    const frame = ctx.frames.get(p.screenshotId, call.grantKey);
    const pid = frame?.kind === "display" ? frame.aimed?.pid : frame?.pid;
    return all.find((a) => a.pid === pid)?.pid;
  }
  const id = p.elementId ?? p.actions?.[0]?.elementId;
  if (id === undefined) return undefined;
  const owners = all.filter(
    ({ pid }) =>
      [...ctx.elements].some(
        ([key, read]) =>
          key.startsWith(`${pid}:`) && (read.facts.has(id) || !!read.issued?.has(id)),
      ) || earlierWindow(ctx, call, `${pid}:`, id) !== undefined,
  );
  return owners.length === 1 ? owners[0]?.pid : undefined;
}

/** The window of that id or name, and the process it is in. */
async function windowNamed(
  ctx: ServiceContext,
  call: Call,
  name: string,
  known: AppInfo[],
  /** The process is known from something else the call names. */
  of: number | undefined,
  /** Had the name when the step before this look began. */
  before: string | undefined,
): Promise<Found> {
  // An id can be one of a helper or a panel, which the choices leave out.
  const every = async (apps: AppInfo[], fresh: boolean) =>
    (await Promise.all(apps.map((a) => usableWindows(ctx, call, a, fresh)))).flat();
  let apps = known;
  let windows = await every(apps, false);
  let found = pickWindow(windows, name);
  const [only] = known;
  if (!found && only && known.length < 2 && namesApp(call, only, name)) return { pid: only.pid };
  if (!found) {
    // The process or its window may have come up since the lists were read.
    await runningApps(ctx, call.signal, true);
    const first = await resolveApp(ctx, call, call.app ?? "");
    apps = [first, ...(await siblingsOf(ctx, call, first))];
    windows = await every(apps, true);
    found = pickWindow(windows, name) ?? windows.find((w) => w.id === before);
  }
  if (found && found !== AMBIGUOUS) return { pid: found.pid, window: found };
  // The windows of one process are judged where the window itself is looked for.
  if (of !== undefined || processes(windows) < 2)
    return { pid: of ?? windows[0]?.pid, missed: true };
  throw refusal(
    found ? "window_name_matches_several_windows_use_window_id" : "no_such_window",
    await windowsOfAll(ctx, call, apps),
  );
}

/** Nothing in the call says which: where this run looked last, or for a look what is in front. */
async function processWithoutName(
  ctx: ServiceContext,
  call: Call,
  p: Named,
  all: AppInfo[],
  last: LastProcess | undefined,
  acts: boolean,
) {
  if (all.length < 2 && (!last?.several || last.pid === all[0]?.pid)) return undefined;
  const windows = await windowsOfAll(ctx, call, all);
  const there = windows.filter((w) => w.pid === last?.pid);
  // Only a look that was asked for may turn to another window; one taken around a step sees the
  // one the step is for, minimised or not.
  if (acts || p.settle ? there.length : there.some((w) => !w.minimized)) return last?.pid;
  // A point on a picture of the display is checked against the window under it.
  if (acts && !p.screenshotId && windows.length && (last?.several || processes(windows) > 1))
    throw refusal(last ? "no_such_window" : "command_window_unclear", windows);
  const active = all.find((a) => a.active && windows.some((w) => w.pid === a.pid));
  const best = active ? undefined : pickWindow(windows, undefined);
  return active?.pid ?? (best && best !== AMBIGUOUS ? best.pid : undefined);
}

const processes = (windows: WindowInfo[]) => new Set(windows.map((w) => w.pid)).size;

const refusal = (detail: string, windows: WindowInfo[]) =>
  new ComputerError(
    "window_not_found",
    detail,
    undefined,
    undefined,
    {
      windows: windows
        .slice(0, 20)
        .map((w) => ({ id: w.id.slice(0, 200), title: w.title.slice(0, 200) })),
    },
    { delivered: "no", retry: "safe" },
  );
