import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { requireContainerVolume } from "@pibot/execution/container-volume";
import { createNativeRunnerRtcFactory } from "@pibot/link-node";
import { DeviceNameSchema, RemoteMethods } from "@pibot/remote-contract";
import QRCode from "qrcode";
import { z } from "zod";
import { dataDirRefusal } from "./data-dir-guard.ts";
import { createHeadless, type Headless } from "./headless.ts";
import { cliHost } from "./host.ts";
import { createResidentBrowser } from "./resident-browser.ts";
import {
  generatedBrainPassphrase,
  openResidentCipher,
  takeBrainPassphrase,
} from "./resident-cipher.ts";
import {
  type ControlRequest,
  privateDirectory,
  residentRequest,
  startResidentControl,
} from "./resident-control.ts";

import {
  AgentSummarySchema,
  agentSummaries,
  runSetup,
  setupRequest,
  setupText,
  showAgents,
} from "./resident-setup.ts";

const StatusSchema = z.strictObject({
  version: z.string(),
  dataDir: z.string(),
  pairedDevices: z.number().int().nonnegative(),
  isolationAvailable: z.boolean(),
  modelConfigured: z.boolean(),
  uptime: z.number().nonnegative(),
  ready: z.boolean(),
  agents: z.array(AgentSummarySchema),
  agentDetectionAvailable: z.boolean(),
});
const PairSchema = RemoteMethods["devices.pairStart"].result;
const DevicesSchema = z.array(RemoteMethods["devices.list"].result.shape.items.element);
/** The host's preferred languages for the Bot browser (what pages read as navigator.languages). */
function systemLanguages() {
  const raw = process.env.LANGUAGE || process.env.LC_ALL || process.env.LANG || "";
  const tags = raw
    .split(":")
    .map((part) => part.split(".")[0]?.replace("_", "-") ?? "")
    .filter((tag) => /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(tag));
  const locale = Intl.DateTimeFormat().resolvedOptions().locale;
  return [...new Set([...tags, locale, "en-US"])].slice(0, 5);
}
const output = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
async function showPair(value: unknown, language?: string, kind?: "runner") {
  const pair = PairSchema.parse(value);
  // The deliberately displayed one-time pairing code is not a persisted diagnostic record.
  const t = setupText(language);
  if (kind === "runner") {
    process.stdout.write(
      `${t["remote.resident.pairRunner"].replace("{expires}", pair.expiresAt)}\n${pair.payload}\n${t["remote.resident.pairRunnerHint"]}\n${t["remote.resident.pairPrivate"]}\n`,
    );
    return;
  }
  process.stdout.write(
    `${t["remote.resident.pair"].replace("{expires}", pair.expiresAt)}\n${pair.payload}\n${t["remote.resident.pairPrivate"]}\n`,
  );
  process.stdout.write(await QRCode.toString(pair.payload, { type: "terminal", small: true }));
}
async function devices(brain: Headless) {
  const rows: z.infer<typeof DevicesSchema> = [];
  let after: string | undefined;
  do {
    const page = await brain.client.call("devices.list", { after, limit: 100 });
    rows.push(...page.items.filter((device) => !device.revokedAt));
    after = page.nextAfter ?? undefined;
  } while (after);
  return rows;
}
async function updateRemote(brain: Headless, name?: string) {
  const current = await brain.client.call("remote.settings.get", undefined);
  const patch = {
    enabled: true,
    ...(name ? { desktopName: DeviceNameSchema.parse(name) } : {}),
  };
  if (!current.enabled || (name && current.desktopName !== name))
    await brain.client.call("remote.settings.set", {
      expectedVersion: current.version,
      patch,
      disclosureAccepted: true,
    });
}
async function serve(dataDir: string, name?: string, container = false) {
  const started = performance.now();
  delete process.env.PIBOT_API_KEY;
  if (container) await requireContainerVolume(dataDir);
  if (await dataDirRefusal(dataDir)) throw new Error("resident_data_dir_unavailable");
  let passphrase = await takeBrainPassphrase();
  const rtc = createNativeRunnerRtcFactory();
  let cipher: Awaited<ReturnType<typeof openResidentCipher>> | undefined;
  let root = "";
  const version = z
    .object({ version: z.string() })
    .parse(
      JSON.parse(await readFile(new URL("../../../package.json", import.meta.url), "utf8")),
    ).version;
  const stopping = new AbortController();
  let browser: Awaited<ReturnType<typeof createResidentBrowser>> | undefined;
  const brain = createHeadless(dataDir, {
    container,
    prepare: async (claimed) => {
      root = claimed;
      await privateDirectory(root);
      try {
        if (container && passphrase === undefined)
          passphrase = await generatedBrainPassphrase(root);
        cipher = await openResidentCipher(root, passphrase, stopping.signal);
      } finally {
        passphrase = undefined;
      }
      browser = await createResidentBrowser({
        dataDir: root,
        platform: process.platform,
        arch: process.arch,
        env: process.env,
        operatorPath: process.env.PIBOT_CHROMIUM_PATH || undefined,
        noSandbox: process.env.PIBOT_CHROMIUM_NO_SANDBOX === "1",
        root: process.getuid?.() === 0,
        languages: systemLanguages(),
        locale: Intl.DateTimeFormat().resolvedOptions().locale,
      });
      return {
        version,
        resident: true,
        host: { ...cliHost(), secrets: cipher, ...browser.host },
        remote: {
          hostKind: "resident",
          createRtcPeer: rtc.createPeer,
          host: {
            keepAwake: async () => "unsupported",
            browser: { status: browser.status, install: browser.install },
          },
        },
      };
    },
  });
  let closeControl: (() => Promise<void>) | undefined;
  const stop = () => stopping.abort();
  // Retain signal ownership until teardown completes. Dependency signal-exit handlers can
  // otherwise see a removed once-listener and terminate before the writer releases its lease.
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    await brain.ready;
    if (stopping.signal.aborted) return 0;
    const current = await brain.client.call("remote.settings.get", undefined);
    await updateRemote(
      brain,
      name ?? (current.desktopName === "Pi Bot" ? hostname().slice(0, 80) : undefined),
    );
    async function handle(request: ControlRequest) {
      stopping.signal.throwIfAborted();
      if (request.operation === "devices") return devices(brain);
      if (request.operation === "pair") {
        if (request.name) await updateRemote(brain, request.name);
        return brain.client.call(
          "devices.pairStart",
          request.kind ? { kind: request.kind } : undefined,
        );
      }
      if (request.operation === "revoke") {
        const matches = (await devices(brain)).filter(
          (device) => device.id === request.device || device.name === request.device,
        );
        const [selected] = matches;
        if (!selected || matches.length !== 1) throw new Error("device_not_found_or_ambiguous");
        return brain.client.call("devices.revoke", { id: selected.id });
      }
      if (request.operation !== "status") return setupRequest(brain, request);
      const [paired, models, settings, remote, agents] = await Promise.all([
        devices(brain),
        brain.client.call("models.list", { availableOnly: true }),
        brain.client.call("settings.get", undefined),
        brain.client.call("remote.status", undefined),
        // Agent detection is diagnostics, not core liveness. A slow first scan must not make
        // a working host unhealthy; unknown results are reported explicitly.
        agentSummaries(brain, false, AbortSignal.timeout(5_000)).catch(() => undefined),
      ]);
      const modelConfigured = models.some(
        (m) => m.provider === settings.defaultModel?.provider && m.id === settings.defaultModel.id,
      );
      const isolationAvailable = (await brain.isolationStatus(AbortSignal.timeout(30_000)))
        .available;
      return StatusSchema.parse({
        version,
        dataDir: root,
        pairedDevices: paired.length,
        isolationAvailable,
        modelConfigured,
        uptime: Math.floor((performance.now() - started) / 1000),
        ready: modelConfigured && remote.pairingAvailable,
        agents: agents ?? [],
        agentDetectionAvailable: agents !== undefined,
      });
    }
    closeControl = await startResidentControl(root, handle);
    output({ module: "resident", event: "started", version });
    if (!(await devices(brain)).length) {
      try {
        await showPair(await handle({ operation: "pair" }));
      } catch {
        output({ module: "resident", event: "pair_unavailable", retry: "pibot brain pair" });
      }
    }
    if (!stopping.signal.aborted)
      await new Promise<void>((done) =>
        stopping.signal.addEventListener("abort", () => done(), { once: true }),
      );
    return 0;
  } finally {
    try {
      try {
        await closeControl?.();
      } finally {
        await brain.stop();
      }
    } finally {
      await browser?.dispose().catch(() => undefined);
      cipher?.close();
      try {
        await rtc.close();
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
    }
  }
}

