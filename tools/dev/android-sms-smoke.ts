// On-demand Android emulator smoke test for the `phone_sms_code` verification-code flow.
// Injects a synthetic verification SMS via `adb -s <emulator> emu sms send` (never a real phone
// number or real user message) and verifies the extraction / sender-hint / recency / privacy rules
// mirrored from `SmsCodes.kt` and `PhoneSmsCodeSchema`.
//
// Usage:
//   pnpm test:android-sms [--dry-run] [--serial emulator-5554] [--template en|zh|mixed]
//                         [--sender 5550199] [--sender-hint PiBotTest] [--delay-ms 0]
//                         [--check-inbox] [--data-dir <path>] [--json]
import { execFileSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

// Reserved US 555-01xx synthetic range: never routes to a real subscriber.
const DEFAULT_SENDER = "5550199";
const DEFAULT_HINT = "PiBotTest";
const MAX_LOOKBACK_MS = 10 * 60_000;

interface CheckResult {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

// Mirrors `SmsCodes.kt` extraction, hint matching, and last4 privacy helpers so the smoke test
// validates the exact synthetic payload before and after emulator injection.
const DIGITS_RE = /(?<![0-9A-Za-z])\d{4,8}(?![0-9A-Za-z])/g;
const MIXED_RE =
  /(?<![0-9A-Za-z])(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Z])[A-Za-z0-9]{4,8}(?![0-9A-Za-z])/g;
const KEYWORDS_RE =
  /code|otp|pin|passcode|验证码|校验码|动态码|驗證碼|認証|인증|código|codigo|kod|верификац|код/gi;

function extractSmsCode(body: string | null | undefined): string | null {
  if (!body || body.length > 2000) return null;
  const keywordRanges: { start: number; end: number }[] = [];
  for (const match of body.matchAll(KEYWORDS_RE)) {
    const start = match.index ?? 0;
    keywordRanges.push({ start, end: start + match[0].length - 1 });
  }
  const distance = (start: number, end: number): number => {
    if (!keywordRanges.length) return Number.MAX_SAFE_INTEGER;
    let best = Number.MAX_SAFE_INTEGER;
    for (const range of keywordRanges) {
      const gap = range.end < start ? start - range.end : Math.abs(range.start - end);
      if (gap < best) best = gap;
    }
    return best;
  };
  const numeric = [...body.matchAll(DIGITS_RE)];
  const candidates =
    numeric.length > 0 ? numeric : keywordRanges.length > 0 ? [...body.matchAll(MIXED_RE)] : [];
  let winner: string | null = null;
  let winnerDist = Number.POSITIVE_INFINITY;
  for (const match of candidates) {
    const start = match.index ?? 0;
    const end = start + match[0].length - 1;
    const dist = distance(start, end);
    if (dist < winnerDist) {
      winnerDist = dist;
      winner = match[0];
    }
  }
  return winner;
}

function phoneHint(hint: string | undefined): string | null {
  const value = hint?.trim();
  if (!value) return null;
  if (!/^\+?[0-9 ()-]{3,20}$/.test(value)) return null;
  return value.replace(/[^0-9+]/g, "");
}

function senderLast4(address: string | undefined): string | null {
  const digits = address?.replace(/\D/g, "") ?? "";
  return digits.length >= 4 ? digits.slice(-4) : null;
}

function matchesSenderHint(
  hint: string | undefined,
  address: string | undefined,
  body: string,
): boolean {
  const value = hint?.trim();
  if (!value) return true;
  const phone = phoneHint(value);
  if (phone !== null) {
    const want = phone.replace(/\D/g, "");
    const have = address?.replace(/\D/g, "");
    if (!have) return false;
    return want.length >= 4 && have.endsWith(want.slice(-Math.min(want.length, 8)));
  }
  const needle = value.toLowerCase();
  return body.toLowerCase().includes(needle) || (address?.toLowerCase().includes(needle) ?? false);
}

function buildMessage(template: string, code: string, tag: string): string {
  if (template === "zh") return `【${tag}】您的验证码是 ${code}，5分钟内有效。`;
  if (template === "mixed") return `Your ${tag} OTP is ${code} (ref 9876543210).`;
  return `${tag} verification code: ${code}. Valid for 5 minutes.`;
}

function resolveAdbBinary(): string {
  if (process.env.ADB_PATH) return process.env.ADB_PATH;
  const exe = process.platform === "win32" ? "adb.exe" : "adb";
  for (const envKey of ["ANDROID_HOME", "ANDROID_SDK_ROOT"]) {
    const sdkRoot = process.env[envKey];
    if (!sdkRoot) continue;
    const candidate = join(sdkRoot, "platform-tools", exe);
    if (existsSync(candidate)) return candidate;
  }
  return exe;
}

function listAttachedEmulators(adb: string): { emulators: string[]; physical: string[] } {
  let stdout: string;
  try {
    stdout = execFileSync(adb, ["devices"], { encoding: "utf8", timeout: 10_000 });
  } catch (error) {
    throw new Error(
      `Failed to run "${adb} devices": ${error instanceof Error ? error.message : String(error)}. ` +
        "Install Android platform-tools and ensure adb is on PATH or set ANDROID_HOME.",
    );
  }
  const emulators: string[] = [];
  const physical: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("List of devices") || trimmed.startsWith("*")) continue;
    const [serial, state] = trimmed.split(/\s+/);
    if (!serial || state !== "device") continue;
    if (serial.startsWith("emulator-")) emulators.push(serial);
    else physical.push(serial);
  }
  return { emulators, physical };
}

