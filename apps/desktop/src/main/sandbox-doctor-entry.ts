import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { linuxIsolationRemedy } from "@pibot/execution";
import {
  type SandboxDiagnosticRow,
  sandboxDiagnosticMarkdown,
  sandboxDoctor,
} from "@pibot/execution/sandbox-doctor";
import {
  createTranslator,
  isolationReasonText,
  resolveLanguage,
  toBuiltinLanguage,
} from "@pibot/i18n";

/**
 * On Ubuntu 24.04 (`apparmor_restrict_unprivileged_userns=1`), the recommended AppArmor profile
 * covers `pi-bot-bin` rather than a general Node binary. When `--sandbox-doctor` runs on the
 * bundled `resources/bin/node` helper without a matching profile, userns fails for the helper even
 * when in-app isolation under `pi-bot-bin` works. Detect that exact mismatch so we report an
 * honest inconclusive status instead of a false FAIL.
 */
async function isUnconfinedLinuxHelperNode(env: Readonly<NodeJS.ProcessEnv>): Promise<boolean> {
  if (process.platform !== "linux" || process.versions.electron) return false;
  if (!env.PIBOT_APP_BINARY && !process.execPath.endsWith("/resources/bin/node")) return false;
  try {
    const restricted = (
      await readFile("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8")
    ).trim();
    if (restricted !== "1") return false;
  } catch {
    return false;
  }
  for (const attrPath of ["/proc/self/attr/apparmor/current", "/proc/self/attr/current"]) {
    try {
      const current = (await readFile(attrPath, "utf8")).trim();
      return current === "unconfined" || current.startsWith("unconfined ");
    } catch {
      // Older kernels only expose /proc/self/attr/current.
    }
  }
  return false;
}

/** Print the host-side remedy because the doctor also runs without a graphical session. */
function sandboxRepairText(
  rows: readonly SandboxDiagnosticRow[],
  env: Readonly<NodeJS.ProcessEnv>,
): string {
  const language = resolveLanguage(
    "system",
    env.LC_ALL ?? env.LC_MESSAGES ?? env.LANG ?? env.LANGUAGE ?? "",
  );
  const translate = createTranslator(language);
  const builtin = toBuiltinLanguage(language);
  const notes: string[] = [];
  if (rows.some((row) => row.reason === "linux_helper_node_unconfined")) {
    notes.push(
      builtin === "zh"
        ? "\n说明 (linux_helper_node_unconfined)\n此诊断命令通过内置 Node（resources/bin/node）直接运行，不在主程序（pi-bot-bin）的 AppArmor 规则下，因此无法在这里判断应用内的命令隔离是否正常。应用本身在 pi-bot-bin 下运行；请直接启动 Pi Bot 查看，或在应用里打开「设置 › 权限」确认。"
        : "\nNote (linux_helper_node_unconfined)\n--sandbox-doctor runs on the bundled helper Node (resources/bin/node), outside the AppArmor profile for pi-bot-bin, so it cannot judge from here whether in-app command isolation works. Start Pi Bot normally (which checks isolation under pi-bot-bin) or check Settings › Permissions inside the app.",
    );
  }
  const reasons = [
    ...new Set(rows.filter((row) => row.status === "failed").map((row) => row.reason)),
  ];
  const repairs = reasons.flatMap((reason) => {
    const remedy =
      process.platform === "linux" && reason !== "sandbox_dependencies_or_runtime_unavailable"
        ? linuxIsolationRemedy(reason)
        : undefined;
    const text = remedy?.[builtin] ?? isolationReasonText(reason, translate);
    return text ? [`\n${builtin === "zh" ? "修复办法" : "Fix"} (${reason})\n${text}`] : [];
  });
  const combined = [...notes, ...repairs];
  return combined.length ? `${combined.join("\n")}\n` : "";
}

/** Before normal startup: never creates an owner, a window or a database writer. */
export async function startSandboxDoctor(env: Readonly<NodeJS.ProcessEnv>, resourcesDir?: string) {
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  const timer = setTimeout(interrupt, 120_000);
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    process.stdout.write(
      "Pi Bot 沙箱自检 / Sandbox doctor\n固定诊断规则（仅 example.com）；不读取或改变应用设置。 / Fixed diagnostic profile (example.com only); app settings are not read or changed.\n",
    );
    if (process.platform === "win32")
      process.stdout.write(
        "Windows：命令无隔离，保护/拒绝检查跳过。 / Windows: commands are unisolated; containment checks are skipped.\n",
      );
    const rawRows = await sandboxDoctor({
      platform: process.platform,
      env,
      systemHome: homedir(),
      tempDir: tmpdir(),
      resourcesDir,
      signal: stop.signal,
    });
    const rows =
      rawRows[0]?.status === "failed" &&
      rawRows[0].reason === "linux_userns_restricted" &&
      (await isUnconfinedLinuxHelperNode(env))
        ? [
            {
              ...rawRows[0],
              status: "inconclusive" as const,
              reason: "linux_helper_node_unconfined",
            },
            ...rawRows.slice(1),
          ]
        : rawRows;
    process.stdout.write(sandboxDiagnosticMarkdown(rows));
    process.stdout.write(sandboxRepairText(rows, env));
    return rows.some((row) => row.status === "failed") ? 1 : 0;
  } catch {
    // Neither thrown paths nor native command errors belong in the shareable report.
    process.stderr.write("沙箱自检未完成 / Sandbox doctor incomplete\n");
    return 1;
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}
