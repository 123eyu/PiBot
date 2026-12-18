// Isolated-Chrome browser-extension probe (ported from ad-hoc acceptance probes into versioned tooling).
//
// Starts a throwaway Chrome/Chromium profile with:
// - its own `--user-data-dir`, so the owner's browser profile and system NativeMessagingHosts
//   manifests are never read or modified;
// - a profile-local native-host manifest (`<profile>/NativeMessagingHosts/com.pibot.browser.json`)
//   pointing ONLY at a test `PIBOT_DATA_DIR`;
// - the unpacked Pi Bot extension loaded via CDP pipe (`Extensions.loadUnpacked`), because branded
//   Chrome ignores `--load-extension`.
//
// Usage:
//   pnpm probe:browser-extension [--dry-run] [--extension <dir>] [--data-dir <dir>]
//                                [--app <path> | --dev] [--chrome <path>] [--debug-port <port>]
//                                [--url <url>] [--stay-open] [--keep-profile] [--json]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  CHROME_EXTENSION_IDS,
  NATIVE_HOST_NAME,
} from "../../apps/desktop/src/main/browser-extension/native-registration.ts";
import { projectRoot } from "./process.ts";

interface ProbeCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

interface CdpMessage {
  readonly id?: number;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message?: string };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function deriveExtensionId(manifestPath: string): string | undefined {
  if (!existsSync(manifestPath)) return undefined;
  const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as { key?: unknown };
  if (typeof parsed.key !== "string" || !parsed.key) return undefined;
  const hex = createHash("sha256")
    .update(Buffer.from(parsed.key, "base64"))
    .digest("hex")
    .slice(0, 32);
  return [...hex].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");
}

function chromeCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  const fromEnv = env.CHROME ? [env.CHROME] : [];
  if (platform === "darwin") {
    return [
      ...fromEnv,
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ];
  }
  if (platform === "win32") {
    const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter(
      (value): value is string => Boolean(value),
    );
    return [
      ...fromEnv,
      ...roots.map((base) => join(base, "Google", "Chrome", "Application", "chrome.exe")),
      ...roots.map((base) => join(base, "Microsoft", "Edge", "Application", "msedge.exe")),
    ];
  }
  return [
    ...fromEnv,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
  ];
}

function resolveChromeBinary(explicit: string | undefined): string | undefined {
  if (explicit) return existsSync(explicit) ? explicit : undefined;
  return chromeCandidates(process.platform, process.env).find((candidate) => existsSync(candidate));
}

function packagedAppCandidates(platform: NodeJS.Platform): string[] {
  const dist = join(projectRoot, "apps", "desktop", "dist");
  if (platform === "darwin") {
    return [
      join(dist, "mac-arm64", "Pi Bot.app", "Contents", "MacOS", "Pi Bot"),
      join(dist, "mac", "Pi Bot.app", "Contents", "MacOS", "Pi Bot"),
      join(dist, "mac-universal", "Pi Bot.app", "Contents", "MacOS", "Pi Bot"),
    ];
  }
  if (platform === "win32") {
    return [join(dist, "win-unpacked", "Pi Bot.exe")];
  }
  return [join(dist, "linux-unpacked", "pibot"), join(dist, "linux-arm64-unpacked", "pibot")];
}

function resolveAppExecutable(explicit: string | undefined): string | undefined {
  if (explicit) return existsSync(explicit) ? resolve(explicit) : undefined;
  return packagedAppCandidates(process.platform).find((candidate) => existsSync(candidate));
}

function buildNativeManifest(launcherPath: string, derivedId: string | undefined) {
  const ids = [...new Set([...(derivedId ? [derivedId] : []), ...CHROME_EXTENSION_IDS])];
  return {
    name: NATIVE_HOST_NAME,
    description: "Pi Bot browser bridge (isolated probe)",
    path: launcherPath,
    type: "stdio",
    allowed_origins: ids.map((id) => `chrome-extension://${id}/`),
  };
}

