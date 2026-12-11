import { lookup } from "node:dns/promises";
import type { LocalService } from "@pibot/brain/kit";
import { abortable } from "@pibot/brain/kit";
import {
  browserPrivateOrigin,
  isApprovablePrivateIp,
  isCloudMetadataAddress,
  isCloudMetadataHost,
  isIpLiteral,
  isLoopbackOrUnspecifiedAddress,
  isProxyFakeIp,
  isPublicIpAddress,
  matchesPibotServiceEndpoint,
  privateNetworkOrigin,
  type Routine,
  type RoutineCheck,
  type RoutineCheckAccessNeeds,
  RpcError,
} from "@pibot/protocol";
import { checkConfigHash } from "../../store/index.ts";
import { bareHost, checkOrigin } from "./origin.ts";
import { type CheckPolicyOwner, evaluateWebCheck } from "./policy.ts";

type UrlCheck = Exclude<RoutineCheck, { kind: "command" }>;
type Refusal = Extract<RoutineCheckAccessNeeds, { status: "refused" }>["reason"];

const DNS_TIMEOUT_MS = 3000;

const portOf = (url: URL) => Number(url.port || (url.protocol === "https:" ? 443 : 80));

/**
 * The same local-network classification the Bot browser's private-origin card uses: private
 * (RFC 1918, CGNAT/Tailscale, IPv6 ULA) and `.local` targets can be confirmed; cloud metadata,
 * link-local, loopback and Pi Bot's own service endpoints never can, and a name answering with
 * both public and private addresses is refused. `local` is undefined for an ordinary public site.
 */
export function classifyAddresses(
  url: URL,
  addresses: readonly string[],
  endpoints: readonly { host: string; port: number }[],
): { local: boolean } | { refused: Refusal } {
  const host = bareHost(url);
  const port = portOf(url);
  if (isCloudMetadataHost(host)) return { refused: "cloud_metadata_denied" };
  if (matchesPibotServiceEndpoint(host, port, endpoints))
    return { refused: "pibot_local_service_denied" };
  if (isLoopbackOrUnspecifiedAddress(host)) return { refused: "local_network_denied" };
  if (addresses.length > 64) return { refused: "local_network_denied" };
  if (addresses.some(isCloudMetadataAddress)) return { refused: "cloud_metadata_denied" };
  if (addresses.some((address) => matchesPibotServiceEndpoint(address, port, endpoints)))
    return { refused: "pibot_local_service_denied" };
  if (addresses.some(isLoopbackOrUnspecifiedAddress)) return { refused: "local_network_denied" };
  if (!addresses.length) return { local: !!privateNetworkOrigin(url.href) };
  if (addresses.every((address) => isPublicIpAddress(address) || isProxyFakeIp(address)))
    return { local: false };
  if (addresses.every(isApprovablePrivateIp) && browserPrivateOrigin(url.href))
    return { local: true };
  return { refused: "local_network_denied" };
}

/** Every answer for the host, or none when DNS fails (the check itself then reports it). */
export async function resolveCheckHost(url: URL, signal: AbortSignal): Promise<string[]> {
  const host = bareHost(url);
  if (isIpLiteral(host)) return [host];
  try {
    const answers = await abortable(
      lookup(host, { all: true, verbatim: true }),
      AbortSignal.any([signal, AbortSignal.timeout(DNS_TIMEOUT_MS)]),
    );
    return answers.map(({ address }) => address);
  } catch {
    signal.throwIfAborted();
    // An unresolvable name is not a decision here: the check reports dns_failed on its own.
    return [];
  }
}

/** The policy owner for a check being saved: the saved routine while its Bot stays the same. */
export function checkOwner(
  draft: { botId: string; workplace?: Routine["workplace"] },
  old: Routine | undefined,
): CheckPolicyOwner {
  return old && old.botId === draft.botId
    ? { botId: draft.botId, routineId: old.id, routine: old }
    : { botId: draft.botId, ...(draft.workplace ? { workplace: draft.workplace } : {}) };
}

