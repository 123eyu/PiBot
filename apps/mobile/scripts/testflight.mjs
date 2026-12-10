import { createPrivateKey, sign } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

// Run only from release CI. This key must be a team App Store Connect API key, not an Apple ID.
const origin = "https://api.appstoreconnect.apple.com";
const bundleId = "space.pibot.app";
const maxNotesLength = 4000;

class ReleaseError extends Error {}

function required(name) {
  const value = process.env[name];
  if (!value) throw new ReleaseError(`Missing ${name}.`);
  return value;
}

function createApi() {
  const key = createPrivateKey(required("APPLE_API_KEY_P8"));
  const kid = required("APPLE_API_KEY_ID");
  const iss = required("APPLE_API_ISSUER");
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  function token() {
    const iat = Math.floor(Date.now() / 1000);
    const message = `${encode({ alg: "ES256", kid, typ: "JWT" })}.${encode({ iss, iat, exp: iat + 600, aud: "appstoreconnect-v1" })}`;
    // JWT ES256 uses the fixed-width R || S signature, not the default DER encoding.
    const signature = sign("sha256", Buffer.from(message), { key, dsaEncoding: "ieee-p1363" });
    return `${message}.${signature.toString("base64url")}`;
  }

  return async (path, { method = "GET", data } = {}) => {
    const url = new URL(path, origin);
    if (url.origin !== origin || !url.pathname.startsWith("/v1/")) {
      throw new ReleaseError("Unexpected App Store Connect pagination URL.");
    }
    // Never follow redirects or print response bodies, which might contain account details.
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(url, {
        method,
        redirect: "error",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        ...(data === undefined ? {} : { body: JSON.stringify({ data }) }),
        signal: AbortSignal.timeout(30_000),
      });
      if (response.ok) return response.status === 204 ? null : await response.json();
      if (method === "GET" && attempt < 4 && (response.status === 429 || response.status >= 500)) {
        await response.body?.cancel();
        await delay(attempt * 5000);
        continue;
      }
      await response.body?.cancel();
      throw new ReleaseError(
        `App Store Connect ${method} ${url.pathname} failed (HTTP ${response.status}).`,
      );
    }
  };
}

async function list(api, path, params = {}) {
  const query = new URLSearchParams(params);
  query.set("limit", "50");
  let next = `${path}?${query}`;
  const items = [];
  while (next) {
    const page = await api(next);
    items.push(...page.data);
    next = page.links?.next;
  }
  return items;
}

function exactlyOne(items, description) {
  if (items.length !== 1) throw new ReleaseError(`Expected exactly one ${description}.`);
  return items[0];
}

function notesFor(version) {
  const notes = JSON.parse(
    readFileSync(new URL(`../../desktop/release-notes/${version}.json`, import.meta.url), "utf8"),
  );
  return [
    ["zh-Hans", notes.zh],
    ["en-US", notes.en],
  ].map(([locale, lines]) => {
    if (
      !Array.isArray(lines) ||
      !lines.length ||
      lines.some((line) => typeof line !== "string" || !line.trim() || line.length > maxNotesLength)
    ) {
      throw new ReleaseError(`Invalid release notes for ${locale}.`);
    }
    // Keep the leading complete entries rather than cutting a sentence or a surrogate pair.
    let whatsNew = "";
    for (const line of lines) {
      const candidate = whatsNew ? `${whatsNew}\n${line.trim()}` : line.trim();
      if (candidate.length > maxNotesLength) break;
      whatsNew = candidate;
    }
    return { locale, whatsNew };
  });
}

function releaseMetadata() {
  const version = required("VERSION");
  const match = /^(0|[1-9]\d?)\.(0|[1-9]\d?)\.(0|[1-9]\d?)$/u.exec(version);
  if (!match) throw new ReleaseError("Invalid release version.");
  for (const path of ["../package.json", "../../desktop/package.json", "../../../package.json"]) {
    const pkg = JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
    if (pkg.version !== version)
      throw new ReleaseError(`Package version does not match release tag: ${path}.`);
  }
  const [, major, minor, patch] = match;
  // Match apps/mobile/app.config.ts, which reserves two digits for each component.
  const base = String(Number(major) * 10000 + Number(minor) * 100 + Number(patch));
  return { version, base, notes: notesFor(version) };
}

function buildsFor(api, app, version, buildNumber) {
  return list(api, "/v1/builds", {
    "filter[app]": app,
    "filter[preReleaseVersion.version]": version,
    "filter[preReleaseVersion.platform]": "IOS",
    ...(buildNumber ? { "filter[version]": buildNumber } : {}),
  });
}

async function internalGroup(api, app) {
  const groups = await list(api, "/v1/betaGroups", { "filter[app]": app });
  const name = required("PIBOT_IOS_INTERNAL_GROUP");
  return exactlyOne(
    groups.filter(
      (group) => group.attributes.name === name && group.attributes.isInternalGroup === true,
    ),
    "configured internal TestFlight group",
  );
}