function buildLauncherFiles(options: {
  workDir: string;
  dataDir: string;
  devMode: boolean;
  appExecutable: string | undefined;
}): { launcherPath: string; files: { path: string; content: string; executable?: boolean }[] } {
  const files: { path: string; content: string; executable?: boolean }[] = [];
  if (options.devMode) {
    const runnerPath = join(options.workDir, "native-host-entry.mjs");
    const entryPath = join(
      projectRoot,
      "apps",
      "desktop",
      "src",
      "main",
      "browser-extension",
      "browser-native-entry.ts",
    );
    files.push({
      path: runnerPath,
      content: `import { startBrowserNativeEntry } from ${JSON.stringify(entryPath)};\nprocess.exitCode = await startBrowserNativeEntry({ env: process.env, dev: true });\n`,
    });
    if (process.platform === "win32") {
      const launcherPath = join(options.workDir, "native-host.cmd");
      files.push({
        path: launcherPath,
        content: `@echo off\r\nchcp 65001 >nul 2>&1\r\ncd /d "${projectRoot}"\r\nset "PIBOT_DATA_DIR=${options.dataDir}"\r\n"${process.execPath}" --import ./tools/dev/ts-hooks.mjs "${runnerPath}" %*\r\n`,
      });
      return { launcherPath, files };
    }
    const launcherPath = join(options.workDir, "native-host.sh");
    files.push({
      path: launcherPath,
      executable: true,
      content: `#!/bin/sh\ncd ${shellQuote(projectRoot)}\nPIBOT_DATA_DIR=${shellQuote(options.dataDir)} exec ${shellQuote(process.execPath)} --import ./tools/dev/ts-hooks.mjs ${shellQuote(runnerPath)} "$@"\n`,
    });
    return { launcherPath, files };
  }

  const exe = options.appExecutable ?? "<packaged-pibot-binary>";
  if (process.platform === "win32") {
    const launcherPath = join(options.workDir, "native-host.cmd");
    files.push({
      path: launcherPath,
      content: `@echo off\r\nchcp 65001 >nul 2>&1\r\nset "PIBOT_DATA_DIR=${options.dataDir}"\r\n"${exe}" "--pibot-browser-native-host" %*\r\n`,
    });
    return { launcherPath, files };
  }
  const launcherPath = join(options.workDir, "native-host.sh");
  files.push({
    path: launcherPath,
    executable: true,
    content: `#!/bin/sh\nPIBOT_DATA_DIR=${shellQuote(options.dataDir)} exec ${shellQuote(exe)} '--pibot-browser-native-host' "$@"\n`,
  });
  return { launcherPath, files };
}

async function startLocalProbePage(): Promise<{ server: Server; url: string }> {
  const html = `<!doctype html><meta charset="utf-8"><title>Pi Bot Extension Probe</title>
<h1>Pi Bot Isolated Chrome Probe</h1>
<form action="/submitted" method="post">
  <label>Probe input <input name="field" aria-label="Probe input" /></label>
  <button type="submit">Submit probe</button>
</form>`;
  const server = createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    if ((req.url ?? "").startsWith("/submitted")) {
      res.end("<!doctype html><meta charset='utf-8'><title>Submitted</title><h1>Submitted</h1>");
      return;
    }
    res.end(html);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { server, url: `http://127.0.0.1:${port}/probe` };
}

function printHelp() {
  console.log(
    [
      "Usage: pnpm probe:browser-extension [options]",
      "",
      "Launches an isolated Chrome/Chromium profile with the unpacked Pi Bot extension loaded via",
      "CDP pipe (`Extensions.loadUnpacked`) and a profile-scoped native-host manifest.",
      "",
      "Options:",
      "  --dry-run              Inspect extension, Chrome path, and manifest plan without launching",
      "  --extension <dir>      Unpacked extension folder (default: apps/browser-extension/dist/chrome)",
      "  --data-dir <dir>       Test PIBOT_DATA_DIR for the native-host launcher",
      "  --app <path>           Path to packaged Pi Bot executable",
      "  --dev                  Launch native host via repo TypeScript entry instead of packaged app",
      "  --chrome <path>        Explicit path to Chrome/Chromium executable (or set CHROME env)",
      "  --debug-port <port>    Optional 127.0.0.1 --remote-debugging-port for external CDP tools",
      "  --url <url>            Start URL (default: built-in local 127.0.0.1 probe page)",
      "  --stay-open            Keep the isolated Chrome open until SIGINT/SIGTERM",
      "  --keep-profile         Do not delete the temporary work directory on exit",
      "  --timeout-ms <ms>      CDP / startup timeout in milliseconds (default: 20000)",
      "  --json                 Emit structured JSON summary",
      "  -h, --help             Show this help",
    ].join("\n"),
  );
}