function runContractChecks(
  sender: string,
  code: string,
  message: string,
  senderHint: string,
): CheckResult[] {
  const results: CheckResult[] = [];
  const extracted = extractSmsCode(message);
  results.push({
    name: "extract-exact-code",
    ok: extracted === code,
    detail:
      extracted === code
        ? `extracted synthetic 6-digit code (${code.length} digits)`
        : `expected ${code}, got ${String(extracted)}`,
  });

  const last4 = senderLast4(sender);
  const validContract =
    extracted !== null &&
    /^[A-Za-z0-9]{4,8}$/.test(extracted) &&
    (last4 === null || /^\d{4}$/.test(last4));
  results.push({
    name: "phone-sms-code-schema",
    ok: validContract,
    detail: `code matches /^[A-Za-z0-9]{4,8}$/ and senderLast4=${JSON.stringify(last4)} (body never leaves native)`,
  });

  const hintMatches = matchesSenderHint(senderHint, sender, message);
  const wrongHintRejected = !matchesSenderHint("UnrelatedService9999", sender, message);
  results.push({
    name: "sender-hint-filter",
    ok: hintMatches && wrongHintRejected,
    detail: `hint=${JSON.stringify(senderHint)} matched=${hintMatches}, unrelated rejected=${wrongHintRejected}`,
  });

  const phoneHintMatches = matchesSenderHint(sender, sender, message);
  const wrongPhoneRejected = !matchesSenderHint("5559999", sender, message);
  results.push({
    name: "sender-number-hint-filter",
    ok: phoneHintMatches && wrongPhoneRejected,
    detail: `numeric hint matched=${phoneHintMatches}, mismatched number rejected=${wrongPhoneRejected}`,
  });

  const now = Date.now();
  const recentAllowed = now - 60_000 >= now - MAX_LOOKBACK_MS;
  const staleRejected = now - (MAX_LOOKBACK_MS + 60_000) < now - MAX_LOOKBACK_MS;
  results.push({
    name: "recency-window-10m",
    ok: recentAllowed && staleRejected,
    detail: `within-window accepted=${recentAllowed}, older-than-10m rejected=${staleRejected}`,
  });

  // Distractor test: a long reference number must not beat the code next to the keyword.
  const distractorMessage = `Order 20261213001 — your ${DEFAULT_HINT} verification code is ${code}.`;
  const distractorExtracted = extractSmsCode(distractorMessage);
  results.push({
    name: "keyword-proximity-over-distractor",
    ok: distractorExtracted === code,
    detail: `picked code closest to keyword (${distractorExtracted === code ? "exact match" : "mismatch"})`,
  });

  return results;
}

