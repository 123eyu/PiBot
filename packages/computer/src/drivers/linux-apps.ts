import type { AppInfo as CuaAppInfo } from "@trycua/cua-driver";
import type { AppInfo, InstalledApp } from "../core/types.ts";

/**
 * Cua's Linux list mixes two kinds of rows: installed desktop entries (their .desktop id in
 * `bundleId`, the Exec command in `launchPath`, and the process when it recognised one) and one row
 * per other process, with the kernel's 15-character process name and nothing else. Kernel threads are among them, and a
 * name such as `kworker/R-rcu_gp` is no valid app ID, which used to lose the whole list.
 */
type Row = Pick<CuaAppInfo, "name" | "pid" | "running" | "active" | "bundleId" | "launchPath">;

/** Length of a Linux process name (TASK_COMM_LEN without its terminator). */
const PROCESS_NAME_MAX = 15;
/** Programs that run other programs: their process says nothing about which app it is. */
const LAUNCHERS =
  /^(?:env|sh|bash|dash|perl|ruby|java|gjs|node|electron|flatpak|snap|python[\d.]*)$/;

const desktopId = (row: Row) => row.bundleId?.replace(/\.desktop$/, "") || undefined;
/** Same limits as the protocol's app ID: no path separators, no control characters. */
const validId = (id: string) => /^[^/\\\p{Cc}]{1,255}$/u.test(id) && id.trim() === id;

/** The program an Exec command starts: `env A=b /usr/bin/foo --new` is `foo`. */
function programOf(command: string | undefined) {
  const word = command
    ?.trim()
    .split(/\s+/)
    .find((part, index) => !(index === 0 && /(?:^|\/)env$/.test(part)) && !/^\w+=/.test(part));
  const program = word?.replace(/^"|"$/g, "").split("/").pop();
  return program && !LAUNCHERS.test(program) ? program.slice(0, PROCESS_NAME_MAX) : undefined;
}

export function linuxInstalledApps(rows: readonly Row[]): InstalledApp[] {
  const apps = new Map<string, InstalledApp>();
  for (const row of rows) {
    const id = desktopId(row);
    if (!id || !validId(id) || apps.has(id.toLowerCase())) continue;
    apps.set(id.toLowerCase(), { id, name: row.name || id });
  }
  return [...apps.values()];
}

/**
 * Running apps: processes of an installed app, and any other process that has a window (a program
 * started from a folder has no desktop entry). Background services stay out.
 */
export function linuxRunningApps(rows: readonly Row[], windowPids: ReadonlySet<number>): AppInfo[] {
  const byProgram = new Map<string, { id: string; name: string } | null>();
  for (const row of rows) {
    const id = desktopId(row);
    const program = programOf(row.launchPath ?? undefined);
    if (!id || !validId(id) || !program) continue;
    // Two entries starting one program (a settings page of the same app) cannot be told apart.
    byProgram.set(program, byProgram.has(program) ? null : { id, name: row.name || id });
  }
  const running = rows.flatMap((row): AppInfo[] => {
    if (!row.running || row.pid <= 0) return [];
    const own = desktopId(row);
    if (own && validId(own))
      return [{ id: own, name: row.name || own, pid: row.pid, active: row.active }];
    const app = byProgram.get(row.name.slice(0, PROCESS_NAME_MAX));
    if (app) return [{ ...app, pid: row.pid, active: row.active }];
    if (!windowPids.has(row.pid) || !validId(row.name)) return [];
    return [{ id: row.name, name: row.name, pid: row.pid, active: row.active }];
  });
  // A browser runs a dozen helpers under its own entry: where one process of an app has the
  // windows, those without are no other instance of it.
  const shown = new Set(running.filter((app) => windowPids.has(app.pid)).map((app) => app.id));
  return running.filter((app) => windowPids.has(app.pid) || !shown.has(app.id));
}
