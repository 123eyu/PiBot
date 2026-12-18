import { createHash } from "node:crypto";
import { win32 } from "node:path";
import { z } from "zod";
import type { ExecOptions, IsolationStartFacts, IsolationStartReason } from "../core/types.ts";
import { installedWindowsRoot } from "../core/windows-environment.ts";
import { findRegistration, localWslDrives, WslError, wslHost } from "./host.ts";
import { managedRegistration } from "./managed.ts";
import { probeWslProxyTransport } from "./network-proxy.ts";
import { wslAppDataPathAllowed, wslPath } from "./paths.ts";
import { runWslProcess } from "./process.ts";
import { cachedSelfTest } from "./self-test.ts";
import { readWslState, wslPaths } from "./state.ts";

export type WslCommandScope = {
  command: string;
  cwd: string;
  workspace: string;
  roots: string[];
  ownedHome?: string;
};

export const WslChoiceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("managed") }),
  z.object({ kind: z.literal("existing"), name: z.string().min(1).max(256) }),
]);

export const wslSelectionName = "command-isolation.json";

const aliases =
  /(?:^|[\s;&|("'=])(?:pwsh|powershell|powershell_ise|cmd|wsl|(?:start|stop|invoke|get|set|copy|move|remove|rename|new|test|write|read|select|where|sort|out)-[a-z]+|cd\.\.)(?=$|[\s;&|)"'])/i;
// `.com` is also the commonest domain ending, so only the programs Windows ships with that extension
// count. Reading `https://example.com` as a program sent the command outside the sandbox.
const windowsReferences =
  /(?:\.(?:exe|bat|cmd|ps1)(?=$|[\s;&|)"'])|(?:^|[\s;&|("'=])(?:chcp|diskcomp|diskcopy|format|mode|more|tree)\.com(?=$|[\s;&|)"'])|\b[a-z]:[\\/]|\\\\[^\s]|%[a-z_]+%|\$env:|(?<!:)\/\/[a-z0-9_.-]+\/)/i;

// Long enough for the next command of the same answer: drives and distributions rarely change, and
// each read costs seconds on a busy computer.
const HOST_FACTS_MS = 60_000;
type HostFacts = {
  local: Awaited<ReturnType<typeof localWslDrives>>;
  registration: Awaited<ReturnType<typeof findRegistration>>;
};

/** A negative match never authorizes native execution. Linux isolation still blocks interop. */
export function needsNativeWindowsCommand(command: string) {
  return aliases.test(command) || windowsReferences.test(command);
}

export function wslProxyAvailabilityProbe(
  options: NonNullable<ExecOptions["wsl"]> & {
    platform: NodeJS.Platform;
    env: Readonly<NodeJS.ProcessEnv>;
  },
) {
  const systemRoot = installedWindowsRoot(options.env);
  if (options.platform !== "win32" || !systemRoot) return undefined;
  let paths: ReturnType<typeof wslPaths>;
  try {
    paths = wslPaths(options.dataDir);
  } catch (error) {
    if (error instanceof WslError && error.reason === "wsl_path_unsupported") return undefined;
    throw error;
  }
  const host = wslHost(systemRoot, runWslProcess);
  const selection = win32.join(paths.state, wslSelectionName);
  return async (
    signal: AbortSignal,
    unavailable: (reason: IsolationStartReason, facts: IsolationStartFacts) => void,
  ): Promise<boolean> => {
    try {
      const choice = await readWslState(selection, WslChoiceSchema);
      if (!choice) return false;
      const registration =
        choice.kind === "managed"
          ? (await managedRegistration(host, paths, signal)).registration
          : await findRegistration(host, choice, signal);
      if (registration?.version !== 2) return false;
      const transport = await probeWslProxyTransport(host, registration, signal);
      if (!transport.available) unavailable(transport.reason, transport.facts);
      return transport.available;
    } catch (error) {
      signal.throwIfAborted();
      unavailable(
        "isolation_start_failed",
        error instanceof WslError ? { hostCode: error.reason } : {},
      );
      return false;
    }
  };
}

export function wslCommandProvider(
  options: NonNullable<ExecOptions["wsl"]> & {
    platform: NodeJS.Platform;
    env: Readonly<NodeJS.ProcessEnv>;
  },
) {
  const systemRoot = installedWindowsRoot(options.env);
  if (options.platform !== "win32" || !systemRoot) return undefined;
  let paths: ReturnType<typeof wslPaths>;
  try {
    paths = wslPaths(options.dataDir);
  } catch (error) {
    if (error instanceof WslError && error.reason === "wsl_path_unsupported") return undefined;
    throw error;
  }
  const host = wslHost(systemRoot, runWslProcess);
  const selection = win32.join(paths.state, wslSelectionName);
  let facts: (HostFacts & { choice: string; at: number }) | undefined;
  // Each fact costs a PowerShell start, and a command is bound twice: for its permission decision
  // and again before it runs. Reading both at once and reusing them between those two removes most
  // of the wait; a card left open for longer than this reads them again.
  const hostFacts = async (
    choice: z.infer<typeof WslChoiceSchema>,
    signal: AbortSignal,
  ): Promise<HostFacts> => {
    const key = JSON.stringify(choice);
    if (facts?.choice === key && performance.now() - facts.at < HOST_FACTS_MS) return facts;
    const [local, registration] = await Promise.all([
      localWslDrives(host, signal),
      choice.kind === "managed"
        ? managedRegistration(host, paths, signal).then((managed) => managed.registration)
        : findRegistration(host, choice, signal),
    ]);
    const read = { choice: key, at: performance.now(), local, registration };
    if (registration) facts = read;
    return read;
  };
  return async (scope: WslCommandScope, signal: AbortSignal, preflight = false) => {
    if (needsNativeWindowsCommand(scope.command)) return undefined;
    try {
      const choice = await readWslState(selection, WslChoiceSchema);
      if (!choice) return undefined;
      const drives = new Set([options.dataDir.charAt(0).toUpperCase()]);
      for (const path of [scope.workspace, scope.cwd, ...scope.roots]) {
        const mapped = wslPath(path);
        if (
          /^\/mnt\/[a-z]$/.test(mapped) ||
          !wslAppDataPathAllowed(options.dataDir, path, scope.ownedHome)
        )
          return undefined;
        drives.add(path.charAt(0).toUpperCase());
      }
      for (const match of scope.command.matchAll(
        /(?:^|[\s("'=])\/mnt\/([a-z])(?:\/|(?=$|[\s"']))/gi,
      )) {
        if (match[1]) drives.add(match[1].toUpperCase());
      }
      const { local, registration } = await hostFacts(choice, signal);
      if ([...drives].some((drive) => !local.has(drive))) return undefined;
      if (registration?.version !== 2) return undefined;
      const cached = await cachedSelfTest(paths, registration, options.appVersion, scope.workspace);
      // Only policy preflight may create evidence. Dispatch rechecks the approved binding verbatim.
      const tested =
        cached ??
        (preflight ? await options.verifyWorkspace?.(choice, scope.workspace, signal) : undefined);
      if (!tested?.passed) return undefined;
      // The test's time is left out: startup may repeat the same test while a command is being
      // judged, and a newer pass for the same system and folder is no change of permission.
      const binding = createHash("sha256")
        .update(
          JSON.stringify([
            registration.id,
            choice.kind,
            options.appVersion,
            wslPath(scope.workspace).toLowerCase(),
          ]),
        )
        .digest("hex");
      return { binding, registration, host };
    } catch (error) {
      signal.throwIfAborted();
      // Unmappable paths are a native-approval route. Other failures must never downgrade an
      // authorized WSL dispatch: the executor requires the same nonempty binding again.
      if (error instanceof WslError && error.reason === "wsl_path_unsupported") return undefined;
      throw error;
    }
  };
}
