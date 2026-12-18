export type SupportedPlatform = "darwin" | "win32" | "linux";

export type BrowserChoice = "auto" | "chrome" | "edge" | "chromium" | "brave" | "none";

export type NativeBrowserKind = "chrome" | "edge" | "chromium" | "brave";

export type CommandAction = "start" | "stop" | "status" | "collect-logs";

export type NativeHostMode = "isolated-profile" | "isolated-unregistered" | "windows-hkcu-opt-in";

export interface ParsedCliOptions {
  action: CommandAction;
  name: string;
  envDir?: string;
  dataDir?: string;
  buildPath?: string;
  runPackage: boolean;
  port?: number;
  browserPort?: number;
  browser: BrowserChoice;
  browserBin?: string;
  extensionDir?: string;
  allowWinNativeHostRegistry: boolean;
  fresh: boolean;
  clean: boolean;
  purge: boolean;
  dryRun: boolean;
  json: boolean;
  platformOverride?: SupportedPlatform;
  waitMs: number;
  help: boolean;
}

export interface StagedApp {
  stagedRoot: string;
  executable: string;
  resourcesDir: string;
  helperNode?: string;
  nativeHostEntry?: string;
  sourcePath: string;
  sourceKind: string;
}

export interface ProcessObservation {
  pid: number;
  startedAt: string;
  executable: string;
}

export interface ProcessRecord {
  pid: number;
  startedAt?: string;
  executable: string;
  role: "app" | "owner" | "utility" | "browser";
}

export type TerminateOutcome = "exited" | "already_exited" | "identity_mismatch" | "failed";

export interface NativeHostPlan {
  hostName: string;
  launcherPath: string;
  launcherContent: string;
  manifestPath: string;
  manifestContent: string;
  mode: NativeHostMode;
  winRegistryKey?: string;
  warning?: string;
}

export interface BrowserPlan {
  kind: NativeBrowserKind;
  executable: string;
  profileDir: string;
  cdpPort: number;
  cdpUrl: string;
  extensionDir: string;
  needsExtensionBuild: boolean;
  args: string[];
  nativeHost: NativeHostPlan;
}

export interface EnvPlan {
  action: CommandAction;
  platform: SupportedPlatform;
  name: string;
  envId: string;
  envDir: string;
  appDir: string;
  dataDir: string;
  logsDir: string;
  aliveFile: string;
  envFile: string;
  cdpIdentityFile: string;
  cdpPort: number;
  cdpUrl: string;
  runPackage: boolean;
  buildSource: string;
  stagedApp: StagedApp;
  appArgs: string[];
  appEnvOverrides: Record<string, string>;
  browser?: BrowserPlan;
  uiDriveCommand: string;
  warnings: string[];
}

export interface AliveBrowserRecord extends ProcessRecord {
  role: "browser";
  kind: NativeBrowserKind;
  profileDir: string;
  cdpPort: number;
  cdpUrl: string;
  extensionDir: string;
  extensionId?: string;
  nativeHostMode: NativeHostMode;
  manifestPath: string;
  winRegistryKey?: string;
}

export interface AliveState {
  version: 1;
  envId: string;
  name: string;
  platform: SupportedPlatform;
  startedAt: string;
  envDir: string;
  appDir: string;
  dataDir: string;
  logsDir: string;
  cdpPort: number;
  cdpUrl: string;
  app: ProcessRecord;
  browser?: AliveBrowserRecord;
}

export interface EnvManifest {
  version: 1;
  status: "running" | "stopped";
  envId: string;
  name: string;
  platform: SupportedPlatform;
  startedAt: string;
  stoppedAt?: string;
  envDir: string;
  appDir: string;
  dataDir: string;
  logsDir: string;
  aliveFile: string;
  cdpIdentityFile: string;
  cdpPort: number;
  cdpUrl: string;
  uiDriveCommand: string;
  buildSource: string;
  stagedApp: StagedApp;
  app: ProcessRecord;
  browser?: AliveBrowserRecord;
  warnings: string[];
}

export interface OwnerProcessSnapshot {
  pid: number;
  utilityPid: number | null;
}

export interface PlatformAdapter {
  readonly platform: SupportedPlatform;
  describeBuildSource(buildPath: string): Promise<{ kind: string; resolvedPath: string }>;
  planStagedApp(sourcePath: string, appDir: string, sourceKind?: string): StagedApp;
  stageBuild(sourcePath: string, appDir: string, signal: AbortSignal): Promise<StagedApp>;
  detectBrowser(
    choice: Exclude<BrowserChoice, "none">,
    customBin?: string,
  ): Promise<{ kind: NativeBrowserKind; executable: string } | undefined>;
  observeProcess(pid: number, signal: AbortSignal): Promise<ProcessObservation | undefined>;
  isProcessRunning(record: ProcessRecord, signal: AbortSignal): Promise<boolean>;
  terminateProcess(
    record: ProcessRecord,
    options: { gracefulTimeoutMs: number; signal: AbortSignal },
  ): Promise<TerminateOutcome>;
  registerWinNativeHost?(
    key: string,
    manifestPath: string,
    envDir: string,
    signal: AbortSignal,
  ): Promise<void>;
  unregisterWinNativeHost?(
    key: string,
    manifestPath: string,
    signal: AbortSignal,
  ): Promise<boolean>;
}
