import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { startFakeLlm } from "../../fake-llm/index.ts";
import { loadScenario } from "../../fake-llm/scenario.ts";
import { Cdp } from "../cdp/cdp.ts";
import { parseCdpIdentity } from "../cdp/identity.ts";
import { Page } from "../cdp/page.ts";
import { projectRoot } from "../process.ts";
import { defaultEnvRoot, pathLib, sanitizeEnvName } from "../test-env/paths.ts";
import { currentSupportedPlatform } from "../test-env/platforms.ts";
import type { EnvManifest, SupportedPlatform } from "../test-env/types.ts";
import { type ApprovalMetrics, readApprovalMetrics } from "./approval-metrics.ts";
import { DEFAULT_ITEM_TIMEOUT_MS } from "./catalog.ts";
import type { FlowScriptEnv, FlowStep, FlowStepFn } from "./flows/routine-fixes.ts";
import { writeReplayReport } from "./report.ts";
import type {
  ReplayFixtureKind,
  ReplayItem,
  ReplayItemResult,
  ReplayReport,
  ReplayStepResult,
} from "./types.ts";

interface SubprocessResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runNodeScript(
  args: readonly string[],
  options: { signal: AbortSignal; timeoutMs: number },
): Promise<SubprocessResult> {
  return new Promise((resolveRun, rejectRun) => {
    const signal = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]);
    signal.throwIfAborted();
    const child = spawn(process.execPath, [...args], {
      cwd: projectRoot,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => outChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => errChunks.push(chunk));

    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      child.kill("SIGTERM");
      // A cancelled test-env start owns a staged app until its rollback finishes.
      // Do not begin the stop/purge subprocess while that rollback is still running.
      killTimer = setTimeout(() => child.kill("SIGKILL"), 32_000);
      killTimer.unref();
    };
    const cleanup = () => {
      clearTimeout(killTimer);
      signal.removeEventListener("abort", onAbort);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.once("error", (error) => {
      cleanup();
      rejectRun(error);
    });
    child.once("close", (code) => {
      cleanup();
      if (signal.aborted) {
        rejectRun(new Error("subprocess_aborted_or_timed_out"));
        return;
      }
      resolveRun({
        code: code ?? 1,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });
  });
}

async function seedIsolatedDataDir(input: {
  dataDir: string;
  fixture: ReplayFixtureKind;
  fakeLlmUrl: string;
  signal: AbortSignal;
}): Promise<void> {
  if (input.fixture === "none") return;
  const hooksPath = join(projectRoot, "tools", "dev", "ts-hooks.mjs");
  const workerPath = join(projectRoot, "tools", "dev", "replay-acceptance", "seed-worker.js");
  const result = await runNodeScript(
    [
      "--import",
      hooksPath,
      workerPath,
      "--data-dir",
      input.dataDir,
      "--fixture",
      input.fixture,
      "--fake-llm-url",
      input.fakeLlmUrl,
    ],
    { signal: input.signal, timeoutMs: 30_000 },
  );
  if (result.code !== 0) {
    throw new Error(
      `seed_failed(${result.code}): ${(result.stderr || result.stdout).trim().slice(0, 400)}`,
    );
  }
}

async function startTestEnv(input: {
  name: string;
  envDir: string;
  buildPath?: string;
  signal: AbortSignal;
}): Promise<EnvManifest> {
  const entry = join(projectRoot, "tools", "dev", "test-env", "index.ts");
  const args = [
    entry,
    "--name",
    input.name,
    "--dir",
    input.envDir,
    "--no-browser",
    // Copying and scanning a fresh signed bundle can delay the macOS window hand-off.
    ...(process.platform === "darwin" ? ["--wait-ms", "75000"] : []),
    "--json",
    ...(input.buildPath ? ["--build", input.buildPath] : []),
  ];
  const result = await runNodeScript(args, { signal: input.signal, timeoutMs: 150_000 });
  if (result.code !== 0) {
    throw new Error(
      `test_env_start_failed(${result.code}): ${(result.stderr || result.stdout).trim().slice(0, 500)}`,
    );
  }
  const parsed = JSON.parse(result.stdout) as { ok?: boolean; manifest?: EnvManifest };
  if (!parsed.ok || !parsed.manifest) {
    throw new Error("test_env_start_invalid_manifest");
  }
  return parsed.manifest;
}

async function stopTestEnv(input: { name: string; envDir: string }): Promise<boolean> {
  const entry = join(projectRoot, "tools", "dev", "test-env", "index.ts");
  // Always use a fresh bounded timeout for cleanup even if the outer run timed out or aborted.
  const cleanupSignal = AbortSignal.timeout(45_000);
  const result = await runNodeScript(
    [entry, "--stop", "--purge", "--name", input.name, "--dir", input.envDir, "--json"],
    { signal: cleanupSignal, timeoutMs: 45_000 },
  );
  if (result.code !== 0) {
    throw new Error(
      `test_env_stop_failed(${result.code}): ${(result.stderr || result.stdout).trim().slice(0, 400)}`,
    );
  }
  return (JSON.parse(result.stdout) as { reason?: string }).reason !== "not_found";
}

function readCdpIdentityFile(filePath: string, expectedPort: number) {
  const info = lstatSync(filePath);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) {
    throw new Error("cdp_identity_invalid");
  }
  const parsed = parseCdpIdentity(JSON.parse(readFileSync(filePath, "utf8")));
  if (parsed.port !== expectedPort) throw new Error("cdp_identity_port_mismatch");
  return parsed;
}

