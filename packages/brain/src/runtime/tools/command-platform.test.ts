import { expect, it } from "vitest";
import { commandScanGuidance } from "./command-guidance.ts";
import { commandDescription } from "./tools.ts";

it("gives commands the local target's actual default shell", () => {
  for (const platform of ["darwin", "linux"] as const) {
    const desc = commandDescription(platform);
    expect(desc).toContain("/bin/bash");
    expect(desc).not.toMatch(/powershell|LASTEXITCODE/iu);
    expect(commandScanGuidance("zh", false, platform)).toContain("/bin/bash");
  }
  expect(commandDescription("win32")).toContain("PowerShell 5.1");
  expect(commandDescription("win32", true)).toContain("POSIX sh");
  expect(commandDescription(undefined)).toContain("Verify its platform");
  expect(commandDescription(undefined)).not.toMatch(/PowerShell|\/bin\/bash/iu);
});
