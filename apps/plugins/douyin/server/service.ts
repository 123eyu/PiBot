// The plugin's runtime state: platform support, pinned install, serialized CLI queue and audit.
import {
  PinnedBinaryInstaller,
  PinnedInstallError,
  type PinnedInstallerOptions,
  type PinnedInstallFailure,
  type PluginAuditEvent,
  type PluginHost,
} from "@pibot/plugin-sdk";
import { type DouyinOperation, type DouyinResult, runDouyin } from "./cli.ts";
import {
  DOUYIN_CLI_VERSION,
  DOUYIN_RUNTIME_NAME,
  douyinArchiveSpec,
  douyinSupport,
} from "./release.ts";

/** Fixed English guidance for the Bot; nothing the CLI prints reaches the model. */
const HINTS: Record<string, string> = {
  douyin_platform_unsupported: "Douyin's official program does not support this computer.",
  douyin_device_sdk_unsupported:
    "Douyin's official program cannot sign in on Linux ARM computers (its device component is unavailable there).",
  douyin_linux_pending:
    "The Douyin connection is not available on Linux in this Pi Bot version yet.",
  douyin_needs_outside_sandbox:
    "Douyin's official program cannot sign in inside Pi Bot's sandbox. Ask the person to open Connections → Douyin → details → Advanced, turn on \"Run outside the sandbox (as you)\", and confirm in the system dialog. Nothing runs until they do.",
  douyin_interactive_login_required:
    "Douyin QR sign-in requires an interactive chat window (it cannot run inside a routine or background task). Ask the person to sign in directly in chat.",
  douyin_download_failed:
    "Pi Bot could not download Douyin's program. Ask the person to check the network and try again.",
  douyin_checksum_mismatch:
    "The downloaded program did not match the official checksum, so it was deleted and nothing ran. Try again later.",
  douyin_archive_invalid:
    "The downloaded Douyin package had unexpected contents, so Pi Bot refused it and ran nothing.",
  douyin_install_changed:
    "The Douyin program on disk changed since Pi Bot installed it, so it was not run. Tell the person plainly to disconnect and reconnect Douyin (which deletes the altered copy and re-verifies a fresh download).",
  AUTH_REQUIRED:
    "Douyin sign-in is missing or expired. Tell the person plainly and offer to call douyin_login to show a fresh QR code.",
  AUTH_EXPIRED: "The sign-in QR code expired. Offer a new sign-in with douyin_login.",
  AUTH_DENIED: "The person declined the sign-in in the Douyin app.",
  AUTH_NO_PENDING: "No sign-in is waiting. Call douyin_login to start one.",
  AUTH_REFRESH_FAILED:
    "Douyin could not renew the sign-in just now; usually temporary. Ask the person to try again shortly, no new QR scan needed.",
  AUTH_DEVICE_UNAVAILABLE:
    "Douyin's program could not read this computer's device information, which every sign-in needs. On macOS this happens inside the sandbox: ask the person to turn on \"Run outside the sandbox (as you)\" for Douyin in Connections.",
  AUTH_DEVICE_CHANGED: "This computer's identity changed for Douyin. Call douyin_login with force.",
  AUTH_PENDING_CONFLICT:
    "A Douyin sign-in is already waiting for confirmation. Let it finish or cancel it first.",
  REQUEST_TIMEOUT: "Douyin did not answer in time. Try again later.",
  REQUEST_FAILED: "Pi Bot could not reach Douyin. Ask the person to check the network.",
  WRITE_OUTCOME_UNKNOWN: "Douyin did not confirm the result. Check before doing anything again.",
};

const INSTALL_REASON: Record<PinnedInstallFailure, string> = {
  download_failed: "douyin_download_failed",
  checksum_mismatch: "douyin_checksum_mismatch",
  archive_invalid: "douyin_archive_invalid",
  install_changed: "douyin_install_changed",
};

export const failure = (reason: string) => ({
  ok: false,
  reason,
  hint: HINTS[reason] ?? `Douyin returned an error (${reason}). Tell the person it did not work.`,
});