async function executeFlow(
  page: Page,
  item: ReplayItem,
  repoRoot: string,
  steps: FlowStep[],
): Promise<FlowStep[]> {
  const absPath = resolve(repoRoot, item.flow.modulePath);
  const mod = (await import(pathToFileURL(absPath).href)) as Record<string, unknown>;

  if (item.flow.kind === "named") {
    const fn = mod[item.flow.exportName];
    if (typeof fn !== "function") {
      throw new Error(`flow_export_missing:${item.flow.exportName}`);
    }
    const flowArgs = item.flow.args ?? [];
    if (item.flow.exportName === "topics") {
      return (await (fn as (p: Page, bot: string) => Promise<FlowStep[]>)(
        page,
        flowArgs[0] ?? "",
      )) as FlowStep[];
    }
    if (
      item.flow.exportName === "header" ||
      item.flow.exportName === "routineFixes" ||
      item.flow.exportName === "routineCheckNoise"
    ) {
      return (await (fn as (p: Page, a: readonly string[]) => Promise<FlowStep[]>)(
        page,
        flowArgs,
      )) as FlowStep[];
    }
    return (await (fn as (p: Page) => Promise<FlowStep[]>)(page)) as FlowStep[];
  }

  const defaultFn = mod.default;
  if (typeof defaultFn !== "function") {
    throw new Error(`flow_default_export_missing:${item.flow.modulePath}`);
  }
  const step: FlowStepFn = async (name, run) => {
    try {
      const result = await run();
      steps.push({
        name,
        ok: true,
        ...(typeof result === "string" ? { detail: result.slice(0, 2000) } : {}),
        shot: await page.shot(name),
      });
    } catch (error) {
      steps.push({
        name,
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
        shot: await page.shot(`${name}-failed`).catch(() => undefined),
      });
    }
  };
  const secret = (variable: string) => {
    const value = process.env[variable];
    if (!value) throw new Error(`missing_env:${variable}`);
    return value;
  };
  const scriptEnv: FlowScriptEnv & {
    fillSecret(labelKey: string, variable: string): Promise<void>;
    typeSecret(variable: string): Promise<void>;
  } = {
    args: [...(item.flow.args ?? [])],
    async fillSecret(labelKey, variable) {
      await page.fill(labelKey, secret(variable));
    },
    async typeSecret(variable) {
      const ok = await page.eval<boolean>(`(() => {
        const el = document.activeElement;
        if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(secret(variable))});
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`);
      if (!ok) throw new Error("no_focused_text_field");
    },
  };
  await (defaultFn as (p: Page, s: FlowStepFn, e: typeof scriptEnv) => Promise<void>)(
    page,
    step,
    scriptEnv,
  );
  return steps;
}

