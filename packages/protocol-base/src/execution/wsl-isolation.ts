import { z } from "zod";

const distroName = z
  .string()
  .min(1)
  .max(256)
  .refine((name) => !/[\p{Cc}\p{Cf}]/u.test(name));
const choice = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("managed") }),
  z.strictObject({ kind: z.literal("existing"), name: distroName }),
]);
const reason = z.enum([
  "wsl_platform_unsupported",
  "wsl_feature_disabled",
  "wsl_kernel_missing",
  "wsl_virtualization_unavailable",
  "wsl_unavailable",
  "wsl_unresponsive",
  "wsl_arch_unsupported",
  "wsl_busy",
  "wsl_cancelled",
  "wsl_confirmation_required",
  "wsl_state_invalid",
  "wsl_distribution_not_found",
  "wsl_distribution_v1",
  "wsl_distribution_conflict",
  "wsl_distribution_not_initialized",
  "wsl_distribution_unsupported",
  "wsl_download_failed",
  "wsl_checksum_mismatch",
  "wsl_import_failed",
  "wsl_initialize_failed",
  "wsl_tools_failed",
  "wsl_unregister_failed",
  "wsl_path_unsupported",
  "wsl_install_denied",
  "wsl_install_failed",
  "wsl_restart_required",
  "wsl_checks_failed",
]);
const check = z.enum([
  "windowsExecutablesBlocked",
  "otherMountsHidden",
  "networkIsolated",
  "filesystemPermissions",
]);
const confirm = z.literal(true);

const winNativeReason = z.enum([
  "win_sandbox_platform_unsupported",
  "win_sandbox_binary_missing",
  "win_sandbox_runtime_missing",
  "win_sandbox_not_installed",
  "win_sandbox_reinstall_required",
  "win_sandbox_seclogon_disabled",
  "win_sandbox_wfp_inactive",
  "win_sandbox_uac_cancelled",
  "win_sandbox_uac_timeout",
  "win_sandbox_no_admin",
  "win_sandbox_install_failed",
  "win_sandbox_uninstall_failed",
  "win_sandbox_in_use",
  "win_sandbox_probe_failed",
  "win_sandbox_stage_failed",
  "win_sandbox_busy",
  "win_sandbox_confirmation_required",
]);
export type WinNativeSandboxReason = z.infer<typeof winNativeReason>;

export const WinNativeSandboxStatusSchema = z.strictObject({
  supported: z.boolean(),
  installed: z.boolean(),
  active: z.boolean(),
  needsReinstall: z.boolean(),
  dismissed: z.boolean(),
  busy: z.boolean(),
  seclogon: z
    .enum(["ok", "running", "stopped-manual", "stopped-auto", "disabled", "missing", "cannot-read"])
    .optional(),
  wfpState: z.enum(["installed", "absent", "cannot-read", "loopback-mismatch"]).optional(),
  reason: winNativeReason.optional(),
  problem: winNativeReason.optional(),
});
export type WinNativeSandboxStatus = z.infer<typeof WinNativeSandboxStatusSchema>;

export const WslProgressSchema = z.strictObject({
  phase: z.enum([
    "enabling",
    "downloading",
    "importing",
    "configuring",
    "verifying",
    "installing_native",
    "uninstalling_native",
  ]),
  percent: z.number().int().min(0).max(100).optional(),
  downloadedBytes: z.number().int().nonnegative().optional(),
  totalBytes: z.number().int().positive().optional(),
  mirror: z.string().max(128).optional(),
});
export type WslProgress = z.infer<typeof WslProgressSchema>;

export const WslStatusSchema = z.strictObject({
  active: z.boolean(),
  offer: z.boolean(),
  dismissed: z.boolean(),
  busy: z.boolean(),
  progress: WslProgressSchema.optional(),
  reboot: z.boolean(),
  available: z.boolean(),
  selection: choice.optional(),
  reason: reason.optional(),
  problem: reason.optional(),
  failedChecks: z.array(check).max(4),
  distributions: z
    .array(
      z.strictObject({
        name: distroName,
        version: z.union([z.literal(1), z.literal(2)]),
        default: z.boolean(),
      }),
    )
    .max(64),
  download: z
    .strictObject({
      version: z.string().max(32),
      bytes: z.number().int().positive(),
      origin: z.literal("dl-cdn.alpinelinux.org"),
    })
    .optional(),
  nativeSandbox: WinNativeSandboxStatusSchema.optional(),
});

export type WslStatus = z.infer<typeof WslStatusSchema>;
export const WslIsolationMethods = {
  "permissions.wslIsolation": {
    params: z.discriminatedUnion("action", [
      z.strictObject({ action: z.literal("status"), refresh: z.literal(true).optional() }),
      z.strictObject({ action: z.literal("enable"), confirm }),
      z.strictObject({ action: z.literal("disable"), confirm }),
      z.strictObject({ action: z.literal("dismiss"), confirm }),
      z.strictObject({ action: z.literal("select"), confirm, choice }),
      z.strictObject({ action: z.literal("installNative"), confirm }),
      z.strictObject({ action: z.literal("uninstallNative"), confirm }),
      z.strictObject({ action: z.literal("dismissNative"), confirm }),
      z.strictObject({ action: z.literal("cancel") }),
    ]),
    result: WslStatusSchema,
    timeoutMs: 130_000,
  },
} as const;

export const WslIsolationEvents = {
  "permissions.wslIsolation.changed": z.strictObject({}),
} as const;