async function allocate(api, app, { version, base }) {
  // Include expired/failed builds and uploads that have not become a build resource yet, so a
  // retry after an upload (even if the previous run stopped polling) can choose a fresh number.
  const builds = await buildsFor(api, app, version);
  const uploads = await list(api, `/v1/apps/${app}/buildUploads`);
  const numbers = [
    ...builds.map((build) => build.attributes.version),
    ...uploads
      .filter(
        (upload) =>
          upload.attributes.platform === "IOS" &&
          upload.attributes.cfBundleShortVersionString === version,
      )
      .map((upload) => upload.attributes.cfBundleVersion),
  ];
  let highest = 0;
  for (const number of numbers) {
    if (number === base) continue; // Legacy builds before the counter was introduced.
    const [prefix, counter, extra] = String(number).split(".");
    if (prefix !== base || extra !== undefined || !/^[1-9]\d{0,3}$/u.test(counter ?? "")) {
      throw new ReleaseError("Existing iOS build numbers do not follow the expected scheme.");
    }
    highest = Math.max(highest, Number(counter));
  }
  if (highest >= 9999) throw new ReleaseError("iOS build counter exhausted for this version.");
  const counter = highest + 1;
  const buildNumber = `${base}.${counter}`;
  appendFileSync(
    required("GITHUB_ENV"),
    `PIBOT_IOS_BUILD=${counter}\nPIBOT_IOS_BUILD_NUMBER=${buildNumber}\n`,
  );
  console.log(`Allocated iOS ${version} (${buildNumber}).`);
}

async function waitForBuild(api, app, version, buildNumber) {
  const deadline = Date.now() + 45 * 60_000;
  while (Date.now() < deadline) {
    const builds = await buildsFor(api, app, version, buildNumber);
    if (builds.length) {
      const build = exactlyOne(builds, "uploaded iOS build");
      const state = build.attributes.processingState;
      if (state === "VALID") return build;
      if (state !== "PROCESSING")
        throw new ReleaseError(
          "Uploaded build did not pass Apple processing. Check App Store Connect.",
        );
    }
    await delay(30_000);
  }
  throw new ReleaseError("Timed out waiting for App Store Connect to process the uploaded build.");
}

async function setNotes(api, build, notes) {
  const existing = await list(api, `/v1/builds/${build.id}/betaBuildLocalizations`);
  for (const { locale, whatsNew } of notes) {
    const current = existing.find((item) => item.attributes.locale === locale);
    const type = "betaBuildLocalizations";
    if (current) {
      await api(`/v1/betaBuildLocalizations/${current.id}`, {
        method: "PATCH",
        data: { type, id: current.id, attributes: { whatsNew } },
      });
    } else {
      await api("/v1/betaBuildLocalizations", {
        method: "POST",
        data: {
          type,
          attributes: { locale, whatsNew },
          relationships: { build: { data: { type: "builds", id: build.id } } },
        },
      });
    }
  }
}

async function distribute(api, app, group, { version, notes }) {
  const buildNumber = required("PIBOT_IOS_BUILD_NUMBER");
  console.log(`Waiting for iOS ${version} (${buildNumber}) to finish processing.`);
  const build = await waitForBuild(api, app, version, buildNumber);
  await setNotes(api, build, notes);
  if (build.attributes.usesNonExemptEncryption == null) {
    console.log(
      "::warning::Apple may require per-build export compliance answers before testers can install. See App Store Connect.",
    );
  }
  if (!group.attributes.hasAccessToAllBuilds) {
    await api(`/v1/builds/${build.id}/relationships/betaGroups`, {
      method: "POST",
      data: [{ type: "betaGroups", id: group.id }],
    });
  }
  console.log(
    `iOS ${version} (${buildNumber}) processed, localized notes saved and internal group assigned. No external review submitted.`,
  );
}

try {
  const mode = process.argv[2];
  if (mode !== "allocate" && mode !== "distribute")
    throw new ReleaseError("Expected allocate or distribute.");
  const metadata = releaseMetadata();
  const api = createApi();
  const app = exactlyOne(
    await list(api, "/v1/apps", { "filter[bundleId]": bundleId }),
    "app with the iOS bundle ID",
  ).id;
  const group = await internalGroup(api, app); // Validate the group before spending time on signing/upload.
  if (mode === "allocate") await allocate(api, app, metadata);
  else await distribute(api, app, group, metadata);
} catch (error) {
  // Network, key parsing and JSON errors are intentionally not dumped to release logs.
  console.error(
    `::error::${error instanceof ReleaseError ? error.message : "iOS TestFlight automation failed while reading configuration or communicating with App Store Connect."}`,
  );
  process.exitCode = 1;
}