async function retainScreenshots(
  stagingDir: string,
  outDir: string,
  itemId: string,
  steps: readonly FlowStep[],
): Promise<{ screenshots: string[]; stepResults: ReplayStepResult[] }> {
  const destDir = join(outDir, "screenshots", itemId);
  const files = await readdir(stagingDir).catch(() => []);
  const pngs = files.filter((file) => file.endsWith(".png")).sort();
  const screenshots: string[] = [];
  if (pngs.length) {
    await mkdir(destDir, { recursive: true, mode: 0o700 });
    for (const file of pngs) {
      const target = join(destDir, file);
      await cp(join(stagingDir, file), target);
      screenshots.push(relative(outDir, target).replace(/\\/g, "/"));
    }
  }
  const stepResults: ReplayStepResult[] = steps.map((s) => {
    const fileName = s.shot ? s.shot.split(/[\\/]/).pop() : undefined;
    const retained =
      fileName && pngs.includes(fileName) ? `screenshots/${itemId}/${fileName}` : undefined;
    return {
      name: s.name,
      ok: s.ok,
      ...(s.detail ? { detail: s.detail } : {}),
      ...(retained ? { screenshot: retained } : {}),
    };
  });
  return { screenshots, stepResults };
}

async function runSingleItem(input: {
  item: ReplayItem;
  platform: SupportedPlatform;
  buildPath?: string;
  outDir: string;
  keepScreenshots: boolean;
  approvalMetrics?: boolean;
  signal: AbortSignal;
}): Promise<ReplayItemResult> {
  const { item, platform, buildPath, outDir } = input;
  const started = performance.now();
  const itemSignal = AbortSignal.any([
    input.signal,
    AbortSignal.timeout(item.timeoutMs ?? DEFAULT_ITEM_TIMEOUT_MS),
  ]);
  // Short random env name keeps `<envDir>/d/background-runtime/owner.sock` well under 100 bytes.
  const shortTag = sanitizeEnvName(`rp-${randomBytes(3).toString("hex")}`);
  const envDir = defaultEnvRoot(platform, process.env, homedir(), shortTag);
  const dataDir = pathLib(platform).join(envDir, "d");
  const stagingShots = join(envDir, "shots");
  const fakeLogDir = join(envDir, "fake-llm");

  let fakeLlm: Awaited<ReturnType<typeof startFakeLlm>> | undefined;
  let startAttempted = false;
  let cdp: Cdp | undefined;
  let page: Page | undefined;
  let rawSteps: FlowStep[] = [];
  let failureReason: string | undefined;
  let consoleErrors: string[] = [];
  let finalSteps: ReplayStepResult[] = [];
  let finalScreenshots: string[] = [];
  let approvalMetrics: ApprovalMetrics | undefined;
  let approvalMetricsError: "unavailable" | undefined;

  try {
    await mkdir(stagingShots, { recursive: true, mode: 0o700 });
    const scenario = await loadScenario(item.scenario);
    fakeLlm = await startFakeLlm({
      port: 0,
      scenario,
      logDirectory: fakeLogDir,
    });

    await seedIsolatedDataDir({
      dataDir,
      fixture: item.fixture,
      fakeLlmUrl: fakeLlm.url,
      signal: itemSignal,
    });

    startAttempted = true;
    const manifest = await startTestEnv({
      name: shortTag,
      envDir,
      buildPath,
      signal: itemSignal,
    });

    cdp =
      platform === "darwin"
        ? await Cdp.attachOwned(
            readCdpIdentityFile(manifest.cdpIdentityFile, manifest.cdpPort),
            itemSignal,
          )
        : await Cdp.attach(manifest.cdpPort, 60_000);
    page = new Page(cdp, stagingShots, { signal: itemSignal });
    await page.start({
      waitForApp: item.waitForApp ?? true,
      focus: item.tags.includes("popup-audit"),
    });

    rawSteps = await executeFlow(page, item, projectRoot, rawSteps);
    consoleErrors = [...page.errors];

    const failedSteps = rawSteps.filter((step) => !step.ok);
    if (failedSteps.length > 0) {
      failureReason = `step_failed:${failedSteps[0]?.name}${failedSteps[0]?.detail ? ` (${failedSteps[0].detail})` : ""}`;
    } else if (consoleErrors.length > 0) {
      failureReason = `console_errors:${consoleErrors.length}`;
    }
  } catch (error) {
    failureReason = error instanceof Error ? error.message : String(error);
    if (page) {
      consoleErrors = [...page.errors];
      await page.shot("fatal-failure").catch(() => {
        // Renderer may already be unavailable when capturing the final failure screenshot.
      });
    }
  } finally {
    if (input.approvalMetrics) {
      try {
        if (!page) throw new Error("replay_not_started");
        approvalMetrics = readApprovalMetrics(dataDir);
      } catch {
        // A run without a readable audit cannot establish that there were zero cards.
        approvalMetricsError = "unavailable";
      }
    }
    page?.dispose();
    cdp?.close();
    const failed = Boolean(failureReason);
    let screenshots: string[] = [];
    let stepResults: ReplayStepResult[] = [];
    if (failed || input.keepScreenshots) {
      try {
        const retained = await retainScreenshots(stagingShots, outDir, item.id, rawSteps);
        screenshots = retained.screenshots;
        stepResults = retained.stepResults;
      } catch {
        // Best-effort failure screenshot copy must never mask the primary failure or skip teardown.
        stepResults = rawSteps.map((s) => ({
          name: s.name,
          ok: s.ok,
          ...(s.detail ? { detail: s.detail } : {}),
        }));
      }
    } else {
      // Passing items discard screenshots completely so reports stay compact and fast to review.
      await rm(stagingShots, { recursive: true, force: true }).catch(() => {
        // Directory will also be removed by test-env --stop --purge below.
      });
      stepResults = rawSteps.map((s) => ({
        name: s.name,
        ok: s.ok,
        ...(s.detail ? { detail: s.detail } : {}),
      }));
    }

    let cleanupError: string | undefined;
    if (fakeLlm) {
      await fakeLlm.stop().catch((error) => {
        cleanupError = error instanceof Error ? error.message : String(error);
      });
    }
    try {
      const stopped = startAttempted && (await stopTestEnv({ name: shortTag, envDir }));
      if (!stopped) await rm(envDir, { recursive: true, force: true });
    } catch (error) {
      cleanupError ??= error instanceof Error ? error.message : String(error);
    }
    if (cleanupError) {
      failureReason = failureReason
        ? `${failureReason}; cleanup_error:${cleanupError}`
        : `cleanup_error:${cleanupError}`;
    }

    // Store finalized step/screenshot state on the closure for return below.
    finalSteps = stepResults;
    finalScreenshots = screenshots;
  }

  return {
    id: item.id,
    title: item.title,
    tags: item.tags,
    scenario: item.scenario,
    flowPath: item.flow.modulePath,
    status: failureReason ? "failed" : "passed",
    durationMs: Math.round(performance.now() - started),
    ...(failureReason ? { reason: failureReason } : {}),
    ...(approvalMetrics ? { approvalMetrics } : {}),
    ...(approvalMetricsError ? { approvalMetricsError } : {}),
    consoleErrors,
    steps: finalSteps,
    screenshots: finalScreenshots,
  };
}