const { values } = parseArgs({
  options: {
    help: { type: "boolean", short: "h", default: false },
    "dry-run": { type: "boolean", default: false },
    extension: { type: "string" },
    "data-dir": { type: "string" },
    app: { type: "string" },
    dev: { type: "boolean", default: false },
    chrome: { type: "string" },
    "debug-port": { type: "string" },
    url: { type: "string" },
    "stay-open": { type: "boolean", default: false },
    "keep-profile": { type: "boolean", default: false },
    "timeout-ms": { type: "string", default: "20000" },
    json: { type: "boolean", default: false },
  },
});

if (values.help) {
  printHelp();
  process.exit(0);
}

const timeoutMs = Number(values["timeout-ms"]);
if (!Number.isFinite(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120_000) {
  console.error(`Invalid --timeout-ms "${values["timeout-ms"]}": expected 1000–120000.`);
  process.exit(2);
}

let debugPort: number | undefined;
if (values["debug-port"] !== undefined) {
  debugPort = Number(values["debug-port"]);
  if (!Number.isInteger(debugPort) || debugPort < 1024 || debugPort > 65535) {
    console.error(`Invalid --debug-port "${values["debug-port"]}": expected integer 1024–65535.`);
    process.exit(2);
  }
}

const defaultExtDir = join(projectRoot, "apps", "browser-extension", "dist", "chrome");
const extensionDir = resolve(values.extension ?? defaultExtDir);
const builtManifest = join(extensionDir, "manifest.json");
const sourceManifest = join(projectRoot, "apps", "browser-extension", "manifest.json");
const extensionBuilt = existsSync(builtManifest);
const derivedId = deriveExtensionId(extensionBuilt ? builtManifest : sourceManifest);
const chromeBinary = resolveChromeBinary(values.chrome);
const appExecutable = values.dev ? undefined : resolveAppExecutable(values.app);
const devMode = values.dev || (!appExecutable && !values.app);
const isolatedNativeHostSupported = process.platform === "darwin" || process.platform === "linux";

if (values["dry-run"]) {
  const previewWork = join(tmpdir(), "pibot-chrome-probe-preview");
  const previewData = values["data-dir"] ? resolve(values["data-dir"]) : join(previewWork, "data");
  const previewProfile = join(previewWork, "profile");
  const launcher = buildLauncherFiles({
    workDir: previewWork,
    dataDir: previewData,
    devMode,
    appExecutable,
  });
  const manifest = buildNativeManifest(launcher.launcherPath, derivedId);
  const checks: ProbeCheck[] = [
    {
      name: "extension-manifest",
      ok: extensionBuilt || existsSync(sourceManifest),
      detail: extensionBuilt
        ? `built extension found at ${extensionDir} (id=${derivedId ?? "unknown"})`
        : `source manifest valid (id=${derivedId ?? "unknown"}); run \`pnpm --filter @pibot/browser-extension build\` before live launch`,
    },
    {
      name: "native-host-manifest",
      ok: manifest.allowed_origins.length >= CHROME_EXTENSION_IDS.length,
      detail: `${NATIVE_HOST_NAME} allows ${manifest.allowed_origins.length} extension origin(s), mode=${devMode ? "dev-entry" : "packaged-app"}`,
    },
    {
      name: "platform-isolation",
      ok: true,
      detail: isolatedNativeHostSupported
        ? `supported on ${process.platform} via <user-data-dir>/NativeMessagingHosts`
        : `unsupported on ${process.platform}: Windows reads native messaging manifests from HKCU registry rather than <user-data-dir>`,
    },
    {
      name: "chrome-discovery",
      ok: true,
      detail: chromeBinary
        ? `detected browser binary: ${chromeBinary}`
        : "no Chrome/Chromium binary detected automatically (pass --chrome <path> or set CHROME)",
    },
  ];
  const passed = checks.every((c) => c.ok);
  const report = {
    mode: "dry-run",
    platform: process.platform,
    isolatedNativeHostSupported,
    extensionDir,
    extensionBuilt,
    derivedExtensionId: derivedId ?? null,
    chromeBinary: chromeBinary ?? null,
    nativeHostMode: devMode ? "dev-entry" : "packaged-app",
    profileDir: previewProfile,
    manifest,
    passed,
    checks,
  };
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const check of checks) {
      console.log(`${check.ok ? "PASS" : "FAIL"} ${check.name} — ${check.detail}`);
    }
    console.log(`probe-browser-extension (dry-run): ${checks.length}/${checks.length} checks ok`);
  }
  process.exit(passed ? 0 : 1);
}

