import { describe, expect, it, vi } from "vitest";
import { createWindowsBackgroundSecurity } from "./windows-background-security.ts";
import {
  reportWindowsSecurityFailure,
  securityCheckFailure,
  unsafeAncestorFolder,
  WindowsSecurityError,
} from "./windows-security-diagnostics.ts";

const denied = { ok: false, reason: "ancestor_replaceable", ancestorDepth: 2, rightsMask: 64 };
const dataDir = "C:\\private\\data";

describe("Windows runtime folder refusal", () => {
  it.each([64, 262144, 524288, 786496])(
    "reports only ancestor depth and checked rights (%i)",
    (rightsMask) => {
      const error = securityCheckFailure({ ...denied, rightsMask });
      if (!error) throw new Error("expected refusal");
      expect(error.message).toBe(
        "background_windows_security_security_rejected_ancestor_replaceable",
      );
      expect(unsafeAncestorFolder(dataDir, error)).toBe("C:\\private");
      const warn = vi.fn();
      reportWindowsSecurityFailure({ warn }, "create", error, performance.now());
      expect(JSON.parse(warn.mock.calls[0]?.[0])).toEqual({
        module: "background",
        event: "windows_security_failed",
        operation: "create",
        reason: "security_rejected",
        check: "ancestor_replaceable",
        ancestorDepth: 2,
        rightsMask,
        durationMs: expect.any(Number),
      });
    },
  );

  it("counts from the data folder, without guessing beyond the root or for a legacy error", () => {
    const folder = (ancestorDepth: number) =>
      unsafeAncestorFolder(dataDir, securityCheckFailure({ ...denied, ancestorDepth }));
    expect(folder(1)).toBe(dataDir);
    expect(folder(3)).toBe("C:\\");
    expect(folder(4)).toBeUndefined();
    const legacy = securityCheckFailure({ ok: false, reason: "ancestor_replaceable" });
    expect(legacy).toBeInstanceOf(WindowsSecurityError);
    expect(unsafeAncestorFolder(dataDir, legacy)).toBeUndefined();
  });

  it.each([
    { rightsMask: 65 },
    { rightsMask: 0 },
    { rightsMask: 2 ** 32 + 64 },
    { ancestorDepth: 0 },
    { ancestorDepth: 129 },
    { ancestorDepth: 1.5 },
    { path: dataDir },
    { sid: "private" },
    { reason: "listener_missing" },
  ])("rejects unexpected diagnostics without logging worker output", async (patch) => {
    const warn = vi.fn();
    const windows = createWindowsBackgroundSecurity({
      systemRoot: undefined,
      executable: "unused",
      logger: { warn },
      execute: async () => JSON.stringify({ ...denied, ...patch }),
    });
    await expect(windows.file("unused", "unused")).rejects.toThrow(
      "background_windows_security_invalid_result",
    );
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).not.toMatch(/private|ancestorDepth|rightsMask/);
  });
});
