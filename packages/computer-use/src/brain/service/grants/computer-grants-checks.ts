import type { ComputerRunContext } from "@pibot/brain/kit";
import { type ComputerApp, RpcError, sameAppId } from "@pibot/computer-use-contract/full";
import type { PolicyResult } from "@pibot/policy";

import type { ComputerContext } from "../../context.ts";

/** What a refused app name comes with. */
export interface IdentityUnavailable {
  /** Whether the host's installed list could be read at all (false: it is still loading). */
  listed: boolean;
}

/** Keep the installed list on the caller's stack, out of errors and tool results. */
export interface ChoiceLookup {
  canAsk(): boolean;
  missing(name: string, apps: ComputerApp[]): void;
}

/** Makers whose apps people call by the rest of the name: "Word", "Chrome", "Photoshop". */
const MAKERS = ["microsoft", "google", "adobe", "apple"];
const nameKey = (name: string) =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\.app$/, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The one installed app that is `requested` with its maker in front, a year behind it allowed
 * ("Adobe Photoshop 2026"). Never a part of a longer name ("Notion" is not "Notion Calendar"),
 * and nothing when an app has the literal name or when two would fit.
 */
function makersApp(apps: readonly ComputerApp[], requested: string): ComputerApp | undefined {
  const wanted = nameKey(requested);
  // A list that was cut off does not show that nothing else has the name.
  if (!wanted || apps.length >= LIST_CUT) return undefined;
  const fits = apps.filter((app) => calledWithoutMaker(app, wanted));
  const first = fits[0];
  if (!first) return undefined;
  const others = apps.filter((app) => !sameAppId(app.id, first.id));
  // Also an app that only runs under that name ("Classic Chat", which is teams.exe).
  return others.some(
    (app) => fits.includes(app) || nameKey(app.name) === wanted || programOf(app.id) === wanted,
  )
    ? undefined
    : first;
}

/** Whether the app is `requested` with its maker in front. */
export function calledWithoutMaker(app: ComputerApp, requested: string): boolean {
  const name = nameKey(app.name).replace(/ 20\d\d$/, "");
  return MAKERS.some((maker) => name === `${maker} ${nameKey(requested)}`);
}

/** As many as the host lists at most. */
const LIST_CUT = 2000;
/** "teams" of a path to Teams.exe, of "com.example.teams" and of "teams.desktop". */
const programOf = (id: string) =>
  nameKey(id.replace(/\.(?:exe|desktop|lnk)$/i, ""))
    .split(/[\\/.!]/)
    .at(-1);

/**
 * Names the call's apps: the run's granted apps first, then the host's installed apps. For
 * `open_app` a display name resolves to its app ID; an unknown ID keeps itself as the name.
 */
export async function resolveComputerApps(
  raw: string[],
  byName: boolean,
  held: ComputerApp[],
  installed: () => Promise<ComputerApp[]>,
  /** null: the lookup itself failed, so nothing is known about the name. */
  resolveName?: (name: string) => Promise<string | undefined | null>,
  canonicalOnly = false,
  choice?: ChoiceLookup,
): Promise<ComputerApp[]> {
  // Models often name the app ("Notes") where an ID is expected. Grants and the host match IDs
  // only, so an unresolved name would make a grant that covers nothing (every step then failed
  // with app_not_granted). A name is resolved to the one app that carries it; open_app (byName)
  // already did this, the other tools now do too. An ambiguous name stays as written.
  const named = (list: ComputerApp[], value: string) => {
    const hits = list.filter((app) => app.name.toLowerCase() === value.toLowerCase());
    return hits.length === 1 ? hits[0] : undefined;
  };
  const known = (value: string) =>
    held.find((app) => sameAppId(app.id, value)) ?? named(held, value);
  if (raw.every((value) => known(value))) return raw.map((value) => known(value) as ComputerApp);
  const apps = await installed();
  return Promise.all(
    raw.map(async (value) => {
      const direct =
        known(value) ??
        apps.find((item) => sameAppId(item.id, value)) ??
        (byName && !canonicalOnly
          ? apps.find((item) => item.name.toLowerCase() === value.toLowerCase())
          : named(apps, value));
      if (direct) return direct;
      // An OS lookup can silently choose the first of two identically named installations.
      const ambiguous = choice && apps.filter((app) => sameAppId(app.name, value));
      const id =
        ambiguous &&
        new Set(ambiguous.map((app) => app.id.toLowerCase())).size > 1 &&
        choice.canAsk()
          ? undefined
          : await resolveName?.(value);
      if (canonicalOnly) {
        const listed = id ? apps.find((item) => sameAppId(item.id, id)) : undefined;
        if (listed) return listed;
        // The lookup may have read a newer list than the one above: the card shows the name from
        // it, and an app started since is in it.
        const newer = await installed().catch(() => []);
        const now = newer.length ? newer : apps;
        const makers = id === undefined ? makersApp(now, value) : undefined;
        if (makers) return makers;
        if (!id) {
          if (id === undefined) choice?.missing(value, now);
          throw new RpcError(-32602, "computer_app_identity_unavailable", {
            listed: now.length > 0,
          } satisfies IdentityUnavailable);
        }
        return now.find((item) => sameAppId(item.id, id)) ?? { id, name: value };
      }
      return (
        (id ? apps.find((item) => sameAppId(item.id, id)) : undefined) ?? { id: value, name: value }
      );
    }),
  );
}

/** The policy gate for one operating-the-computer call (rule 6: every tool through policy). */
export async function evaluateComputerCall(
  local: ComputerContext,
  context: ComputerRunContext,
  call: { tool: string; apps: string[]; coordinates: boolean; always: ComputerApp[] },
  signal: AbortSignal,
): Promise<PolicyResult> {
  return local.evaluate(context, call, signal);
}

/** Routine preauthorization "operate the computer: app list" (never coordinates). */
export function computerPreauthorized(
  local: ComputerContext,
  context: ComputerRunContext,
  ids: string[],
  coordinates: boolean,
): boolean {
  return local.preauthorized(context, ids, coordinates);
}