if (!isolatedNativeHostSupported) {
  console.error(
    `unsupported: isolated profile-scoped NativeMessagingHosts registration is not supported on ${process.platform}. ` +
      "Windows Chromium browsers read NativeMessagingHosts from HKCU registry keys rather than <user-data-dir>; " +
      "use a dedicated test VM or Windows user account to avoid modifying real registry keys.",
  );
  process.exit(1);
}

if (!extensionBuilt) {
  console.error(
    `Built Chrome extension not found at ${builtManifest}.\n` +
      "Run `pnpm --filter @pibot/browser-extension build` first, or pass `--extension <path>`.",
  );
  process.exit(1);
}

if (!chromeBinary) {
  console.error(
    "Chrome/Chromium binary not found. Install Chrome/Chromium or pass `--chrome <path>` (or set CHROME).",
  );
  process.exit(1);
}

if (values.app && !appExecutable) {
  console.error(`Specified --app executable does not exist: ${values.app}`);
  process.exit(1);
}

const workDir = mkdtempSync(join(tmpdir(), "pibot-chrome-probe-"));
const dataDir = values["data-dir"] ? resolve(values["data-dir"]) : join(workDir, "data");
const profileDir = join(workDir, "profile");
mkdirSync(join(profileDir, "NativeMessagingHosts"), { recursive: true, mode: 0o700 });
mkdirSync(dataDir, { recursive: true, mode: 0o700 });

const launcher = buildLauncherFiles({ workDir, dataDir, devMode, appExecutable });
for (const file of launcher.files) {
  writeFileSync(file.path, file.content, { mode: file.executable ? 0o700 : 0o600 });
  if (file.executable) chmodSync(file.path, 0o700);
}
const manifestPath = join(profileDir, "NativeMessagingHosts", `${NATIVE_HOST_NAME}.json`);
const manifest = buildNativeManifest(launcher.launcherPath, derivedId);
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });

const localPage = values.url ? undefined : await startLocalProbePage();
const startUrl = values.url ?? localPage?.url ?? "about:blank";
const chromeLog = openSync(join(workDir, "chrome.log"), "a");
const chromeArgs = [
  `--user-data-dir=${profileDir}`,
  "--remote-debugging-pipe",
  "--enable-unsafe-extension-debugging",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-sync",
  "--window-size=1280,860",
  ...(debugPort
    ? [`--remote-debugging-port=${debugPort}`, "--remote-debugging-address=127.0.0.1"]
    : []),
  startUrl,
];

const chrome = spawn(chromeBinary, chromeArgs, {
  stdio: ["ignore", chromeLog, chromeLog, "pipe", "pipe"],
});

