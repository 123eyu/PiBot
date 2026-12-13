import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { CdpIdentity } from "../cdp/identity.ts";
import { fail, pnpm, projectRoot } from "../process.ts";
import { startIsolatedBrowser } from "./browser.ts";
import { formatPlan, HELP_TEXT, parseCliArgs } from "./cli.ts";
import { collectEnvironmentLogs, prepareLogDirectory } from "./logs.ts";
import {
  canonicalMacPath,
  drainMacTestCopy,
  hasMacTestProcesses,
  identifyMacTestWindow,
  macTestCopy,
} from "./mac-test-copy.ts";
import { buildNativeHostPlan, extensionIdFromManifest } from "./native-host.ts";
import {
  assertSafeTestPaths,
  assertSocketBudget,
  defaultBuildCandidates,
  defaultEnvRoot,
  pathLib,
} from "./paths.ts";
import { isDirectory, isFile } from "./platform.ts";
import { createPlatformAdapter, currentSupportedPlatform } from "./platforms.ts";
import {
  pickFreeLoopbackPort,
  probeCdpVersion,
  readAliveState,
  readEnvManifest,
  readOwnerPids,
  removeAliveFile,
  sha256File,
  waitForCdpReady,
  writeJsonAtomic,
} from "./state.ts";
import type {
  AliveState,
  BrowserPlan,
  EnvManifest,
  EnvPlan,
  NativeBrowserKind,
  ParsedCliOptions,
  PlatformAdapter,
  ProcessRecord,
  SupportedPlatform,
  TerminateOutcome,
} from "./types.ts";

function resolveUserPath(platform: SupportedPlatform, raw: string): string {
  const lib = pathLib(platform);
  if (lib.isAbsolute(raw)) return lib.normalize(raw);
  return platform === currentSupportedPlatform() ? resolve(raw) : lib.join(projectRoot, raw);
}

async function resolveBuildPath(
  options: ParsedCliOptions,
  platform: SupportedPlatform,
  adapter: PlatformAdapter,
  simulatedPlatform: boolean,
): Promise<{ path: string; kind: string }> {
  if (options.buildPath) {
    const resolved = resolveUserPath(platform, options.buildPath);
    if (options.dryRun && simulatedPlatform) {
      return { path: resolved, kind: "simulated" };
    }
    const described = await adapter.describeBuildSource(resolved);
    return { path: described.resolvedPath, kind: described.kind };
  }
  const candidates = defaultBuildCandidates(platform, projectRoot);
  if (!simulatedPlatform) {
    for (const candidate of candidates) {
      if ((await isDirectory(candidate)) || (await isFile(candidate))) {
        const described = await adapter.describeBuildSource(candidate);
        return { path: described.resolvedPath, kind: described.kind };
      }
    }
  }
  if (options.runPackage || (options.dryRun && simulatedPlatform)) {
    const fallback = candidates[0] as string;
    return { path: fallback, kind: options.runPackage ? "pending-package" : "simulated" };
  }
  throw new Error(
    `No unpacked build found under apps/desktop/dist (checked: ${candidates.join(", ")}). ` +
      `Pass --build <path> or --package.`,
  );
}

