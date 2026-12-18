import { parseArgs } from "node:util";
import { sanitizeEnvName } from "./paths.ts";
import type {
  BrowserChoice,
  CommandAction,
  EnvPlan,
  ParsedCliOptions,
  SupportedPlatform,
} from "./types.ts";

const BROWSER_CHOICES = new Set<BrowserChoice>([
  "auto",
  "chrome",
  "edge",
  "chromium",
  "brave",
  "none",
]);

const PLATFORMS = new Set<SupportedPlatform>(["darwin", "win32", "linux"]);

function parsePort(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(
      `Invalid ${flag} value "${raw}". Expected an integer port between 1024 and 65535.`,
    );
  }
  return port;
}

function parsePositiveInt(raw: string | undefined, flag: string, fallback: number): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid ${flag} value "${raw}". Expected a non-negative integer.`);
  }
  return parsed;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliOptions {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: false,
    options: {
      help: { type: "boolean", short: "h", default: false },
      stop: { type: "boolean", default: false },
      status: { type: "boolean", default: false },
      "collect-logs": { type: "boolean", default: false },
      name: { type: "string", default: "default" },
      dir: { type: "string" },
      "data-dir": { type: "string" },
      build: { type: "string" },
      package: { type: "boolean", default: false },
      port: { type: "string" },
      "browser-port": { type: "string" },
      browser: { type: "string", default: "auto" },
      "no-browser": { type: "boolean", default: false },
      "browser-bin": { type: "string" },
      extension: { type: "string" },
      "allow-win-native-host-registry": { type: "boolean", default: false },
      fresh: { type: "boolean", default: false },
      clean: { type: "boolean", default: false },
      purge: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      platform: { type: "string" },
      "wait-ms": { type: "string" },
    },
  });

  const actionFlags: CommandAction[] = [];
  if (values.stop) actionFlags.push("stop");
  if (values.status) actionFlags.push("status");
  if (values["collect-logs"]) actionFlags.push("collect-logs");
  if (actionFlags.length > 1) {
    throw new Error(
      `Choose only one action flag (${actionFlags.map((a) => `--${a}`).join(", ")}).`,
    );
  }
  const action: CommandAction = actionFlags[0] ?? "start";

  const browserRaw = values["no-browser"] ? "none" : values.browser;
  if (!BROWSER_CHOICES.has(browserRaw as BrowserChoice)) {
    throw new Error(
      `Invalid --browser value "${browserRaw}". Choose one of: auto, chrome, edge, chromium, brave, none.`,
    );
  }

  let platformOverride: SupportedPlatform | undefined;
  if (values.platform !== undefined) {
    if (!PLATFORMS.has(values.platform as SupportedPlatform)) {
      throw new Error(
        `Invalid --platform value "${values.platform}". Choose one of: darwin, win32, linux.`,
      );
    }
    if (!values["dry-run"]) {
      throw new Error("--platform may only be used together with --dry-run.");
    }
    platformOverride = values.platform as SupportedPlatform;
  }

  if ((values.clean || values.purge) && action !== "stop") {
    throw new Error("--clean and --purge may only be used together with --stop.");
  }
  if (values.clean && values.purge) {
    throw new Error("Choose either --clean (keep logs) or --purge (remove entire envDir).");
  }

  return {
    action,
    name: sanitizeEnvName(values.name),
    envDir: values.dir,
    dataDir: values["data-dir"],
    buildPath: values.build,
    runPackage: values.package,
    port: parsePort(values.port, "--port"),
    browserPort: parsePort(values["browser-port"], "--browser-port"),
    browser: browserRaw as BrowserChoice,
    browserBin: values["browser-bin"],
    extensionDir: values.extension,
    allowWinNativeHostRegistry: values["allow-win-native-host-registry"],
    fresh: values.fresh,
    clean: values.clean,
    purge: values.purge,
    dryRun: values["dry-run"],
    json: values.json,
    platformOverride,
    waitMs: parsePositiveInt(values["wait-ms"], "--wait-ms", 30_000),
    help: values.help,
  };
}

export const HELP_TEXT = `pnpm test-env — Start and manage an isolated Pi Bot retest environment (macOS / Windows / Linux)