export async function executeReplayRun(input: {
  items: readonly ReplayItem[];
  only: readonly string[];
  buildPath?: string;
  outDir: string;
  keepScreenshots: boolean;
  approvalMetrics?: boolean;
  timeoutMs: number;
  signal: AbortSignal;
  onItemComplete: (result: ReplayItemResult) => void;
}): Promise<ReplayReport> {
  const platform = currentSupportedPlatform();
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const runSignal = AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs)]);
  const results: ReplayItemResult[] = [];

  for (const item of input.items) {
    if (runSignal.aborted) {
      results.push({
        id: item.id,
        title: item.title,
        tags: item.tags,
        scenario: item.scenario,
        flowPath: item.flow.modulePath,
        status: "skipped",
        durationMs: 0,
        reason: "run_aborted_or_timed_out",
        consoleErrors: [],
        steps: [],
        screenshots: [],
      });
      continue;
    }
    const result = await runSingleItem({
      item,
      platform,
      buildPath: input.buildPath,
      outDir: input.outDir,
      keepScreenshots: input.keepScreenshots,
      approvalMetrics: input.approvalMetrics,
      signal: runSignal,
    });
    results.push(result);
    input.onItemComplete(result);
  }

  const report: ReplayReport = {
    version: 1,
    runId: randomUUID(),
    platform,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
    buildPath: input.buildPath ?? "(auto-detected under apps/desktop/dist)",
    only: [...input.only],
    outDir: input.outDir,
    summary: {
      total: results.length,
      passed: results.filter((r) => r.status === "passed").length,
      failed: results.filter((r) => r.status === "failed").length,
      skipped: results.filter((r) => r.status === "skipped").length,
    },
    items: results,
  };

  await writeReplayReport(input.outDir, report, input.keepScreenshots);
  return report;
}