async function buildPlan(
  options: ParsedCliOptions,
  platform: SupportedPlatform,
  adapter: PlatformAdapter,
): Promise<EnvPlan> {
  const hostPlatform = currentSupportedPlatform();
  const simulated = platform !== hostPlatform;
  const lib = pathLib(platform);
  const home = homedir();
  const envDir = options.envDir
    ? resolveUserPath(platform, options.envDir)
    : defaultEnvRoot(platform, process.env, home, options.name);
  const appDir = lib.join(envDir, "app");
  const dataDir = options.dataDir
    ? resolveUserPath(platform, options.dataDir)
    : lib.join(envDir, "d");
  const logsDir = lib.join(envDir, "logs");
  const aliveFile = lib.join(envDir, "alive");
  const envFile = lib.join(envDir, "env.json");
  const cdpIdentityFile = lib.join(envDir, "cdp-identity.json");
  const browserProfileDir = lib.join(envDir, "browser", "profile");

  assertSafeTestPaths({
    platform,
    env: process.env,
    homedir: home,
    envDir,
    appDir,
    dataDir,
    browserProfileDir: options.browser === "none" ? undefined : browserProfileDir,
  });
  assertSocketBudget(platform, dataDir);

  const cdpPort = options.port ?? (await pickFreeLoopbackPort());
  const cdpUrl = `http://127.0.0.1:${cdpPort}`;
  const envId = randomUUID();
  const warnings: string[] = [];

  const buildInfo = await resolveBuildPath(options, platform, adapter, simulated);
  const stagedApp = adapter.planStagedApp(buildInfo.path, appDir, buildInfo.kind);

  const guiUserData = lib.join(dataDir, "gui-instance");
  const appArgs = [
    "--enable-automation",
    `--pibot-test-run=${envId}`,
    `--user-data-dir=${guiUserData}`,
    `--remote-debugging-port=${cdpPort}`,
    "--remote-debugging-address=127.0.0.1",
  ];
  const appEnvOverrides: Record<string, string> = {
    PIBOT_DATA_DIR: dataDir,
  };

  let browserPlan: BrowserPlan | undefined;
  if (options.browser !== "none") {
    let detected: { kind: NativeBrowserKind; executable: string } | undefined;
    if (simulated) {
      const kind: NativeBrowserKind =
        options.browser === "auto" ? (platform === "win32" ? "edge" : "chrome") : options.browser;
      const defaultBin =
        platform === "darwin"
          ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
          : platform === "win32"
            ? "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"
            : "/usr/bin/google-chrome";
      detected = { kind, executable: options.browserBin ?? defaultBin };
    } else {
      detected = await adapter.detectBrowser(options.browser, options.browserBin);
    }

    if (!detected) {
      warnings.push(
        `No supported Chromium-family browser found for --browser=${options.browser}; skipping isolated test browser (pass --browser-bin <path> or --no-browser).`,
      );
    } else {
      const browserCdpPort =
        options.browserPort ?? (await pickFreeLoopbackPort(new Set([cdpPort])));
      const extensionDir = options.extensionDir
        ? resolveUserPath(platform, options.extensionDir)
        : lib.join(projectRoot, "apps", "browser-extension", "dist", "chrome");
      const extManifestExists =
        !simulated && (await isFile(lib.join(extensionDir, "manifest.json")));
      const needsExtensionBuild = !options.extensionDir && !extManifestExists;
      const extraExtensionId = extManifestExists
        ? await extensionIdFromManifest(extensionDir)
        : undefined;

      const nativeHost = buildNativeHostPlan({
        platform,
        envDir,
        dataDir,
        browserKind: detected.kind,
        browserProfileDir,
        stagedApp,
        extraExtensionId,
        allowWinNativeHostRegistry: options.allowWinNativeHostRegistry,
      });
      if (nativeHost.warning) warnings.push(nativeHost.warning);

      browserPlan = {
        kind: detected.kind,
        executable: detected.executable,
        profileDir: browserProfileDir,
        cdpPort: browserCdpPort,
        cdpUrl: `http://127.0.0.1:${browserCdpPort}`,
        extensionDir,
        needsExtensionBuild,
        args: [
          `--user-data-dir=${browserProfileDir}`,
          `--remote-debugging-port=${browserCdpPort}`,
          "--remote-debugging-address=127.0.0.1",
          "--enable-unsafe-extension-debugging",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-default-apps",
          "about:blank",
        ],
        nativeHost,
      };
    }
  }

  return {
    action: options.action,
    platform,
    name: options.name,
    envId,
    envDir,
    appDir,
    dataDir,
    logsDir,
    aliveFile,
    envFile,
    cdpIdentityFile,
    cdpPort,
    cdpUrl,
    runPackage: options.runPackage,
    buildSource: buildInfo.path,
    stagedApp,
    appArgs,
    appEnvOverrides,
    browser: browserPlan,
    uiDriveCommand: `pnpm ui:drive --port ${cdpPort}`,
    warnings,
  };
}

function resolveEnvPaths(options: ParsedCliOptions, platform: SupportedPlatform) {
  const lib = pathLib(platform);
  const envDir = options.envDir
    ? resolveUserPath(platform, options.envDir)
    : defaultEnvRoot(platform, process.env, homedir(), options.name);
  const dataDir = options.dataDir
    ? resolveUserPath(platform, options.dataDir)
    : lib.join(envDir, "d");
  return {
    envDir,
    appDir: lib.join(envDir, "app"),
    dataDir,
    logsDir: lib.join(envDir, "logs"),
    aliveFile: lib.join(envDir, "alive"),
    envFile: lib.join(envDir, "env.json"),
    browserDir: lib.join(envDir, "browser"),
  };
}

