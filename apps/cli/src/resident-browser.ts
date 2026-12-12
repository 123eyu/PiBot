// The Bot browser of a resident host: headless Chromium behind the same host methods the desktop
// background process serves, on an in-process host peer (validated both ways like the desktop's).
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { BrainHost } from "@pibot/brain-app";
import {
  browserViewClient,
  createBotBrowsers,
  createBrowserFrames,
  createHeadlessBrowserPlatform,
  type HeadlessLaunch,
  registerBrowserHost,
  registerBrowserViewHost,
  rulesGuard,
} from "@pibot/browser/host";
import {
  type ChromiumInstall,
  downloadHeadlessShell,
  findChromium,
  headlessShellRelease,
  launchChromium,
} from "@pibot/execution/chromium";
import { htmlTextInWorker } from "@pibot/execution/html-text";
import {
  checkedUrl,
  checkProxyTarget,
  isPublicAddress,
  publicAddresses,
} from "@pibot/execution/web-address";
import { createLogger } from "@pibot/observability";
import {
  createPeer,
  HostMethods,
  type Params,
  type Result,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol";
import type { ResidentBrowserStatus } from "@pibot/remote-contract";
import { createRedactor, withNamedRedaction } from "@pibot/secrets";
import { portPair } from "./port-pair.ts";

export interface ResidentBrowserOptions {
  dataDir: string;
  platform: NodeJS.Platform;
  arch: string;
  env: Readonly<NodeJS.ProcessEnv>;
  /** PIBOT_CHROMIUM_PATH, read by the entry point. */
  operatorPath?: string;
  /** PIBOT_CHROMIUM_NO_SANDBOX=1, read by the entry point: containers without user namespaces. */
  noSandbox: boolean;
  /** Whether this process runs as root (Chromium then refuses its own sandbox). */
  root: boolean;
  languages: readonly string[];
  locale: string;
}

type HostCallMethods = typeof HostMethods;

/**
 * Status, consent download and the brain-facing ports. Every page action still arrives through
 * the brain's policy gate first; this host only enforces the rules the brain pushed.
 */
export async function createResidentBrowser(options: ResidentBrowserOptions) {
  const redactor = withNamedRedaction(createRedactor());
  const logger = createLogger({ dir: join(options.dataDir, "logs", "browser-host"), redactor });
  let install: ChromiumInstall | undefined;
  let status: ResidentBrowserStatus = { state: "unavailable", reason: "chromium_exited" };
  const release = headlessShellRelease(options.platform, options.arch);
  const detect = async () => {
    const found = await findChromium({
      platform: options.platform,
      arch: options.arch,
      dataDir: options.dataDir,
      env: options.env,
      ...(options.operatorPath ? { operatorPath: options.operatorPath } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    if ("install" in found) {
      install = found.install;
      status =
        options.root && !options.noSandbox
          ? { state: "unavailable", reason: "chromium_root_needs_no_sandbox" }
          : {
              state: "ready",
              source: found.install.source,
              ...(found.install.version ? { version: found.install.version } : {}),
              sandbox: !options.noSandbox,
            };
    } else if (found.missing === "download" && release)
      status = { state: "needs_download", version: release.version, bytes: release.bytes };
    else
      status = {
        state: "unavailable",
        reason: found.missing === "download" ? "chromium_unsupported_platform" : found.missing,
      };
    logger.info(
      JSON.stringify({
        module: "resident-browser",
        event: "detected",
        state: status.state,
        ...("reason" in status ? { reason: status.reason } : {}),
        ...("source" in status ? { source: status.source } : {}),
      }),
    );
  };
  await detect();

  const launch: HeadlessLaunch = async ({ userDataDir, args }) => {
    const current = install;
    if (!current || status.state !== "ready")
      throw new RpcError(
        RpcErrorCodes.unsupported,
        status.state === "needs_download" ? "browser_needs_download" : "browser_unavailable",
      );
    const process = await launchChromium({
      install: current,
      userDataDir,
      platform: options.platform,
      home: homedir(),
      tempDir: tmpdir(),
      args,
      noSandbox: options.noSandbox,
    });
    // A browser that dies at once (no sandbox, missing libraries) says why on the status line.
    void Promise.race([process.exited, delay(10_000, undefined, { ref: false })]).then((exit) => {
      if (!exit?.reason || exit.reason === "chromium_exited") return;
      status = { state: "unavailable", reason: exit.reason as never };
      logger.warn(
        JSON.stringify({ module: "resident-browser", event: "launch_failed", reason: exit.reason }),
      );
    });
    return process;
  };

  const platform = createHeadlessBrowserPlatform({
    launch,
    version: () => install?.version,
    platform: options.platform,
    languages: options.languages,
    locale: options.locale,
    address: { checkedUrl, checkProxyTarget, publicAddresses, isPublicAddress },
    htmlText: htmlTextInWorker,
  });
  const browsers = createBotBrowsers({
    platform,
    profileDir: (botId, groupId) =>
      groupId
        ? join(options.dataDir, "groups", groupId, "browsers", botId)
        : join(options.dataDir, "bots", botId, "browser"),
    groupProfilesDir: (groupId) => join(options.dataDir, "groups", groupId, "browsers"),
    redact: redactor.redact,
    registerSecret: (value: string, handle?: string) => {
      try {
        redactor.addNamed("BROWSER_SECRET", value, handle);
      } catch {
        throw new RpcError(RpcErrorCodes.invalidParams, "secret_redaction_budget_exceeded");
      }
    },
    keyframesDir: (botId, recordingId) =>
      join(options.dataDir, "bots", botId, "teach", recordingId),
    guard: rulesGuard,
    logger,
  });
  const frames = createBrowserFrames({ browsers, transport: undefined, logger });

  // The same host table and wrapper shape as the desktop's background process: the peer validates
  // params and results with the shared zod schemas, errors are logged by code only.
  const [hostPort, brainPort] = portPair();
  const hostPeer = createPeer(hostPort, { methods: HostMethods, events: {} });
  const brainPeer = createPeer(brainPort, { methods: HostMethods, events: {} });
  const lifetime = new AbortController();
  function handle<K extends keyof HostCallMethods>(
    method: K,
    action: (
      params: Params<HostCallMethods, K>,
      signal: AbortSignal,
    ) => Promise<Result<HostCallMethods, K>>,
  ) {
    hostPeer.handle(method, async (params, context) => {
      if (status.state !== "ready" && method !== "host.browser.status")
        throw new RpcError(
          RpcErrorCodes.unsupported,
          status.state === "needs_download" ? "browser_needs_download" : "browser_unavailable",
        );
      try {
        return await action(params, AbortSignal.any([lifetime.signal, context.signal]));
      } catch (error) {
        if (error instanceof RpcError) logger.warn(`host RPC ${method} code=${error.code}`);
        // The type only (never the message, which may carry a page address or a path).
        else
          logger.error(
            `host RPC ${method} error=${error instanceof Error ? error.name : typeof error}`,
          );
        throw error;
      }
    });
  }
  registerBrowserHost(handle as never, { browsers, guard: rulesGuard }, logger);
  registerBrowserViewHost(handle as never, { browsers, frames }, logger);

  const host: Pick<BrainHost, "browser" | "browserView"> = {
    browser: {
      call: (method, params, signal) =>
        brainPeer.call(method, params, { signal, timeoutMs: 120_000 }),
    },
    browserView: browserViewClient((method, params, callOptions) =>
      brainPeer.call(method, params, callOptions),
    ),
  };

  let installing: Promise<ResidentBrowserStatus> | undefined;
  return {
    host,
    status: () => status,
    /** The person agreed on the phone: fetch the pinned shell, verify it, then use it. */
    install(signal: AbortSignal) {
      if (status.state !== "needs_download") return Promise.resolve(status);
      installing ??= (async () => {
        status = { state: "downloading" };
        logger.info(JSON.stringify({ module: "resident-browser", event: "download_started" }));
        try {
          await downloadHeadlessShell({
            dataDir: options.dataDir,
            platform: options.platform,
            arch: options.arch,
            signal,
          });
          logger.info(JSON.stringify({ module: "resident-browser", event: "download_finished" }));
          await detect();
        } catch (error) {
          const reason =
            error instanceof Error && /^chromium_/.test(error.message)
              ? error.message
              : "chromium_download_failed";
          logger.warn(
            JSON.stringify({ module: "resident-browser", event: "download_failed", reason }),
          );
          status = release
            ? {
                state: "needs_download",
                version: release.version,
                bytes: release.bytes,
                failed: true,
              }
            : { state: "unavailable", reason: "chromium_unsupported_platform" };
        }
        return status;
      })().finally(() => {
        installing = undefined;
      });
      return installing;
    },
    async dispose() {
      lifetime.abort();
      browsers.dispose?.();
      await platform.dispose();
      hostPeer.dispose();
      brainPeer.dispose();
    },
  };
}