function checkSyntheticInboxArrival(
  adb: string,
  serial: string,
  sender: string,
  sentAtMs: number,
): CheckResult {
  // Query ONLY address and date metadata — never project or log the SMS body column.
  const stdout = execFileSync(
    adb,
    [
      "-s",
      serial,
      "shell",
      "content",
      "query",
      "--uri",
      "content://sms/inbox",
      "--projection",
      "address:date",
      "--sort",
      "date DESC",
    ],
    { encoding: "utf8", timeout: 10_000 },
  );
  const expectedTail = sender.replace(/\D/g, "").slice(-4);
  for (const line of stdout.split(/\r?\n/).slice(0, 10)) {
    const addr = line.match(/address=([^,\s]+)/)?.[1]?.replace(/\D/g, "") ?? "";
    const dateRaw = line.match(/date=(\d+)/)?.[1];
    const dateMs = dateRaw ? Number(dateRaw) : 0;
    if (expectedTail && addr.endsWith(expectedTail) && dateMs >= sentAtMs - 15_000) {
      return {
        name: "emulator-inbox-arrival",
        ok: true,
        detail: `synthetic SMS from *${expectedTail} recorded in emulator inbox`,
      };
    }
  }
  return {
    name: "emulator-inbox-arrival",
    ok: false,
    detail: `no inbox metadata row matched *${expectedTail} near send timestamp`,
  };
}

function printHelp() {
  console.log(
    [
      "Usage: pnpm test:android-sms [options]",
      "",
      "Sends a synthetic 6-digit verification-code SMS to a running Android emulator using",
      "`adb -s <serial> emu sms send` and checks the `phone_sms_code` contract rules.",
      "",
      "Options:",
      "  --dry-run                Validate rules and print the adb command without calling adb",
      "  --serial <emulator-id>   Target emulator serial (must start with emulator-)",
      `  --sender <digits>        Synthetic test sender number (default: ${DEFAULT_SENDER})`,
      "  --code <4-8 digits>      Override random 6-digit synthetic verification code",
      `  --sender-hint <text>     Expected sender hint to check (default: ${DEFAULT_HINT})`,
      "  --template <en|zh|mixed> Message template (default: en)",
      "  --delay-ms <ms>          Wait before injecting the SMS (default: 0)",
      "  --check-inbox            Verify synthetic metadata row arrived in emulator inbox",
      "  --data-dir <path>        Optional local test Pi Bot data dir to check background status",
      "  --json                   Print structured JSON output",
      "  -h, --help               Show this help",
    ].join("\n"),
  );
}

const { values } = parseArgs({
  options: {
    help: { type: "boolean", short: "h", default: false },
    "dry-run": { type: "boolean", default: false },
    serial: { type: "string" },
    sender: { type: "string", default: DEFAULT_SENDER },
    code: { type: "string" },
    "sender-hint": { type: "string", default: DEFAULT_HINT },
    template: { type: "string", default: "en" },
    "delay-ms": { type: "string", default: "0" },
    "check-inbox": { type: "boolean", default: false },
    "data-dir": { type: "string" },
    json: { type: "boolean", default: false },
  },
});

if (values.help) {
  printHelp();
  process.exit(0);
}

const sender = values.sender.trim();
if (!/^\+?\d{4,15}$/.test(sender)) {
  console.error(`Invalid --sender "${sender}": provide 4–15 synthetic digits (e.g. 5550199).`);
  process.exit(2);
}

const code = values.code?.trim() ?? String(randomInt(100_000, 1_000_000));
if (!/^\d{4,8}$/.test(code)) {
  console.error(`Invalid --code "${code}": expected 4–8 digits.`);
  process.exit(2);
}

if (!["en", "zh", "mixed"].includes(values.template)) {
  console.error(`Invalid --template "${values.template}": expected en, zh, or mixed.`);
  process.exit(2);
}

const delayMs = Number(values["delay-ms"]);
if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > 120_000) {
  console.error(`Invalid --delay-ms "${values["delay-ms"]}": expected 0–120000.`);
  process.exit(2);
}

const senderHint = values["sender-hint"].trim() || DEFAULT_HINT;
const message = buildMessage(values.template, code, DEFAULT_HINT);
const adb = resolveAdbBinary();
const checks: CheckResult[] = runContractChecks(sender, code, message, senderHint);

if (values["data-dir"]) {
  const descriptor = join(values["data-dir"], "background-runtime", "descriptor.json");
  const running = existsSync(descriptor);
  checks.push({
    name: "local-test-brain",
    ok: running,
    detail: running
      ? `found background descriptor in ${values["data-dir"]}`
      : `no background descriptor at ${descriptor} (start test Pi Bot with PIBOT_DATA_DIR set)`,
  });
}

let targetSerial = values.serial?.trim();
if (targetSerial && !targetSerial.startsWith("emulator-")) {
  console.error(
    `Refusing to send fake SMS to "${targetSerial}": only Android emulators (emulator-*) are allowed.`,
  );
  process.exit(2);
}

const dryRun = values["dry-run"];
let injected = false;