async function assertSafeMacPaths(
  envDir: string,
  appDir: string,
  dataDir: string,
  browserProfileDir?: string,
) {
  assertSafeTestPaths({
    platform: "darwin",
    env: process.env,
    homedir: homedir(),
    envDir: await canonicalMacPath(envDir),
    appDir: await canonicalMacPath(appDir),
    dataDir: await canonicalMacPath(dataDir),
    browserProfileDir: browserProfileDir ? await canonicalMacPath(browserProfileDir) : undefined,
  });
}

async function runStart(
  options: ParsedCliOptions,
  platform: SupportedPlatform,
  adapter: PlatformAdapter,
  signal: AbortSignal,
): Promise<void> {
  const plan = await buildPlan(options, platform, adapter);
  if (options.dryRun) {
    if (options.json) console.log(JSON.stringify({ dryRun: true, plan }, null, 2));
    else console.log(formatPlan(plan, true));
    return;
  }

  // Refuse to overwrite an active test environment so recorded PIDs and alive state are never lost.
  const existingAlive = await readAliveState(plan.aliveFile);
  if (existingAlive && (await adapter.isProcessRunning(existingAlive.app, signal))) {
    throw new Error(
      `Test environment "${plan.name}" is already running (app PID ${existingAlive.app.pid}, CDP ${existingAlive.cdpUrl}). ` +
        `Run "pnpm test-env --stop --name ${plan.name}" first, or choose another --name.`,
    );
  }

  if (options.runPackage) {
    console.log("Packaging desktop app (--dir)...");
    await pnpm(["--filter", "@pibot/desktop", "package", "--dir"], projectRoot, process.env);
  }

  const buildInfo = await resolveBuildPath(options, platform, adapter, false);
  if (platform === "darwin")
    await assertSafeMacPaths(plan.envDir, plan.appDir, plan.dataDir, plan.browser?.profileDir);
  await mkdir(plan.envDir, { recursive: true, mode: 0o700 });
  const copy = platform === "darwin" ? await macTestCopy(plan.envDir, plan.appDir) : undefined;
  if (copy && (await hasMacTestProcesses(copy, signal)))
    throw new Error("test_env_copy_already_running");
  if (options.fresh) {
    await rm(plan.dataDir, { recursive: true, force: true });
    if (plan.browser) await rm(plan.browser.profileDir, { recursive: true, force: true });
  }
  await mkdir(plan.dataDir, { recursive: true, mode: 0o700 });

  // Re-check socket budget against canonical realpath (e.g. /tmp -> /private/tmp on macOS).
  const canonicalDataDir = platform === "win32" ? plan.dataDir : await realpath(plan.dataDir);
  assertSocketBudget(platform, canonicalDataDir);
  assertSafeTestPaths({
    platform,
    env: process.env,
    homedir: homedir(),
    envDir: plan.envDir,
    appDir: plan.appDir,
    dataDir: canonicalDataDir,
    browserProfileDir: plan.browser?.profileDir,
  });

  await prepareLogDirectory(plan.logsDir, canonicalDataDir, platform);

  const stagedApp = await adapter.stageBuild(buildInfo.path, plan.appDir, signal);

  if (plan.browser?.needsExtensionBuild) {
    console.log("Building @pibot/browser-extension...");
    await pnpm(["--filter", "@pibot/browser-extension", "build"], projectRoot, process.env);
  }

  const guiUserData = pathLib(platform).join(canonicalDataDir, "gui-instance");
  const appArgs = [
    "--enable-automation",
    `--pibot-test-run=${plan.envId}`,
    `--user-data-dir=${guiUserData}`,
    `--remote-debugging-port=${plan.cdpPort}`,
    "--remote-debugging-address=127.0.0.1",
  ];
  const appEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PIBOT_DATA_DIR: canonicalDataDir,
  };

  const stdoutFd = openSync(pathLib(platform).join(plan.logsDir, "app.stdout.log"), "a", 0o600);
  const stderrFd = openSync(pathLib(platform).join(plan.logsDir, "app.stderr.log"), "a", 0o600);
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(stagedApp.executable, appArgs, {
      detached: true,
      stdio: ["ignore", stdoutFd, stderrFd],
      env: appEnv,
      windowsHide: false,
    });
    await new Promise<void>((resolveSpawn, rejectSpawn) => {
      child.once("spawn", resolveSpawn);
      child.once("error", (error) =>
        rejectSpawn(
          new Error(`Failed to launch staged app "${stagedApp.executable}": ${error.message}`),
        ),
      );
    });
  } finally {
    closeSync(stdoutFd);
    closeSync(stderrFd);
  }
  const appPid = child.pid;
  child.unref();
  if (!appPid) throw new Error("Staged app process exited before assigning a PID");

  const appObserved = await adapter.observeProcess(appPid, signal).catch(() => undefined);
  let appRecord: ProcessRecord = {
    role: "app",
    pid: appPid,
    startedAt: appObserved?.startedAt,
    executable: appObserved?.executable ?? stagedApp.executable,
  };
  const startedAt = new Date().toISOString();
  const alive: AliveState = {
    version: 1,
    envId: plan.envId,
    name: plan.name,
    platform,
    startedAt,
    envDir: plan.envDir,
    appDir: plan.appDir,
    dataDir: canonicalDataDir,
    logsDir: plan.logsDir,
    cdpPort: plan.cdpPort,
    cdpUrl: plan.cdpUrl,
    app: appRecord,
  };
  const warnings = [...plan.warnings];
  let browserRecord: AliveState["browser"];
  try {
    // Retain ownership evidence even if startup fails before the listener is ready.
    await writeJsonAtomic(plan.aliveFile, alive);
    const asarPath = pathLib(platform).join(stagedApp.resourcesDir, "app.asar");
    const digestTarget = (await isFile(asarPath)) ? asarPath : stagedApp.executable;
    const identity: Omit<CdpIdentity, "pid"> = {
      port: plan.cdpPort,
      executable: copy?.executable ?? stagedApp.executable,
      dataDir: canonicalDataDir,
      runId: plan.envId,
      artifactDigest: await sha256File(digestTarget),
    };
    if (copy) {
      const deadline = AbortSignal.timeout(options.waitMs);
      appRecord = await identifyMacTestWindow(
        copy,
        identity,
        AbortSignal.any([signal, deadline]),
      ).catch((error: unknown) => {
        signal.throwIfAborted();
        if (deadline.aborted) throw new Error(`test_env_cdp_start_timeout:${options.waitMs}ms`);
        throw error;
      });
      alive.app = appRecord;
      await writeJsonAtomic(plan.aliveFile, alive);
    } else if (!(await waitForCdpReady(plan.cdpPort, options.waitMs, signal))) {
      warnings.push(
        `App CDP on ${plan.cdpUrl} did not respond within ${options.waitMs}ms; check ${plan.logsDir}/app.stderr.log.`,
      );
    }
    await writeJsonAtomic(plan.cdpIdentityFile, { ...identity, pid: appRecord.pid });

    if (plan.browser) {
      // The staged app confirms native-host helper availability.
      const extraExtensionId = await extensionIdFromManifest(plan.browser.extensionDir);
      const nativeHost = buildNativeHostPlan({
        platform,
        envDir: plan.envDir,
        dataDir: canonicalDataDir,
        browserKind: plan.browser.kind,
        browserProfileDir: plan.browser.profileDir,
        stagedApp,
        extraExtensionId,
        allowWinNativeHostRegistry: options.allowWinNativeHostRegistry,
      });
      const startedBrowser = await startIsolatedBrowser({
        plan: { ...plan.browser, nativeHost },
        envDir: plan.envDir,
        logsDir: plan.logsDir,
        adapter,
        signal,
      });
      browserRecord = startedBrowser.record;
      alive.browser = browserRecord;
      for (const warning of startedBrowser.warnings) {
        if (!warnings.includes(warning)) warnings.push(warning);
      }
    }
  } catch (error) {
    if (copy) await drainMacTestCopy(copy, appRecord, AbortSignal.timeout(30_000));
    throw error;
  }

  const manifest: EnvManifest = {
    version: 1,
    status: "running",
    envId: plan.envId,
    name: plan.name,
    platform,
    startedAt,
    envDir: plan.envDir,
    appDir: plan.appDir,
    dataDir: canonicalDataDir,
    logsDir: plan.logsDir,
    aliveFile: plan.aliveFile,
    cdpIdentityFile: plan.cdpIdentityFile,
    cdpPort: plan.cdpPort,
    cdpUrl: plan.cdpUrl,
    uiDriveCommand: plan.uiDriveCommand,
    buildSource: buildInfo.path,
    stagedApp,
    app: appRecord,
    ...(browserRecord ? { browser: browserRecord } : {}),
    warnings,
  };
  await writeJsonAtomic(plan.aliveFile, alive);
  await writeJsonAtomic(plan.envFile, manifest);

  const finalPlan: EnvPlan = {
    ...plan,
    dataDir: canonicalDataDir,
    stagedApp,
    warnings,
  };
  if (options.json) {
    console.log(JSON.stringify({ ok: true, manifest }, null, 2));
  } else {
    console.log(formatPlan(finalPlan, false));
    console.log(`  app PID:      ${appRecord.pid}`);
    if (browserRecord) {
      console.log(
        `  browser PID:  ${browserRecord.pid}${browserRecord.extensionId ? ` (extension ${browserRecord.extensionId})` : ""}`,
      );
    }
  }
}

