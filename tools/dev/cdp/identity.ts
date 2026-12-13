import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

export interface CdpIdentity {
  pid: number;
  port: number;
  executable: string;
  dataDir: string;
  runId: string;
  artifactDigest: string;
}

/** This developer-only file is not a renderer capability or a general CDP target selector. */
export function parseCdpIdentity(value: unknown): CdpIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const v = value as Record<string, unknown>;
  if (
    Object.keys(v).sort().join(",") !== "artifactDigest,dataDir,executable,pid,port,runId" ||
    !Number.isSafeInteger(v.pid) ||
    Number(v.pid) <= 0 ||
    !Number.isInteger(v.port) ||
    Number(v.port) < 1024 ||
    Number(v.port) > 65535 ||
    typeof v.runId !== "string" ||
    !/^[a-f0-9-]{36}$/.test(v.runId) ||
    typeof v.artifactDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(v.artifactDigest)
  )
    throw invalid();
  for (const key of ["executable", "dataDir"] as const)
    if (
      typeof v[key] !== "string" ||
      !isAbsolute(v[key]) ||
      v[key].length > 32768 ||
      /[\0\r\n]/.test(v[key])
    )
      throw invalid();
  return v as unknown as CdpIdentity;
}
async function canonical(path: string) {
  if (!isAbsolute(path)) throw invalid();
  try {
    return await realpath(path);
  } catch {
    throw invalid();
  }
}

export async function assertCdpProcess(
  identity: CdpIdentity,
  command: unknown,
  processes: unknown,
) {
  const args = (command as { arguments?: unknown })?.arguments;
  const rows = (processes as { processInfo?: unknown })?.processInfo;
  if (
    !Array.isArray(args) ||
    args.length > 512 ||
    args.some((x) => typeof x !== "string" || x.length > 32768) ||
    typeof args[0] !== "string" ||
    !Array.isArray(rows) ||
    rows.length > 1024 ||
    rows.filter((row) => row?.type === "browser" && row?.id === identity.pid).length !== 1
  )
    throw invalid();
  if ((await canonical(args[0])) !== (await canonical(identity.executable))) throw invalid();
  for (const expected of [
    `--pibot-test-run=${identity.runId}`,
    `--remote-debugging-port=${identity.port}`,
  ]) {
    const name = expected.split("=")[0] as string;
    const values = args.filter((arg) => arg === name || arg.startsWith(`${name}=`));
    if (!values.length || values.some((arg) => arg !== expected)) throw invalid();
  }
  const prefix = "--user-data-dir=";
  const profiles = args.filter((arg) => arg === "--user-data-dir" || arg.startsWith(prefix));
  const expectedProfile = await canonical(join(identity.dataDir, "gui-instance"));
  if (!profiles.length) throw invalid();
  for (const profile of profiles) {
    if (
      !profile.startsWith(prefix) ||
      (await canonical(profile.slice(prefix.length))) !== expectedProfile
    )
      throw invalid();
  }
  if (!args.includes("--enable-automation")) throw invalid();
}
export async function ownedRenderer(url: string, identity: CdpIdentity) {
  try {
    const actual = new URL(url);
    actual.search = "";
    actual.hash = "";
    const executable = await canonical(identity.executable);
    const bundle = dirname(dirname(dirname(executable)));
    const suffix = sep + join("Contents", "Resources", "app.asar", "out", "renderer", "index.html");
    const path = fileURLToPath(actual);
    // app.asar's virtual directories cannot be resolved by the host Node process.
    return path.endsWith(suffix) && (await canonical(path.slice(0, -suffix.length))) === bundle;
  } catch {
    return false;
  }
}
function invalid() {
  return new Error("cdp_identity_mismatch");
}
