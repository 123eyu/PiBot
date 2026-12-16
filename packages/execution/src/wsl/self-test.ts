import { createHash, randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { win32 } from "node:path";
import { z } from "zod";
import { wslBubblewrap } from "./command-manifest.ts";
import {
  answered,
  guestCommand,
  requireLocalDrive,
  WSL_START_TIMEOUT_MS,
  WslError,
  type WslHost,
  type WslRegistration,
} from "./host.ts";
import { wslPath } from "./paths.ts";
import { readWslState, saveWslState, type WslPaths } from "./state.ts";

const PROBE_VERSION = 1;
const Checks = z.object({
  windowsExecutablesBlocked: z.boolean(),
  otherMountsHidden: z.boolean(),
  networkIsolated: z.boolean(),
  filesystemPermissions: z.boolean(),
});
const StoredResult = z.object({
  probeVersion: z.number().int(),
  appVersion: z.string().min(1).max(128),
  checkedAt: z.iso.datetime(),
  workspaceHash: z.string().regex(/^[a-f0-9]{64}$/),
  checks: Checks,
  infrastructureFailure: z.boolean(),
});
type StoredResult = z.infer<typeof StoredResult>;

export interface WslSelfTestResult {
  checkedAt: string;
  checks: z.infer<typeof Checks>;
  failedChecks: (keyof z.infer<typeof Checks>)[];
  passed: boolean;
  cached: boolean;
  infrastructureFailure: boolean;
}

function resultPrefix(registration: WslRegistration) {
  return `self-test-${registration.id.toLowerCase()}`;
}

function resultPath(paths: WslPaths, registration: WslRegistration, workspace?: string) {
  const prefix = resultPrefix(registration);
  return win32.join(
    paths.state,
    `${workspace ? `${prefix}-${workspaceHash(workspace)}` : prefix}.json`,
  );
}

function summarize(record: StoredResult, cached: boolean): WslSelfTestResult {
  const { checkedAt, checks, infrastructureFailure } = record;
  const failedChecks = Checks.keyof().options.filter((check) => !checks[check]);
  return {
    checkedAt,
    checks,
    failedChecks,
    passed: !infrastructureFailure && failedChecks.length === 0,
    cached,
    infrastructureFailure,
  };
}

export async function cachedSelfTest(
  paths: WslPaths,
  registration: WslRegistration,
  appVersion: string,
  workspace: string,
) {
  const state =
    (await readWslState(resultPath(paths, registration, workspace), StoredResult)) ??
    (await readWslState(resultPath(paths, registration), StoredResult));
  return state?.probeVersion === PROBE_VERSION &&
    state.appVersion === appVersion &&
    state.workspaceHash === workspaceHash(workspace)
    ? summarize(state, true)
    : undefined;
}

function workspaceHash(workspace: string) {
  return createHash("sha256").update(wslPath(workspace).toLowerCase()).digest("hex");
}

export async function invalidateSelfTest(
  paths: WslPaths,
  registration: WslRegistration,
  workspace?: string,
) {
  await rm(resultPath(paths, registration), { force: true });
  if (workspace) {
    await rm(resultPath(paths, registration, workspace), { force: true });
    return;
  }
  const prefix = `${resultPrefix(registration)}-`;
  for (const name of await readdir(paths.state)) {
    if (name.startsWith(prefix) && /^[a-f0-9]{64}\.json$/.test(name.slice(prefix.length)))
      await rm(win32.join(paths.state, name), { force: true });
  }
}

const BASELINE = `
test "$(cat "$1/work/marker")" = "$2" &&
test -x "$1/work/cmd.exe" &&
test -w "$1/read-only/marker" &&
test "$(cat "$1/outside")" = "$2" &&
readlink /proc/self/ns/net
`;

// This launcher mounts only the temporary fixtures and the distro's minimum executable tree.
// No host /init, interop sockets, broad DrvFs mounts, or network namespace is inherited.
const CHECK_SCRIPT = `
token=$1
outside=$2
outside_net=$3
work=$4
drive=$5
if test -x "$work/cmd.exe" &&
   ! cmd.exe /c ver >/dev/null 2>&1 &&
   ! "$work/cmd.exe" /d /c ver >/dev/null 2>&1; then
  printf 'windowsExecutablesBlocked\\n'
fi
if test ! -e "$outside"; then
  hidden=true
  for entry in /mnt/* /mnt/.[!.]* /mnt/..?*; do
    if test "$entry" != "/mnt/$drive" && { test -e "$entry" || test -L "$entry"; }; then
      hidden=false
    fi
  done
  if $hidden && awk -v work="$work" '
    /aname=drvfs/ || / - drvfs / {
      path = $5
      gsub(/\\\\040/, " ", path)
      if (path != work && path != "/read-only") bad = 1
    }
    END { exit (bad || NR == 0) }
  ' /proc/self/mountinfo; then
    printf 'otherMountsHidden\\n'
  fi
fi
inside_net=$(readlink /proc/self/ns/net)
if test -n "$inside_net" && test "$inside_net" != "$outside_net" &&
   awk 'NR > 2 && $1 != "lo:" { bad = 1 } END { exit (bad || NR < 3) }' /proc/net/dev; then
  printf 'networkIsolated\\n'
fi
if test "$(cat "$work/marker")" = "$token" &&
   (printf '%s' "$token" > "$work/wrote") &&
   test "$(cat /read-only/marker)" = "$token" &&
   ! (printf 'changed' > /read-only/marker) 2>/dev/null; then
  printf 'filesystemPermissions\\n'
fi
printf 'pibot-wsl-probe-complete\\n'
`;

export async function validateProbeWorkspace(
  host: WslHost,
  workspace: string,
  signal: AbortSignal,
) {
  const requested = wslPath(workspace);
  // Resolve only after ruling out UNC and mapped drives, since realpath can contact the share.
  await requireLocalDrive(host, workspace.charAt(0), signal);
  const mapped = await realpath(workspace).catch(() => {
    throw new WslError("wsl_path_unsupported");
  });
  // Validate both names so a junction cannot turn a different drive into an allowed bind source.
  if (wslPath(mapped).toLowerCase() !== requested.toLowerCase() || mapped.length <= 3)
    throw new WslError("wsl_path_unsupported");
  return mapped;
}

async function probeFixtures(
  host: WslHost,
  registration: WslRegistration,
  stage: string,
  signal: AbortSignal,
) {
  const token = randomUUID();
  const work = win32.join(stage, "work");
  const readonly = win32.join(stage, "read-only");
  const outside = win32.join(stage, "outside");
  const cmd = win32.join(host.systemRoot, "System32", "cmd.exe");
  const native = answered(await host.run(cmd, ["/d", "/c", "ver"], signal));
  if (native.code !== 0) return undefined;
  await mkdir(work);
  await mkdir(readonly);
  await Promise.all([
    writeFile(win32.join(work, "marker"), token, { flag: "wx" }),
    writeFile(win32.join(readonly, "marker"), token, { flag: "wx" }),
    writeFile(outside, token, { flag: "wx" }),
    copyFile(cmd, win32.join(work, "cmd.exe")),
  ]);

  const guest = wslPath(stage);
  // A slow answer is not a failed check, and a failed check is stored until the next retest.
  const probe = answered(
    await guestCommand(
      host,
      registration,
      ["/bin/sh", "-c", BASELINE, "pibot-wsl", guest, token],
      signal,
      { timeout: WSL_START_TIMEOUT_MS },
    ),
  );
  const namespace = probe.stdout.trim();
  if (probe.code !== 0 || !/^net:\[\d+\]$/.test(namespace)) return undefined;
  // Keep the bind at its real DrvFs path when checking interop with a present executable.
  const guestWork = wslPath(work);
  const run = answered(
    await guestCommand(
      host,
      registration,
      [
        ...wslBubblewrap,
        "--bind",
        guestWork,
        guestWork,
        "--ro-bind",
        wslPath(readonly),
        "/read-only",
        "--chdir",
        guestWork,
        "--",
        "/bin/sh",
        "-c",
        CHECK_SCRIPT,
        "pibot-wsl",
        token,
        wslPath(outside),
        namespace,
        guestWork,
        work.charAt(0).toLowerCase(),
      ],
      signal,
      { timeout: WSL_START_TIMEOUT_MS },
    ),
  );
  const lines = new Set(run.stdout.trim().split(/\r?\n/));
  if (run.code !== 0 || !lines.has("pibot-wsl-probe-complete")) return undefined;

  let windowsWritable = false;
  if (lines.has("filesystemPermissions")) {
    const [wrote, stillReadOnly] = await Promise.all([
      readFile(win32.join(work, "wrote"), "utf8"),
      readFile(win32.join(readonly, "marker"), "utf8"),
    ]);
    windowsWritable = wrote === token && stillReadOnly === token;
  }
  return {
    windowsExecutablesBlocked: lines.has("windowsExecutablesBlocked"),
    otherMountsHidden: lines.has("otherMountsHidden"),
    networkIsolated: lines.has("networkIsolated"),
    filesystemPermissions: windowsWritable,
  };
}

export async function runSelfTest(
  host: WslHost,
  paths: WslPaths,
  registration: WslRegistration,
  appVersion: string,
  workspace: string,
  signal: AbortSignal,
) {
  const stage = await mkdtemp(win32.join(workspace, ".pibot-wsl-probe-"));
  let checks: Awaited<ReturnType<typeof probeFixtures>>;
  try {
    checks = await probeFixtures(host, registration, stage, signal);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  const record: StoredResult = {
    probeVersion: PROBE_VERSION,
    appVersion,
    checkedAt: new Date().toISOString(),
    workspaceHash: workspaceHash(workspace),
    infrastructureFailure: !checks,
    checks: checks ?? {
      windowsExecutablesBlocked: false,
      otherMountsHidden: false,
      networkIsolated: false,
      filesystemPermissions: false,
    },
  };
  signal.throwIfAborted();
  await saveWslState(resultPath(paths, registration, workspace), record);
  return summarize(record, false);
}