async function runStatus(
  options: ParsedCliOptions,
  platform: SupportedPlatform,
  adapter: PlatformAdapter,
  signal: AbortSignal,
): Promise<void> {
  const paths = resolveEnvPaths(options, platform);
  const alive = await readAliveState(paths.aliveFile);
  const manifest = await readEnvManifest(paths.envFile);

  if (!alive && !manifest) {
    const empty = { exists: false, name: options.name, envDir: paths.envDir };
    if (options.json) console.log(JSON.stringify(empty, null, 2));
    else console.log(`test-env "${options.name}": not found (${paths.envDir})`);
    return;
  }

  const dataDir = alive?.dataDir ?? manifest?.dataDir ?? paths.dataDir;
  const appRecord = alive?.app ?? manifest?.app;
  const browserRecord = alive?.browser ?? manifest?.browser;
  const cdpPort = alive?.cdpPort ?? manifest?.cdpPort;

  const appRunning = appRecord ? await adapter.isProcessRunning(appRecord, signal) : false;
  const browserRunning = browserRecord
    ? await adapter.isProcessRunning(browserRecord, signal)
    : false;
  const ownerPids = await readOwnerPids(dataDir);
  const ownerObs = ownerPids ? await adapter.observeProcess(ownerPids.pid, signal) : undefined;
  const utilityObs =
    ownerPids?.utilityPid !== null && ownerPids?.utilityPid !== undefined
      ? await adapter.observeProcess(ownerPids.utilityPid, signal)
      : undefined;
  const cdpInfo = cdpPort ? await probeCdpVersion(cdpPort, signal) : undefined;

  const report = {
    exists: true,
    name: options.name,
    status: appRunning || ownerObs || browserRunning ? "running" : "stopped",
    aliveFilePresent: Boolean(alive),
    envDir: paths.envDir,
    dataDir,
    logsDir: paths.logsDir,
    cdpPort,
    cdpUrl: cdpPort ? `http://127.0.0.1:${cdpPort}` : undefined,
    cdpReachable: Boolean(cdpInfo?.webSocketDebuggerUrl),
    uiDriveCommand: cdpPort ? `pnpm ui:drive --port ${cdpPort}` : undefined,
    app: appRecord ? { ...appRecord, running: appRunning } : undefined,
    owner: ownerPids ? { pid: ownerPids.pid, running: Boolean(ownerObs) } : undefined,
    utility:
      ownerPids?.utilityPid !== null && ownerPids?.utilityPid !== undefined
        ? { pid: ownerPids.utilityPid, running: Boolean(utilityObs) }
        : undefined,
    browser: browserRecord ? { ...browserRecord, running: browserRunning } : undefined,
  };

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(`test-env "${report.name}" (${report.status})`);
  console.log(`  env dir:     ${report.envDir}`);
  console.log(`  data dir:    ${report.dataDir}`);
  console.log(`  logs dir:    ${report.logsDir}`);
  console.log(`  alive file:  ${report.aliveFilePresent ? paths.aliveFile : "absent"}`);
  if (report.cdpUrl) {
    console.log(
      `  app CDP:     ${report.cdpUrl} (${report.cdpReachable ? "reachable" : "not reachable"})`,
    );
    console.log(`  ui:drive:    ${report.uiDriveCommand}`);
  }
  if (report.app) {
    console.log(`  app PID:     ${report.app.pid} (${report.app.running ? "running" : "stopped"})`);
  }
  if (report.owner) {
    console.log(
      `  owner PID:   ${report.owner.pid} (${report.owner.running ? "running" : "stopped"})`,
    );
  }
  if (report.utility) {
    console.log(
      `  utility PID: ${report.utility.pid} (${report.utility.running ? "running" : "stopped"})`,
    );
  }
  if (report.browser) {
    console.log(
      `  browser PID: ${report.browser.pid} (${report.browser.kind}, ${report.browser.running ? "running" : "stopped"}, native-host=${report.browser.nativeHostMode})`,
    );
  }
}

