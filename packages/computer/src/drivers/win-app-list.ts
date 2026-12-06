import type { AppInfo as CuaAppInfo } from "@trycua/cua-driver";
import { ComputerError } from "../core/errors.ts";

/*
 * One shared Cua app list for the Windows driver. Cua's Windows list_apps also enumerates every
 * installed app (Start-menu shortcuts and the package store); the first enumeration after start
 * took over 30 s on a test machine, and each caller (the grant check's installed list, then its
 * name lookup, then list_apps) started its own while the previous one was still running. Callers
 * now wait on the read already in flight, and installed-app questions (names, launch paths) take
 * a recent list instead of enumerating again.
 *
 * The read never takes a caller's signal: it is shared, so one caller giving up must not cancel
 * it for the others (Cua bounds it with its own timeout).
 */

// Installed apps change only when something is installed or removed.
const INSTALLED_FRESH_MS = 60_000;
// Older than this, an installed-app question waits for a new list instead of using the old one.
const INSTALLED_STALE_MS = 10 * 60_000;

function waitFor<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(new ComputerError("cancelled", "list_apps"));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new ComputerError("cancelled", "list_apps"));
    signal.addEventListener("abort", abort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

export function createWindowsAppList(read: () => Promise<CuaAppInfo[]>) {
  let last: { at: number; apps: CuaAppInfo[] } | undefined;
  let pending: Promise<CuaAppInfo[]> | undefined;
  const refresh = (): Promise<CuaAppInfo[]> => {
    if (pending) return pending;
    const started = read().then((apps) => {
      last = { at: Date.now(), apps };
      return apps;
    });
    pending = started;
    const clear = () => {
      if (pending === started) pending = undefined;
    };
    started.then(clear, clear);
    return started;
  };
  const inBackground = () => {
    refresh().catch(() => {
      // A failed background refresh keeps the previous list; the next question tries again.
    });
  };
  return {
    /** Running apps: a list being read right now answers this call as well. */
    current(signal?: AbortSignal): Promise<CuaAppInfo[]> {
      return waitFor(refresh(), signal);
    },
    /** Installed apps: a recent list answers at once; an older one is refreshed behind it. */
    installed(signal?: AbortSignal): Promise<CuaAppInfo[]> {
      const age = last ? Date.now() - last.at : Number.POSITIVE_INFINITY;
      if (last && age < INSTALLED_FRESH_MS) return Promise.resolve(last.apps);
      if (last && age < INSTALLED_STALE_MS) {
        inBackground();
        return Promise.resolve(last.apps);
      }
      return waitFor(refresh(), signal);
    },
    /** Starts the first enumeration early, so the first grant check does not wait for all of it. */
    warm() {
      if (!last) inBackground();
    },
  };
}
