import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createCuaLoader } from "@pibot/computer";
import type {
  CuaDriverLike,
  EmbeddedCuaDriverHostLike,
  EmbeddedDriverConnection,
} from "@trycua/cua-driver";
import { app, systemPreferences } from "electron";
import { createMacCuaOwner } from "./mac-cua-owner.ts";

/** Which driver program answers. */
export interface MacCuaProgram {
  /** Of the file it was started from; signing a package changes it. */
  sha256: string;
  /** Whether the running program itself offers `repeat` on press_key; the official 0.71.1 does not. */
  repeat: boolean;
}

async function describeProgram(binary: string, driver: CuaDriverLike): Promise<MacCuaProgram> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(binary), hash);
  const listed: unknown = JSON.parse(await driver.listToolsJson());
  const tools = Array.isArray(listed) ? listed : (listed as { tools?: unknown } | null)?.tools;
  if (!Array.isArray(tools)) throw new Error("cua_tools_unreadable");
  const press = tools.find((tool) => tool?.name === "press_key");
  const schema = press?.inputSchema ?? press?.input_schema;
  if (!schema?.properties) throw new Error("cua_tools_unreadable");
  return { sha256: hash.digest("hex"), repeat: schema.properties.repeat !== undefined };
}

/** Imported only in the Electron owner, after whenReady; never in GUI or brain. */
export function createMacCuaRuntime(options: {
  invalidate(): void;
  release(): Promise<void>;
  failed(code: string, error: unknown): void;
  /** Once per started program, after the first connection to it. */
  program?(program: MacCuaProgram): void;
}) {
  const loader = createCuaLoader();
  let host: EmbeddedCuaDriverHostLike | undefined;
  // Development uses the same pinned, prepared resource; never the system PATH or open.
  const binary = app.isPackaged
    ? join(process.resourcesPath, "cua-driver")
    : join(app.getAppPath(), "out/native-resources", `mac-${process.arch}`, "cua-driver");
  let described: EmbeddedDriverConnection | undefined;
  const getHost = async () => {
    if (host) return host;
    const sdk = await loader.load();
    host = sdk.EmbeddedCuaDriverHost.withOptions(
      sdk.EmbeddedDriverHostOptions.new({
        binaryPath: binary,
        hostBundleId: "app.pibot.desktop",
        startupTimeoutMs: 15_000n,
        shutdownTimeoutMs: 15_000n,
        permissionMode: sdk.EmbeddedPermissionMode.Standard,
        approveSessionPolicy: false,
        dangerouslyBypassApprovals: false,
        // The SDK only forwards an allowlist (telemetry / update switches below) and clears the
        // rest of the environment; any other name, e.g. CUA_DRIVER_DISABLE_RUN_SCRIPT, makes
        // withOptions throw Configuration and the daemon never starts. run_script stays out of
        // reach through the client whitelist (CUA_TOOL_WHITELIST).
        environment: [
          { name: "CUA_DRIVER_RS_TELEMETRY_ENABLED", value: "false" },
          { name: "CUA_TELEMETRY_ENABLED", value: "false" },
          { name: "CUA_DRIVER_RS_UPDATE_CHECK", value: "false" },
        ],
        inheritStderr: false,
        noOverlay: true,
      }),
    );
    return host;
  };
  const owner = createMacCuaOwner<EmbeddedDriverConnection>({
    ...options,
    async permissions() {
      if (!app.isReady()) throw new Error("cua_owner_before_ready");
      // Polled every 2 s. The SDK's requestMacOSPermissions shows the system prompt on each call,
      // so an untrusted app (e.g. after a reinstall changed its signature) was prompted endlessly;
      // these checks never prompt, and the settings pages are opened from the UI instead.
      const accessibility = systemPreferences.isTrustedAccessibilityClient(false);
      const screenRecording = systemPreferences.getMediaAccessStatus("screen") === "granted";
      return { accessibility, screenRecording, required: accessibility && screenRecording };
    },
    start: async () => (await getHost()).start(),
    restart: async () => (await getHost()).restart(),
    stop: async () => {
      await host?.stop();
    },
    destroy: () => {
      if (host && "uniffiDestroy" in host && typeof host.uniffiDestroy === "function")
        host.uniffiDestroy();
      host = undefined;
    },
    async watch(connection, exited, signal) {
      await host?.waitForExit(connection.generation, { signal });
      if (!signal.aborted) exited();
    },
  });
  return {
    ...owner,
    get permissions() {
      return owner.permissions;
    },
    async connect(sdk: Awaited<ReturnType<typeof loader.load>>) {
      const connection = await owner.connection();
      const driver = await sdk.CuaDriver.connect(connection.socketPath);
      if (options.program && described !== connection) {
        described = connection;
        // Never awaited: neither the wait nor a failure may hold up the first action.
        void describeProgram(binary, driver).then(options.program, (error: unknown) =>
          options.failed("cua_program_unknown", error),
        );
      }
      return driver;
    },
  };
}