/** What saving or running this check needs from the person, judged fresh each time. */
export async function checkAccessNeeds(
  local: LocalService,
  owner: CheckPolicyOwner,
  check: RoutineCheck,
  signal: AbortSignal,
): Promise<RoutineCheckAccessNeeds> {
  if (check.kind === "command") return { status: "none" };
  const url = new URL(check.url);
  const classified = classifyAddresses(
    url,
    await resolveCheckHost(url, signal),
    local.pibotServiceEndpoints(),
  );
  if ("refused" in classified) return { status: "refused", reason: classified.refused };
  // A local origin is judged as if the card were answered: a deny (Web set to never, a hard
  // denial) still wins and no card is offered; the check reports the refusal when it runs.
  const judged = await evaluateWebCheck(
    local,
    owner,
    url.href,
    bareHost(url),
    signal,
    classified.local ? { origin: checkOrigin(url), approved: true } : undefined,
  );
  if (judged.result.decision === "deny") return { status: "none" };
  const background = !classified.local && judged.askable && !judged.covered;
  if (!classified.local && !background) return { status: "none" };
  return {
    status: "confirm",
    origin: checkOrigin(url),
    host: bareHost(url),
    local: classified.local,
    background,
  };
}

/** Whether the access saved with the check answers what it needs now. */
export function accessCovers(check: RoutineCheck, needs: RoutineCheckAccessNeeds): boolean {
  if (needs.status !== "confirm") return needs.status === "none";
  if (check.kind === "command") return true;
  const access = check.access;
  return (
    !!access &&
    access.url === check.url &&
    access.origin === needs.origin &&
    (!needs.local || access.local) &&
    (!needs.background || access.background)
  );
}

/** The check with the person's answer to `needs` saved on it (keeping earlier answers). */
export function withAccess(check: UrlCheck, needs: RoutineCheckAccessNeeds): UrlCheck {
  if (needs.status !== "confirm") return check;
  const kept = check.access?.url === check.url && check.access.origin === needs.origin;
  return {
    ...check,
    access: {
      url: check.url,
      origin: needs.origin,
      local: needs.local || (kept && !!check.access?.local),
      background: needs.background || (kept && !!check.access?.background),
    },
  };
}

/** Drops an access answer the Bot wrote itself; keeps the saved one while the URL is the same. */
export function botCheck(
  check: RoutineCheck | null | undefined,
  old: Routine | undefined,
): RoutineCheck | null | undefined {
  if (!check || check.kind === "command") return check;
  const { access: _ignored, ...rest } = check;
  const saved = old?.check;
  if (saved && saved.kind !== "command" && saved.kind === check.kind && saved.url === check.url)
    return saved.access ? { ...rest, access: saved.access } : rest;
  return rest;
}

/**
 * Saving needs the card answered for a new or changed check: a local-network origin, or background
 * reading of a site set to "ask". An untouched check keeps saving as it did; if its site changed
 * since, the failure notice offers the card instead of blocking unrelated edits.
 */
export async function assertCheckAccess(
  local: LocalService,
  owner: CheckPolicyOwner,
  check: RoutineCheck | null | undefined,
  old: Routine | undefined,
  signal: AbortSignal,
): Promise<RoutineCheckAccessNeeds | undefined> {
  if (!check || check.kind === "command") return undefined;
  if (old?.check && checkConfigHash(old.check) === checkConfigHash(check)) return undefined;
  const needs = await checkAccessNeeds(local, owner, check, signal);
  if (needs.status === "refused") throw new RpcError(-32602, `routine_check_${needs.reason}`);
  if (!accessCovers(check, needs)) throw new RpcError(-32602, "routine_check_access_required");
  return needs;
}

/**
 * Audit fields for a saved check change: its kind, and the access card the person answered (the
 * host and which lines) so the grant itself is on record. Never the URL path or page content.
 */
export function checkChangeAudit(
  before: RoutineCheck | null | undefined,
  after: RoutineCheck | null | undefined,
  fallbackReason: string,
) {
  if (!after) return { reason: "removed" };
  const access = after.kind === "command" ? undefined : after.access;
  const granted =
    !!access &&
    (before?.kind === "command" ||
      !before?.access ||
      JSON.stringify(before.access) !== JSON.stringify(access));
  const sameConfig =
    !!before && checkConfigHash(stripAccess(before)) === checkConfigHash(stripAccess(after));
  return {
    checkKind: after.kind,
    reason: granted && sameConfig ? "access_granted" : fallbackReason,
    ...(access
      ? {
          domain: bareHost(new URL(access.url)).slice(0, 253),
          reasonCode: ["check_access", access.local && "local", access.background && "background"]
            .filter(Boolean)
            .join("_"),
        }
      : {}),
  };
}

function stripAccess(check: RoutineCheck): RoutineCheck {
  if (check.kind === "command") return check;
  const { access: _access, ...rest } = check;
  return rest;
}
