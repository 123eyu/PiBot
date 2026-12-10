import { execFile } from "node:child_process";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "@pibot/observability";
import { z } from "zod";
import { MAC_SIGNING_STATE_FILE } from "./mac-signing-probe.ts";

export const MacSigningKindSchema = z.enum([
  "developer_id",
  "apple_development",
  "other",
  "unsigned",
]);
export type MacSigningKind = z.infer<typeof MacSigningKindSchema>;

const MacSigningStateSchema = z.strictObject({
  lastKind: MacSigningKindSchema,
  pendingNotice: z.boolean(),
  dismissed: z.boolean(),
});
type MacSigningState = z.infer<typeof MacSigningStateSchema>;

/** Extracts the enclosing `.app` bundle path from a macOS executable path. */
export function macBundlePath(execPath: string): string | undefined {
  const end = execPath.indexOf(".app/");
  return end < 0 ? undefined : execPath.slice(0, end + 4);
}

/** Classifies `codesign --display --verbose=2` stderr into a signing kind. */
export function classifyMacSignature(stderr: string): MacSigningKind {
  if (/^Signature=adhoc$/m.test(stderr)) return "unsigned";
  const authority = /^Authority=(.+)$/m.exec(stderr)?.[1]?.trim();
  if (!authority) return "unsigned";
  if (authority.startsWith("Developer ID Application:")) return "developer_id";
  if (authority.startsWith("Apple Development:")) return "apple_development";
  return "other";
}

/**
 * Determines the running macOS app bundle's signing kind off the UI thread.
 * Fails closed to `"unsigned"` on error, timeout or abort.
 */
export function readMacSigningKind(bundle: string, signal?: AbortSignal): Promise<MacSigningKind> {
  if (signal?.aborted) return Promise.resolve("unsigned");
  return new Promise<MacSigningKind>((resolve) => {
    execFile(
      "/usr/bin/codesign",
      ["--display", "--verbose=2", bundle],
      {
        timeout: 10_000,
        killSignal: "SIGKILL",
        maxBuffer: 256 * 1024,
        env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
        signal,
      },
      (error, _stdout, stderr) => {
        // An unsigned bundle, missing binary or timeout exits non-zero; treat as unsigned.
        resolve(error ? "unsigned" : classifyMacSignature(stderr));
      },
    );
  });
}

/**
 * Tracks the last seen macOS signing kind in `dataDir` and decides whether to show the one-time
 * notarized-signature transition notice.
 */
export function createMacSigningTracker(options: {
  dataDir: string;
  priorPreNotarizedData: boolean;
  logger: Pick<Logger, "info" | "warn">;
}) {
  const path = join(options.dataDir, MAC_SIGNING_STATE_FILE);
  let state: MacSigningState | undefined;
  let writeChain: Promise<void> = Promise.resolve();

  const persist = (next: MacSigningState) => {
    state = next;
    const serialized = JSON.stringify(next);
    const job = writeChain.then(async () => {
      const temporary = `${path}.tmp`;
      try {
        await writeFile(temporary, serialized, { mode: 0o600 });
        await rename(temporary, path);
      } catch {
        // Best-effort persistence: never fail startup if the state file cannot be written.
        options.logger.warn(
          JSON.stringify({ module: "updates", event: "mac_signing_state_write_failed" }),
        );
      }
    });
    writeChain = job;
    return job;
  };

  return {
    async record(kind: MacSigningKind): Promise<boolean> {
      let previous: MacSigningState | undefined;
      let unreadable = false;
      try {
        const raw = await readFile(path, "utf8");
        previous = MacSigningStateSchema.parse(JSON.parse(raw));
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
          unreadable = true;
          options.logger.warn(
            JSON.stringify({ module: "updates", event: "mac_signing_state_unreadable" }),
          );
        }
      }
      let next: MacSigningState;
      if (previous) {
        const pendingNotice =
          !previous.dismissed &&
          kind === "developer_id" &&
          (previous.pendingNotice || previous.lastKind === "apple_development");
        next = {
          lastKind: kind,
          pendingNotice,
          dismissed: previous.dismissed,
        };
      } else if (unreadable) {
        next = { lastKind: kind, pendingNotice: false, dismissed: false };
      } else {
        next = {
          lastKind: kind,
          pendingNotice: kind === "developer_id" && options.priorPreNotarizedData,
          dismissed: false,
        };
      }
      options.logger.info(
        JSON.stringify({
          module: "updates",
          event: "mac_signing_checked",
          kind,
          previousKind: previous?.lastKind ?? null,
          priorData: options.priorPreNotarizedData,
          showNotice: next.pendingNotice,
        }),
      );
      await persist(next);
      return next.pendingNotice;
    },
    async dismiss(): Promise<void> {
      const next: MacSigningState = {
        lastKind: state?.lastKind ?? "developer_id",
        pendingNotice: false,
        dismissed: true,
      };
      await persist(next);
    },
  };
}