Usage:
  pnpm test-env [options]                 Stage a test copy, launch it with a fresh PIBOT_DATA_DIR,
                                          bind CDP strictly to 127.0.0.1, and launch an isolated browser.
  pnpm test-env --status [--name <id>]    Inspect live PIDs, CDP reachability, and paths.
  pnpm test-env --collect-logs [--name]   Snapshot app/brain/host/browser logs into <envDir>/logs/.
  pnpm test-env --stop [--name <id>]      Stop ONLY this test copy & test browser by recorded PID/alive.

Options:
  --name <id>                     Environment name (default: "default").
  --dir <path>                    Override environment root directory (never touches real app/user dirs).
  --data-dir <path>               Override PIBOT_DATA_DIR (defaults to <envDir>/d; keeps real HOME/USERPROFILE).
  --build <path>                  Existing build (.app, .dmg, mac-arm64, win-unpacked, linux-unpacked, .AppImage).
  --package                       Run "pnpm --filter @pibot/desktop package --dir" before staging.
  --port <port>                   App CDP port on 127.0.0.1 (default: free port avoiding 9333 & 9336).
  --browser <kind>                Test browser: auto | chrome | edge | chromium | brave | none (default: auto).
  --no-browser                    Skip launching the isolated test browser.
  --browser-bin <path>            Explicit path to Chromium-family browser executable.
  --browser-port <port>           Browser CDP port on 127.0.0.1 (default: free port).
  --extension <path>              Unpacked extension dir (default: apps/browser-extension/dist/chrome).
  --allow-win-native-host-registry
                                  Windows only: opt-in to register isolated native-host manifest in HKCU
                                  (refuses if an existing non-test key is present; removed on --stop).
  --fresh                         Clear test dataDir and isolated browser profile before starting.
  --clean                         With --stop: delete staged app/data/profile after stopping, keep logs/.
  --purge                         With --stop: delete entire <envDir> after stopping.
  --wait-ms <ms>                  Startup wait timeout for app CDP on 127.0.0.1 (default: 30000).
  --dry-run                       Print the full plan without modifying disk, registry, or processes.
  --platform <os>                 With --dry-run: simulate plan for darwin | win32 | linux.
  --json                          Print machine-readable JSON output.
  -h, --help                      Show this help.

Examples:
  pnpm test-env --build apps/desktop/dist/mac-arm64 --dry-run
  pnpm test-env --name retest-1 --build ./PiBot.dmg
  pnpm test-env --name retest-1 --status
  pnpm test-env --name retest-1 --collect-logs
  pnpm test-env --name retest-1 --stop --clean
`;

export function formatPlan(plan: EnvPlan, dryRun: boolean): string {
  const lines = [
    dryRun
      ? `test-env dry-run (${plan.platform}, name=${plan.name})`
      : `test-env started (${plan.platform}, name=${plan.name})`,
    `  env dir:      ${plan.envDir}`,
    `  staged app:   ${plan.stagedApp.stagedRoot}`,
    `  executable:   ${plan.stagedApp.executable}`,
    `  build source: ${plan.buildSource}${plan.runPackage ? " (will run package --dir first)" : ""}`,
    `  data dir:     ${plan.dataDir} (PIBOT_DATA_DIR; real HOME/USERPROFILE preserved)`,
    `  logs dir:     ${plan.logsDir}`,
    `  alive file:   ${plan.aliveFile}`,
    `  app CDP:      ${plan.cdpUrl}`,
    `  ui:drive:     ${plan.uiDriveCommand}`,
  ];
  if (plan.browser) {
    lines.push(
      `  browser:      ${plan.browser.kind} (${plan.browser.executable})`,
      `  browser dir:  ${plan.browser.profileDir}`,
      `  browser CDP:  ${plan.browser.cdpUrl}`,
      `  extension:    ${plan.browser.extensionDir}${plan.browser.needsExtensionBuild ? " (will build @pibot/browser-extension)" : ""}`,
      `  native host:  ${plan.browser.nativeHost.mode} -> ${plan.browser.nativeHost.manifestPath}`,
      `  launcher:     ${plan.browser.nativeHost.launcherPath}`,
    );
    if (plan.browser.nativeHost.winRegistryKey) {
      lines.push(`  win reg key:  ${plan.browser.nativeHost.winRegistryKey}`);
    }
  } else {
    lines.push("  browser:      disabled");
  }
  if (plan.warnings.length) {
    lines.push("  warnings:");
    for (const warning of plan.warnings) lines.push(`    - ${warning}`);
  }
  return lines.join("\n");
}
