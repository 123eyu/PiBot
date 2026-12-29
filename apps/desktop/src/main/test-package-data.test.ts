import { join } from "node:path";
import { expect, it } from "vitest";
import { testPackageDataDir } from "./test-package-data.ts";

it("isolates opted-in device builds and ignores invalid profile versions", () => {
  const base = join("home", "Library", "Application Support", "Pi Bot Test");
  expect(testPackageDataDir("home")).toBe(base);
  expect(testPackageDataDir("home", "0.4.1")).toBe(`${base} 041`);
  expect(testPackageDataDir("home", "0.4.11")).toBe(`${base} 0.4.11`);
  expect(testPackageDataDir("home", "../Pi Bot")).toBe(base);
});