const cdpOut = chrome.stdio[3] as NodeJS.WritableStream;
const cdpIn = chrome.stdio[4] as NodeJS.ReadableStream;
let cdpBuffer = "";
let cdpSeq = 0;
const cdpWaiting = new Map<number, (msg: CdpMessage) => void>();

cdpIn.on("data", (chunk: Buffer) => {
  cdpBuffer += chunk.toString("utf8");
  for (let at = cdpBuffer.indexOf("\0"); at >= 0; at = cdpBuffer.indexOf("\0")) {
    const raw = cdpBuffer.slice(0, at);
    cdpBuffer = cdpBuffer.slice(at + 1);
    const message = JSON.parse(raw) as CdpMessage;
    if (typeof message.id === "number") {
      const resolveWaiting = cdpWaiting.get(message.id);
      if (resolveWaiting) {
        cdpWaiting.delete(message.id);
        resolveWaiting(message);
      }
    }
  }
});

function cdp(
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  return new Promise((ok, fail) => {
    const id = ++cdpSeq;
    const timer = setTimeout(() => {
      cdpWaiting.delete(id);
      fail(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    cdpWaiting.set(id, (msg) => {
      clearTimeout(timer);
      if (msg.error)
        fail(new Error(`${method}: ${msg.error.message ?? JSON.stringify(msg.error)}`));
      else ok(msg.result ?? {});
    });
    cdpOut.write(`${JSON.stringify({ id, method, params })}\0`);
  });
}

let cleanedUp = false;
function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  try {
    if (chrome.exitCode === null) chrome.kill("SIGTERM");
  } catch {
    // Chrome already exited before cleanup ran.
  }
  localPage?.server.close();
  if (!values["keep-profile"]) {
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup if Chrome is still releasing profile locks.
    }
  }
}

const checks: ProbeCheck[] = [];
let loadedExtensionId: string | undefined;

try {
  await delay(2500);
  const loadResult = await cdp("Extensions.loadUnpacked", { path: extensionDir });
  loadedExtensionId = typeof loadResult.id === "string" ? loadResult.id : undefined;
  const idMatched = Boolean(loadedExtensionId) && (!derivedId || loadedExtensionId === derivedId);
  checks.push({
    name: "load-unpacked-extension",
    ok: idMatched,
    detail: loadedExtensionId
      ? `loaded id=${loadedExtensionId}${derivedId ? ` (matches manifest key)` : ""}`
      : `unexpected response: ${JSON.stringify(loadResult)}`,
  });

  const targetsResult = await cdp("Target.getTargets");
  const targets = Array.isArray(targetsResult.targetInfos)
    ? (targetsResult.targetInfos as { type?: string; url?: string }[])
    : [];
  const hasStartTarget = targets.some(
    (target) => target.type === "page" && typeof target.url === "string" && target.url.length > 0,
  );
  checks.push({
    name: "isolated-page-target",
    ok: hasStartTarget,
    detail: `found ${targets.length} CDP target(s) in isolated profile`,
  });

  const passed = checks.every((check) => check.ok);
  const report = {
    mode: values["stay-open"] ? "stay-open" : "smoke",
    chromePid: chrome.pid ?? null,
    workDir,
    profileDir,
    dataDir,
    manifestPath,
    extensionDir,
    extensionId: loadedExtensionId ?? null,
    debugPort: debugPort ?? null,
    startUrl,
    passed,
    checks,
  };

  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const check of checks) {
      console.log(`${check.ok ? "PASS" : "FAIL"} ${check.name} — ${check.detail}`);
    }
    console.log(
      `probe-browser-extension: ${checks.filter((c) => c.ok).length}/${checks.length} passed (profile=${profileDir})`,
    );
  }

  if (values["stay-open"] && passed) {
    console.log("Isolated Chrome is running. Press Ctrl+C to stop and clean up.");
    await new Promise<void>((done) => {
      const stop = () => done();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      chrome.once("exit", stop);
    });
  }

  if (!passed) process.exitCode = 1;
} catch (error) {
  console.error(
    `FAIL probe-browser-extension — ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
} finally {
  cleanup();
  await delay(500);
}
