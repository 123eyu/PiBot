import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractFile } from "@electron/asar";
import { assertLicensesCover } from "./third-party-licenses.ts";

const SOURCE = fileURLToPath(new URL("../../../../THIRD_PARTY_NOTICES", import.meta.url));

/**
 * Every package carries Pi Bot's own list of third-party software and the licences of Electron and
 * Chromium. `electron` is the folder those two are in: the packager puts them beside the program on
 * Windows and Linux; on macOS they come from the installed Electron, into the app's Resources.
 */
export function verifyNotices(resources: string, electron: string) {
  assert.equal(
    readFileSync(join(resources, "licenses", "THIRD_PARTY_NOTICES.txt"), "utf8"),
    readFileSync(SOURCE, "utf8"),
    "The packaged third-party notices are not the repository's",
  );
  assertLicensesCover(
    JSON.parse(
      extractFile(
        join(resources, "app.asar"),
        join("out", "third-party-dependencies.json"),
      ).toString(),
    ),
    join(resources, "licenses", "THIRD_PARTY_LICENSES.txt"),
  );
  for (const name of ["LICENSE.electron.txt", "LICENSES.chromium.html"])
    assert(
      existsSync(join(electron, name)),
      `Missing ${name} in the package. On macOS it comes from node_modules/electron/dist: install Electron first.`,
    );
  assert.match(
    readFileSync(join(electron, "LICENSE.electron.txt"), "utf8"),
    /Electron contributors/,
    "Missing Electron licence",
  );
  assert(
    readFileSync(join(electron, "LICENSES.chromium.html")).byteLength > 1_000_000,
    "Missing Chromium licences",
  );
}