async function runCollectLogs(
  options: ParsedCliOptions,
  platform: SupportedPlatform,
): Promise<void> {
  const paths = resolveEnvPaths(options, platform);
  const manifest = await readEnvManifest(paths.envFile);
  const alive = await readAliveState(paths.aliveFile);
  const dataDir = alive?.dataDir ?? manifest?.dataDir ?? paths.dataDir;
  const logsDir = alive?.logsDir ?? manifest?.logsDir ?? paths.logsDir;

  if (options.dryRun) {
    const info = { dryRun: true, action: "collect-logs", envDir: paths.envDir, dataDir, logsDir };
    if (options.json) console.log(JSON.stringify(info, null, 2));
    else console.log(`dry-run collect-logs: ${dataDir} -> ${logsDir}`);
    return;
  }

  const result = await collectEnvironmentLogs({
    envDir: paths.envDir,
    dataDir,
    logsDir,
    envFile: paths.envFile,
  });
  if (options.json) {
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
  } else {
    console.log(`Collected ${result.copiedFiles} log files into: ${result.snapshotDir}`);
  }
}

async function runStop(
  options: ParsedCliOptions,
  platform: SupportedPlatform,
  adapter: PlatformAdapter,
  signal: AbortSignal,
): Promise<void> {
  const paths = resolveEnvPaths(options, platform);
  const alive = await readAliveState(paths.aliveFile);
  const manifest = await readEnvManifest(paths.envFile);

  if (options.dryRun) {
    const drySummary = {
      dryRun: true,
      action: "stop",
      name: options.name,
      envDir: paths.envDir,
      aliveFound: Boolean(alive),
      appPid: alive?.app.pid ?? manifest?.app.pid,
      browserPid: alive?.browser?.pid ?? manifest?.browser?.pid,
      clean: options.clean,
      purge: options.purge,
    };
    if (options.json) console.log(JSON.stringify(drySummary, null, 2));
    else console.log(`dry-run stop "${options.name}" (${paths.envDir})`);
    return;
  }

  if (!alive && !manifest) {
    if (options.json) {
      console.log(
        JSON.stringify(
          { ok: true, stopped: false, reason: "not_found", envDir: paths.envDir },
          null,
          2,
        ),
      );
    } else {
      console.log(`test-env "${options.name}": no alive file or env.json at ${paths.envDir}`);
    }
    return;
  }

  const dataDir = alive?.dataDir ?? manifest?.dataDir ?? paths.dataDir;
  const appDir = alive?.appDir ?? manifest?.appDir ?? paths.appDir;
  const logsDir = alive?.logsDir ?? manifest?.logsDir ?? paths.logsDir;
  const appRecord = alive?.app ?? manifest?.app;
  const browserRecord = alive?.browser ?? manifest?.browser;

  assertSafeTestPaths({
    platform,
    env: process.env,
    homedir: homedir(),
    envDir: paths.envDir,
    appDir,
    dataDir,
    browserProfileDir: browserRecord?.profileDir,
  });
  if (platform === "darwin")
    await assertSafeMacPaths(paths.envDir, appDir, dataDir, browserRecord?.profileDir);

  // Snapshot owner PIDs before quitting GUI, since normal quit tears down the owner cleanly.
  const ownerBefore = await readOwnerPids(dataDir);
  const outcomes: Record<string, TerminateOutcome | string> = {};

  if (browserRecord) {
    outcomes.browser = await adapter.terminateProcess(browserRecord, {
      gracefulTimeoutMs: 7_000,
      signal,
    });
  }

  if (platform === "darwin") {
    if (appDir !== paths.appDir) throw new Error("test_env_copy_path_mismatch");
    const copy = await macTestCopy(paths.envDir, appDir);
    outcomes.app = await drainMacTestCopy(copy, appRecord, signal);
  } else if (appRecord) {
    outcomes.app = await adapter.terminateProcess(appRecord, {
      gracefulTimeoutMs: 12_000,
      signal,
    });
  }

  // If the test copy's own background owner or utility survived GUI quit, stop it only when its
  // executable lives inside this test environment's staged app directory.
  const ownerAfter = (await readOwnerPids(dataDir)) ?? ownerBefore;
  if (platform !== "darwin" && ownerAfter && appRecord) {
    const ownedPrefix = `${appDir.replace(/[\\/]+$/, "")}${platform === "win32" ? "\\" : "/"}`;
    const isOwnedExecutable = (exe: string) =>
      platform === "win32"
        ? exe.toLowerCase().startsWith(ownedPrefix.toLowerCase())
        : exe.startsWith(ownedPrefix);

    for (const [role, pid] of [
      ["owner", ownerAfter.pid],
      ...(ownerAfter.utilityPid ? [["utility", ownerAfter.utilityPid]] : []),
    ] as ["owner" | "utility", number][]) {
      const obs = await adapter.observeProcess(pid, signal);
      if (!obs) {
        outcomes[role] = "already_exited";
        continue;
      }
      if (!isOwnedExecutable(obs.executable)) {
        outcomes[role] = "identity_mismatch";
        continue;
      }
      outcomes[role] = await adapter.terminateProcess(
        { role, pid: obs.pid, startedAt: obs.startedAt, executable: obs.executable },
        { gracefulTimeoutMs: 5_000, signal },
      );
    }
  }

  let unregisteredWinKey = false;
  if (
    platform === "win32" &&
    browserRecord?.winRegistryKey &&
    browserRecord.manifestPath &&
    adapter.unregisterWinNativeHost
  ) {
    unregisteredWinKey = await adapter.unregisterWinNativeHost(
      browserRecord.winRegistryKey,
      browserRecord.manifestPath,
      signal,
    );
  }

  if (Object.values(outcomes).some((outcome) => outcome === "failed"))
    throw new Error("test_env_process_cleanup_unconfirmed");
  await removeAliveFile(paths.aliveFile);

  if (manifest) {
    await writeJsonAtomic(paths.envFile, {
      ...manifest,
      status: "stopped",
      stoppedAt: new Date().toISOString(),
    } satisfies EnvManifest);
  }

  let logBundle: string | undefined;
  if (!options.purge) {
    const collected = await collectEnvironmentLogs({
      envDir: paths.envDir,
      dataDir,
      logsDir,
      envFile: paths.envFile,
      label: "stop",
    });
    logBundle = collected.snapshotDir;
  }

  if (options.clean) {
    await rm(appDir, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
    await rm(paths.browserDir, { recursive: true, force: true });
  } else if (options.purge) {
    if (!pathLib(platform).isAbsolute(paths.envDir)) {
      throw new Error("Refusing to purge non-absolute envDir");
    }
    await rm(paths.envDir, { recursive: true, force: true, maxRetries: 3 });
  }

  const summary = {
    ok: true,
    name: options.name,
    envDir: paths.envDir,
    outcomes,
    unregisteredWinKey,
    logBundle,
    cleaned: options.clean,
    purged: options.purge,
  };
  if (options.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`Stopped test-env "${options.name}" (${paths.envDir})`);
    for (const [role, outcome] of Object.entries(outcomes)) {
      console.log(`  ${role}: ${outcome}`);
    }
    if (unregisteredWinKey) console.log("  windows native-host registry key removed");
    if (logBundle) console.log(`  final logs: ${logBundle}`);
    if (options.clean)
      console.log("  cleaned: staged app, dataDir, and browser profile removed (logs kept)");
    if (options.purge) console.log("  purged: entire envDir removed");
  }
}

async function main(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP_TEXT);
    return;
  }

  const platform = options.platformOverride ?? currentSupportedPlatform();
  const adapter = createPlatformAdapter(platform);
  const controller = new AbortController();
  const onSignal = () => controller.abort(new Error("Interrupted by signal"));
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    switch (options.action) {
      case "start":
        await runStart(options, platform, adapter, controller.signal);
        break;
      case "status":
        await runStatus(options, platform, adapter, controller.signal);
        break;
      case "collect-logs":
        await runCollectLogs(options, platform);
        break;
      case "stop":
        await runStop(options, platform, adapter, controller.signal);
        break;
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

main().catch(fail);
