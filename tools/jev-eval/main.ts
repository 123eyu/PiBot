import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { evaluate } from "./provider.ts";
import { compare, makeReport, markdown, type Observation } from "./report.ts";
import { samples } from "./samples.ts";
import { required } from "./types.ts";

const requestCap = 5000;
const concurrency = 4;
const usage =
  "pnpm eval jev [--live] [--help] / 默认只运行离线基线；--live 显式使用 TYPESAFE_API_KEY，仅发送合成样本。";

async function reserve(directory: string, count: number) {
  // Reserve before sending anything, conservatively charging the whole run against the local cap
  // even if cancelled. Exclusive lock prevents concurrent runs from reusing the budget.
  const lock = await open(join(directory, "budget.lock"), "wx", 0o600);
  try {
    const ledger = join(directory, "request-reservations.json");
    let previous = 0;
    try {
      const raw: unknown = JSON.parse(await readFile(ledger, "utf8"));
      if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0)
        throw new Error("Invalid budget ledger");
      previous = raw;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new Error("Invalid budget ledger");
    }
    if (previous + count > requestCap) throw new Error("Request cap exhausted");
    await writeFile(ledger, JSON.stringify(previous + count), { mode: 0o600 });
    return previous + count;
  } finally {
    await lock.close();
    const { unlink } = await import("node:fs/promises");
    await unlink(join(directory, "budget.lock"));
  }
}
function validate(rows: ReturnType<typeof samples>) {
  const ids = new Set<string>(),
    states = new Set<string>(),
    counts = new Map<string, number>();
  for (const row of rows) {
    const state = JSON.stringify([row.batch, row.language, row.state]);
    if (ids.has(row.id) || states.has(state)) throw new Error("Duplicate synthetic fixture");
    ids.add(row.id);
    states.add(state);
    for (const [id, question] of Object.entries(row.questions)) {
      const label = row.labels[id];
      if (
        question.type === "noul"
          ? typeof label !== "boolean"
          : question.type === "choice"
            ? typeof label !== "string" || !Object.hasOwn(question.criteria, label)
            : typeof label !== "number" ||
              !Number.isInteger(label) ||
              label < 0 ||
              label >= question.criteria.length
      )
        throw new Error("Missing or invalid fixture label");
      const key = `${row.batch}/${id}/${row.language}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    if (Object.keys(row.labels).length !== Object.keys(row.questions).length)
      throw new Error("Unexpected fixture label");
  }
  if (rows.length > requestCap || [...counts.values()].some((count) => count < 100))
    throw new Error("Fixture size outside limits");
}
async function runLive(observations: Observation[], key: string) {
  let index = 0,
    stop = false,
    consecutiveFailures = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (!stop && index < observations.length) {
        const row = required(observations[index++]);
        row.response = await evaluate(key, row.sample);
        if (row.response.outcome === "ok") consecutiveFailures = 0;
        else consecutiveFailures++;
        // Do not burn thousands of requests when the key or network is unusable. No retries.
        if (row.response.outcome === "auth" || consecutiveFailures >= 12) stop = true;
      }
    }),
  );
}
export async function main(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { live: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    console.log(usage);
    return 0;
  }
  const fixtures = samples();
  validate(fixtures);
  const directory = join(process.cwd(), ".pibot-dev", "eval", "jev");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const observations = fixtures.map(compare);
  let status = "offline-baseline",
    reserved = 0;
  const key = values.live ? process.env.TYPESAFE_API_KEY : undefined;
  if (values.live && !key) status = "blocked-missing-key";
  else if (key) {
    reserved = await reserve(directory, fixtures.length);
    status = "live";
    await runLive(observations, key);
  }
  const report = makeReport(observations, status, reserved);
  const stamp = new Date().toISOString().replaceAll(":", "-");
  await writeFile(join(directory, `${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`, {
    mode: 0o600,
  });
  await writeFile(join(directory, `${stamp}.md`), markdown(report), { mode: 0o600 });
  // Retain only fixture IDs, outcomes, normalized labels and probabilities. Never raw provider bodies.
  await writeFile(
    join(directory, `${stamp}.observations.json`),
    JSON.stringify(
      observations.map(({ sample, response, baseline }) => ({
        id: sample.id,
        language: sample.language,
        batch: sample.batch,
        baseline,
        response,
      })),
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.log(
    `Jev evaluation / 评测: ${status}, ${report.samples} synthetic states, ${report.attempted} requests. Reports / 报告: .pibot-dev/eval/jev/${stamp}.*`,
  );
  return values.live &&
    (report.attempted !== fixtures.length || report.outcomes.ok !== fixtures.length)
    ? 1
    : 0;
}