export async function residentMain(argv: string[]) {
  const [operation, ...args] = argv;
  if (operation === "--help" || operation === "help" || !operation) {
    process.stdout.write(
      "pibot brain serve|setup|pair [--runner]|status [--live]|devices|revoke <device> [--data <dir>] [--name <host>] [--json] [--lang zh|en]\n",
    );
    return 0;
  }
  let json = false;
  let language: string | undefined;
  try {
    const parsed = parseArgs({
      args,
      options: {
        data: { type: "string" },
        name: { type: "string" },
        json: { type: "boolean" },
        lang: { type: "string" },
        container: { type: "boolean" },
        runner: { type: "boolean" },
        live: { type: "boolean" },
      },
      allowPositionals: true,
      strict: true,
    });
    json = parsed.values.json === true;
    language = parsed.values.lang;
    const dataDir = resolve(
      parsed.values.data ?? process.env.PIBOT_BRAIN_DATA_DIR ?? "./pibot-brain-data",
    );
    if (parsed.values.container && dataDir !== "/data")
      throw new Error("container_data_dir_invalid");
    if (parsed.values.lang && !["zh", "en"].includes(parsed.values.lang))
      throw new Error("invalid_brain_language");
    if (parsed.values.runner && operation !== "pair") throw new Error("invalid_brain_arguments");
    if (parsed.values.live && operation !== "status") throw new Error("invalid_brain_arguments");
    const name = parsed.values.name ? DeviceNameSchema.parse(parsed.values.name) : undefined;
    if (operation === "serve" && !parsed.positionals.length && !json)
      return await serve(dataDir, name, parsed.values.container);
    if (parsed.values.container) throw new Error("invalid_brain_arguments");
    if (operation === "setup" && !parsed.positionals.length && !json && !name) {
      return await runSetup(dataDir, parsed.values.lang, (value) =>
        showPair(value, parsed.values.lang),
      );
    }
    if (operation === "pair" && !parsed.positionals.length && !json) {
      const kind = parsed.values.runner ? "runner" : undefined;
      await showPair(
        await residentRequest(dataDir, { operation, name, ...(kind ? { kind } : {}) }),
        parsed.values.lang,
        kind,
      );
      return 0;
    }
    if (operation === "status" && !parsed.positionals.length && !name) {
      const status = StatusSchema.parse(await residentRequest(dataDir, { operation }));
      if (json) output(status);
      else
        process.stdout.write(
          `版本 / Version: ${status.version}\n数据目录 / Data: ${status.dataDir}\n设备 / Devices: ${status.pairedDevices}\n隔离可用 / Isolation: ${status.isolationAvailable}\n模型已配置 / Model configured: ${status.modelConfigured}\n运行时间 / Uptime: ${status.uptime}s\n`,
        );
      if (!json) {
        if (status.agentDetectionAvailable) showAgents(status.agents, parsed.values.lang);
        else
          process.stdout.write(
            `${setupText(parsed.values.lang)["remote.resident.agentDetectionUnavailable"]}\n`,
          );
      }
      // --live reports control-socket liveness (used by Docker HEALTHCHECK so an unconfigured
      // container is healthy while waiting for model setup); default reports readiness.
      return parsed.values.live || status.ready ? 0 : 1;
    }
    if (operation === "devices" && !parsed.positionals.length && !name) {
      const rows = DevicesSchema.parse(await residentRequest(dataDir, { operation }));
      output(rows.map(({ id, name, kind, online }) => ({ id, name, kind, online })));
      return 0;
    }
    const [device] = parsed.positionals;
    if (operation === "revoke" && device && parsed.positionals.length === 1 && !name) {
      output(await residentRequest(dataDir, { operation, device }));
      return 0;
    }
    throw new Error("invalid_brain_arguments");
  } catch (error) {
    const code =
      error instanceof Error && /^[a-z0-9_]{1,80}$/.test(error.message)
        ? error.message
        : "brain_unavailable";
    // An unexpected failure (a missing module, a file error) keeps its system code, so a person
    // running a server can tell what broke; the message itself may carry paths and stays out.
    const detail = (error as { code?: unknown } | null)?.code;
    if (
      code === "brain_unavailable" &&
      typeof detail === "string" &&
      /^[A-Z0-9_]{1,60}$/.test(detail)
    )
      process.stderr.write(`brain_unavailable: ${detail}\n`);
    if (operation === "setup" && !json) {
      process.stderr.write(`${setupText(language)["remote.resident.setupFailed"]} (${code})\n`);
    } else output({ ready: false, error: code });
    return 1;
  }
}