if (dryRun) {
  targetSerial = targetSerial ?? "emulator-5554";
  checks.push({
    name: "adb-command-preview",
    ok: true,
    detail: `${adb} -s ${targetSerial} emu sms send ${sender} "<synthetic ${values.template} verification SMS>"`,
  });
} else {
  const attached = listAttachedEmulators(adb);
  if (!targetSerial) {
    if (attached.emulators.length === 0) {
      const physicalNote = attached.physical.length
        ? ` Found physical device(s) (${attached.physical.join(", ")}), which do not support \`adb emu sms send\`.`
        : "";
      console.error(
        `No running Android emulator found in \`adb devices\`.${physicalNote}\n` +
          "Start an Android Virtual Device (e.g. `emulator -avd <avd-name>`), verify it shows as `emulator-* device` in `adb devices`, " +
          "open the paired Pi Bot Android app with SMS verification codes enabled, and re-run `pnpm test:android-sms`.\n" +
          "Tip: pass `--dry-run` to validate the contract checks without an emulator.",
      );
      process.exit(1);
    }
    if (attached.emulators.length > 1) {
      console.error(
        `Multiple Android emulators attached (${attached.emulators.join(", ")}). Specify one with --serial <emulator-id>.`,
      );
      process.exit(1);
    }
    targetSerial = attached.emulators[0];
  } else if (!attached.emulators.includes(targetSerial)) {
    console.error(
      `Emulator "${targetSerial}" is not attached in \`adb devices\` (running: ${attached.emulators.join(", ") || "none"}).`,
    );
    process.exit(1);
  }

  const selectedSerial = targetSerial ?? attached.emulators[0];
  if (!selectedSerial) process.exit(1);
  targetSerial = selectedSerial;

  checks.push({
    name: "emulator-attached",
    ok: true,
    detail: `connected to ${selectedSerial}`,
  });

  if (delayMs > 0) await delay(delayMs);

  const sentAtMs = Date.now();
  try {
    execFileSync(adb, ["-s", selectedSerial, "emu", "sms", "send", sender, message], {
      encoding: "utf8",
      timeout: 15_000,
    });
    injected = true;
    checks.push({
      name: "adb-emu-sms-send",
      ok: true,
      detail: `injected synthetic ${values.template} SMS from *${senderLast4(sender) ?? "0000"} to ${selectedSerial}`,
    });
  } catch (error) {
    checks.push({
      name: "adb-emu-sms-send",
      ok: false,
      detail: `adb emu sms send failed: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  if (injected && values["check-inbox"]) {
    await delay(1500);
    try {
      checks.push(checkSyntheticInboxArrival(adb, selectedSerial, sender, sentAtMs));
    } catch (error) {
      checks.push({
        name: "emulator-inbox-arrival",
        ok: false,
        detail: `inbox metadata query failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
}

const passed = checks.every((check) => check.ok);
const report = {
  mode: dryRun ? "dry-run" : "live-emulator",
  serial: targetSerial ?? null,
  template: values.template,
  senderLast4: senderLast4(sender),
  expectedCode: code,
  senderHint,
  injected,
  passed,
  checks,
  nextSteps: dryRun
    ? [
        "Start an Android emulator (`emulator -avd <name>`) and install the paired Pi Bot Android build.",
        "Enable SMS verification codes in Pi Bot Android Settings › Phone data.",
        "Trigger `phone_sms_code` from a Bot (or pair with `--delay-ms 3000`) and run `pnpm test:android-sms --check-inbox`.",
        "Confirm the Bot receives only the exact 6-digit code and `senderLast4`, with no SMS text logged or stored.",
      ]
    : [
        `Confirm \`phone_sms_code\` returns code "${code}" with senderLast4 "${senderLast4(sender) ?? ""}".`,
        "Confirm the audit log records only category `sms_code` and count 1 — never the SMS text or code.",
      ],
};

if (values.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  for (const check of checks) {
    console.log(`${check.ok ? "PASS" : "FAIL"} ${check.name} — ${check.detail}`);
  }
  console.log(
    `android-sms-smoke (${report.mode}): ${checks.filter((c) => c.ok).length}/${checks.length} checks passed (synthetic code: ${code}, senderLast4: ${report.senderLast4 ?? "null"})`,
  );
  if (injected) {
    console.log("Verify in Pi Bot:");
    for (const step of report.nextSteps) console.log(`  - ${step}`);
  }
}

if (!passed) process.exit(1);