export class Blocked extends Error {}

export interface DouyinService {
  readonly platform: NodeJS.Platform;
  readonly installer: PinnedBinaryInstaller | undefined;
  stateDir(): string | undefined;
  run(operation: DouyinOperation, signal: AbortSignal): Promise<DouyinResult>;
  idle(): Promise<unknown>;
  disconnect(signal: AbortSignal): Promise<{ ok: true; signedOut: boolean; hint: string }>;
}

export function createDouyinService(options: {
  platform?: NodeJS.Platform;
  arch?: string;
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  host?: Pick<PluginHost, "audit">;
  installerOptions?: Omit<PinnedInstallerOptions, "onAudit" | "env">;
}): DouyinService {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const dataDir = options.dataDir ?? env.CLAUDE_PLUGIN_DATA;
  const support = douyinSupport(platform, arch);

  const emitAudit = async (input: {
    kind: "changed" | "called";
    event: PluginAuditEvent;
    operation?: string;
    resultCode?: string;
    durationMs?: number;
  }) => {
    try {
      await options.host?.audit(input);
    } catch {
      // Audit delivery failures never crash tool calls or bypass security checks.
    }
  };

  const installer =
    support.supported && dataDir
      ? new PinnedBinaryInstaller(
          dataDir,
          DOUYIN_RUNTIME_NAME,
          DOUYIN_CLI_VERSION,
          support.release,
          douyinArchiveSpec(support.release.binary),
          platform,
          {
            ...options.installerOptions,
            env,
            onAudit: ({ event, resultCode }) => emitAudit({ kind: "changed", event, resultCode }),
          },
        )
      : undefined;

  async function ready(signal: AbortSignal) {
    if (!support.supported) throw new Blocked(support.reason);
    if (!installer) throw new Blocked("douyin_needs_outside_sandbox");
    try {
      return (await installer.status(signal)) ?? (await installer.ensure(signal));
    } catch (error) {
      if (error instanceof PinnedInstallError) throw new Blocked(INSTALL_REASON[error.reason]);
      throw error;
    }
  }

  async function runNow(operation: DouyinOperation, signal: AbortSignal): Promise<DouyinResult> {
    const installed = await ready(signal);
    const started = performance.now();
    try {
      const result = await runDouyin(installed, operation, platform, signal, env);
      await emitAudit({
        kind: "called",
        event: "runtime_operation",
        operation: operation.kind,
        resultCode: result.ok ? "ok" : result.code,
        durationMs: Math.round(performance.now() - started),
      });
      return result;
    } catch (error) {
      await emitAudit({
        kind: "called",
        event: "runtime_operation",
        operation: operation.kind,
        resultCode: signal.aborted ? "cancelled" : "error",
        durationMs: Math.round(performance.now() - started),
      });
      throw error;
    }
  }

  /** One CLI process at a time: sign-in polling and reads share the keychain entry and temp dir. */
  let queue: Promise<unknown> = Promise.resolve();
  const run = (operation: DouyinOperation, signal: AbortSignal): Promise<DouyinResult> => {
    const next = queue.then(
      () => runNow(operation, signal),
      () => runNow(operation, signal),
    );
    queue = next.catch(() => undefined);
    return next;
  };

  return {
    platform,
    installer,
    stateDir: () => installer?.stateDir,
    run,
    idle: () => queue,
    async disconnect(signal: AbortSignal) {
      let signedOut = false;
      if (installer && (await installer.status(signal).catch(() => undefined)))
        signedOut = (await run({ kind: "logout" }, signal).catch(() => ({ ok: false }))).ok;
      await queue;
      await installer?.remove();
      await emitAudit({
        kind: "changed",
        event: "runtime_disconnected",
        resultCode: signedOut ? "signed_out" : "removed_only",
      });
      return {
        ok: true,
        signedOut,
        hint: signedOut
          ? "Signed out of Douyin and deleted Pi Bot's downloaded program and state."
          : "Deleted Pi Bot's downloaded program and state; signing out was not possible, so a sign-in may remain in the system keychain until it expires.",
      };
    },
  };
}
