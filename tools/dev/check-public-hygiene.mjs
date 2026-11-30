import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const publicBaseline = "cd8b8b4cb2838601cf61bd52ff05860195078068";
const publicRoot = "4f9387dc50ebc6701efbb60758ac2c4e48adb0a4";
const batchLimit = 32 * 1024 * 1024;
const privatePaths = [
  ".claude",
  ".codex",
  ".git-internal",
  ".pibot-dev",
  "x",
  "agents.internal.md",
  "claude.internal.md",
  "internal",
  "tools/codex",
  "tools/eval",
  "tools/probes",
  "tools/spikes",
  "tools/ui",
  "tools/ui-driver",
  "tools/dev/a51-mask-probe.ts",
  "tools/release/role-catalog-site",
  "tools/release/firefox-extension.mjs",
  "tools/release/sync-public.mjs",
  "tests/eval",
  "tests/e2e/workflow-cost",
  "apps/mobile/src/dev/a53-probe",
  "apps/mobile/scripts/direct-rebind-probe.mjs",
  "apps/mobile/scripts/offline-probe.mjs",
  "apps/mobile/scripts/real-link-probe.mjs",
  "apps/mobile/scripts/upgrade-link-probe.mjs",
];
const secretPatterns = [
  [
    "Private key block",
    /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----\r?\n[A-Za-z0-9+/=]{24,}/u,
  ],
  ["Anthropic key", /\bsk-ant-[A-Za-z0-9_-]{20,}\b/u],
  ["OpenAI project key", /\bsk-proj-[A-Za-z0-9_-]{20,}\b/u],
  ["GitHub classic token", /\bgh[pousr]_[A-Za-z0-9]{30,}\b/u],
  ["GitHub fine-grained token", /\bgithub_pat_[A-Za-z0-9_]{30,}\b/u],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/u],
];
const pathUnder = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);

function forbiddenPath(path) {
  const normalized = path.toLowerCase();
  if (privatePaths.some((prefix) => pathUnder(normalized, prefix))) return true;
  if (normalized.startsWith("docs/")) {
    return !["docs/guide", "docs/privacy", "docs/assets"].some((prefix) =>
      pathUnder(normalized, prefix),
    );
  }
  if (normalized.startsWith("design/")) {
    return normalized !== "design/canvas/logo.dc.html";
  }
  return /(?:^|\/)(?:\.env[^/]*|google-services\.json|googleservice-info\.plist|[^/]*firebase-adminsdk[^/]*\.json)$/u.test(
    normalized,
  );
}

function git(args, input, maxBuffer = batchLimit) {
  const result = spawnSync("git", ["--no-replace-objects", ...args], {
    input,
    maxBuffer,
  });
  if (result.error || result.status !== 0) {
    // Git's diagnostic can contain filesystem paths or user-controlled ref names.
    throw new Error(`git ${args[0]} failed. Check the repository and refs.`);
  }
  return result.stdout;
}

function records(output) {
  return output.toString("utf8").split("\0").slice(0, -1);
}

function treeEntries(commit) {
  return records(git(["ls-tree", "-r", "-z", commit])).map((entry) => {
    const tab = entry.indexOf("\t");
    const [mode, , oid] = entry.slice(0, tab).split(" ");
    return { path: entry.slice(tab + 1), mode, oid };
  });
}

function indexEntries() {
  return records(git(["ls-files", "--stage", "-z"])).map((entry) => {
    const tab = entry.indexOf("\t");
    const [mode, oid, stage] = entry.slice(0, tab).split(" ");
    if (stage !== "0") throw new Error("Resolve index conflicts before committing.");
    return { path: entry.slice(tab + 1), mode, oid };
  });
}

function collectRange(entries, base, tip) {
  const commits = git(["rev-list", tip, `^${base}`]).toString("utf8").trim();
  for (const commit of commits ? commits.split("\n") : []) {
    const changes = records(
      git([
        "diff-tree",
        "--root",
        "-r",
        "-m",
        "--no-commit-id",
        "--raw",
        "-z",
        "--no-renames",
        "--diff-filter=ACMT",
        commit,
      ]),
    );
    for (let index = 0; index < changes.length; index += 2) {
      const [, mode, , oid] = changes[index].split(" ");
      entries.push({ mode, oid, path: changes[index + 1] });
    }
  }
}

function resolveCommit(ref) {
  return git(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).toString().trim();
}

function verifyHistory(commit) {
  const roots = git(["rev-list", "--max-parents=0", commit]).toString().trim();
  if (roots !== publicRoot) throw new Error("The ref does not have the expected public Git root.");
}

function readBlobs(blobs, bytes, sizeByOid, inspect) {
  const output = git(["cat-file", "--batch"], `${blobs.join("\n")}\n`, bytes);
  let offset = 0;
  for (const oid of blobs) {
    const newline = output.indexOf(10, offset);
    const size = sizeByOid.get(oid);
    if (
      newline < 0 ||
      output.toString("ascii", offset, newline) !== `${oid} blob ${size}` ||
      output[newline + 1 + size] !== 10
    ) {
      throw new Error("Unexpected Git blob response.");
    }
    inspect(oid, output.toString("utf8", newline + 1, newline + 1 + size));
    offset = newline + 2 + size;
  }
}

function checkEntries(entries) {
  const violations = new Set();
  const pathsByBlob = new Map();
  const flag = (path, reason) => {
    const location = secretPatterns.some(([, pattern]) => pattern.test(path))
      ? "[redacted path]"
      : JSON.stringify(path);
    violations.add(`${reason} in ${location}`);
  };
  for (const { path, mode, oid } of entries) {
    if (forbiddenPath(path)) flag(path, "Private path");
    if (secretPatterns.some(([, pattern]) => pattern.test(path))) flag(path, "Credential in path");
    if (mode === "160000") continue;
    // Only the known test fixture is exempt. A replacement at the same path is scanned.
    if (
      path === "tests/fixtures/role-catalog/test-private.pem" &&
      oid === "84358eb37ccdadb782986bd9fc831c76bb7888c3"
    ) {
      continue;
    }
    if (!pathsByBlob.has(oid)) pathsByBlob.set(oid, new Set());
    pathsByBlob.get(oid).add(path);
  }
  if (!pathsByBlob.size) return violations;
  const sizes = new Map();
  const objects = git(["cat-file", "--batch-check"], `${[...pathsByBlob.keys()].join("\n")}\n`);
  for (const row of objects.toString("ascii").trim().split("\n")) {
    const [oid, type, length] = row.split(" ");
    const size = Number(length);
    if (type !== "blob" || !Number.isSafeInteger(size)) throw new Error("Unable to size a Git blob.");
    sizes.set(oid, size);
  }
  const inspect = (oid, content) => {
    for (const [name, pattern] of secretPatterns) {
      if (pattern.test(content)) {
        for (const path of pathsByBlob.get(oid)) flag(path, name);
      }
    }
  };
  let batch = [];
  let bytes = 0;
  for (const [oid, size] of sizes) {
    if (bytes + size + 128 > batchLimit && batch.length) {
      readBlobs(batch, bytes, sizes, inspect);
      batch = [];
      bytes = 0;
    }
    batch.push(oid);
    bytes += size + 128;
  }
  if (batch.length) readBlobs(batch, bytes, sizes, inspect);
  return violations;
}

function prePushEntries() {
  const entries = [];
  const checked = new Set();
  const updates = readFileSync(0, "utf8").trim();
  for (const update of updates ? updates.split("\n") : []) {
    const [, oid] = update.split(" ");
    if (oid && /^0{40}$/u.test(oid)) continue;
    if (!oid || !/^[a-f0-9]{40}$/u.test(oid)) throw new Error("Unexpected pre-push ref update.");
    const tip = resolveCommit(oid);
    if (checked.has(tip)) continue;
    checked.add(tip);
    verifyHistory(tip);
    entries.push(...treeEntries(tip));
    // Also catch private blobs introduced and subsequently deleted before a ref's tip.
    collectRange(entries, resolveCommit(publicBaseline), tip);
  }
  return entries;
}

try {
  const [mode, base, head] = process.argv.slice(2);
  let entries;
  if (mode === "--index" && !base) {
    entries = indexEntries();
  } else if (mode === "--pre-push" && !base) {
    entries = prePushEntries();
  } else if (mode === "--range" && base && head) {
    const tip = resolveCommit(head);
    verifyHistory(tip);
    entries = treeEntries(tip);
    collectRange(entries, resolveCommit(base), tip);
  } else {
    throw new Error("Usage: check-public-hygiene.mjs --index | --pre-push | --range <base> <head>");
  }
  const violations = checkEntries(entries);
  if (violations.size) {
    for (const violation of violations) console.error(violation);
    process.exitCode = 1;
  } else {
    console.log("Public hygiene check passed.");
  }
} catch (error) {
  console.error(`Public hygiene check failed: ${error.message}`);
  process.exitCode = 1;
}
