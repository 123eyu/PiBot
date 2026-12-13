import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { networkInterfaces } from "node:os";
import type { Page } from "../../cdp/page.ts";
import type { FlowScriptEnv, FlowStep, FlowStepFn } from "./routine-fixes.ts";

const ROUTINE_BASELINE = "回放噪声基线检测";
const ROUTINE_SUGGESTION = "回放噪声三连建议";

interface FixtureServer {
  host: string;
  port: number;
  baselineUrl: string;
  threeStrikesUrl: string;
  counts(): { baseline: number; threeStrikes: number };
  changePrice(): void;
  close(): Promise<void>;
}

// Re-injected per call so an app kept open across runs never evaluates a stale helper.
const helpers = String.raw`(() => {
  const visible = (el) => !!(el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
  window.__rcn = {
    visible,
    norm,
    set(el, value) {
      const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
        : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return el.value;
    },
    topDialog() {
      const dialogs = [...document.querySelectorAll('dialog[open],[role="dialog"],[role="alertdialog"]')].filter(visible);
      return dialogs[dialogs.length - 1] ?? null;
    },
    findButton(root, candidates, { exact = true } = {}) {
      const els = [...root.querySelectorAll("button,[role=switch]")].filter(visible);
      return els.find((el) => {
        const values = [norm(el.innerText), norm(el.getAttribute("aria-label")), norm(el.getAttribute("title"))].filter(Boolean);
        return candidates.some((c) => values.some((v) => (exact ? v === c : v.includes(c))));
      }) ?? null;
    },
    clickButton(root, candidates, options) {
      const btn = this.findButton(root, candidates, options);
      if (!btn || btn.disabled) return false;
      btn.scrollIntoView({ block: "center" });
      btn.click();
      return true;
    },
  };
  return true;
})()`;

/**
 * Picks a local RFC 1918 host IP when available because Pi Bot's routine check SSRF guard
 * intentionally refuses 127.0.0.1 while allowing user-confirmed private-LAN origins.
 */
function pickFixtureHost(explicitBind?: string): string {
  if (explicitBind) return explicitBind;
  const interfaces = networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const info of entries ?? []) {
      if (info.internal || info.family !== "IPv4") continue;
      const parts = info.address.split(".").map(Number);
      const a = parts[0] ?? 0;
      const b = parts[1] ?? 0;
      if (
        a === 10 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127)
      ) {
        return info.address;
      }
    }
  }
  return "127.0.0.1";
}

async function startNoiseFixtureServer(explicitBind?: string): Promise<FixtureServer> {
  const host = pickFixtureHost(explicitBind);
  const token = randomBytes(8).toString("hex");
  let baselineHits = 0;
  let baselinePrice = "49.00";
  let threeStrikesHits = 0;

  const renderHtml = (title: string, lines: readonly string[]) =>
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>` +
    `<body><main><article><h1>${title}</h1>${lines.map((line) => `<p>${line}</p>`).join("")}</article></main></body></html>`;

  const server: Server = createServer((req, res) => {
    // Reject any remote peer outside this machine even when bound to a host RFC 1918 interface.
    const remote = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    if (remote !== host && remote !== "127.0.0.1" && remote !== "::1") {
      res.writeHead(403).end();
      return;
    }
    const pathname = new URL(req.url ?? "/", `http://${host}`).pathname;
    if (req.method === "GET" && pathname === `/${token}/baseline`) {
      baselineHits += 1;
      const secondsAgo = baselineHits * 7;
      const html = renderHtml("Catalog Monitor", [
        `Product status: Widget Pro — Price $${baselinePrice} (in stock)`,
        `Updated ${secondsAgo} seconds ago · Live visit counter: ${1000 + baselineHits}`,
      ]);
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(html);
      return;
    }
    if (req.method === "GET" && pathname === `/${token}/three-strikes`) {
      threeStrikesHits += 1;
      // Hold the first two baseline double-fetch samples steady so auto-detection does not fire,
      // then vary one line on each subsequent check to trigger the 3-in-a-row suggestion card.
      const changeSeq = Math.max(0, threeStrikesHits - 2);
      const html = renderHtml("Release Monitor", [
        "Release tracker: Stable channel v2.4 (healthy)",
        `Mirror heartbeat batch: revision-${changeSeq}`,
      ]);
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(html);
      return;
    }
    res.writeHead(404).end();
  });

  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("fixture_server_missing_port");
  }
  const base = `http://${host}:${address.port}/${token}`;
  return {
    host,
    port: address.port,
    baselineUrl: `${base}/baseline`,
    threeStrikesUrl: `${base}/three-strikes`,
    counts: () => ({ baseline: baselineHits, threeStrikes: threeStrikesHits }),
    changePrice: () => {
      baselinePrice = "59.00";
    },
    async close() {
      const closed = new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      server.closeAllConnections();
      await closed;
    },
  };
}

/**
 * Verifies web check-first noise suppression end-to-end against a local HTTP fixture server:
 * (i) Baseline double-fetch auto-ignores a per-request noisy timestamp/counter line and keeps
 *     subsequent checks quiet.
 * (ii) Three consecutive 1-line changes surface the noise suggestion card with Ignore / Keep
 *      buttons, clicking Ignore suppresses further wakes, and "Stop ignoring" ("恢复监测") in the
 *      routine editor reverses the rule cleanly.
 */
export async function runRoutineCheckNoise(
  page: Page,
  step: FlowStepFn,
  args: readonly string[] = [],
): Promise<void> {
  const bindArg = args.find((arg) => arg.startsWith("bind="))?.slice("bind=".length);
  const fixture = await startNoiseFixtureServer(bindArg);
  const js = async <T>(expr: string): Promise<T> => {
    await page.eval(helpers);
    const out = await page.eval<T | { __err: string }>(`(async () => {
      try { return await (${expr}); }
      catch (error) { return { __err: String(error?.message ?? error).slice(0, 500) }; }
    })()`);
    if (out && typeof out === "object" && "__err" in out) throw new Error(out.__err);
    return out as T;
  };

  const confirmLocalAccessIfShown = async () => {
    const allowLabels = page.texts("routines.checkAccess.allow");
    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline) {
      const clicked = await js<boolean>(`(() => {
        const dialog = __rcn.topDialog();
        return dialog ? __rcn.clickButton(dialog, ${JSON.stringify(allowLabels)}, { exact: true }) : false;
      })()`);
      if (clicked) {
        await page.settle(800);
        return true;
      }
      await page.settle(200);
    }
    return false;
  };

  const createWebCheckRoutine = async (name: string, url: string) => {
    await page.eval(`document.querySelector("[data-routines-trigger]")?.click()`);
    await page.waitFor("routines.title", 15_000);
    await page.click("routines.new");
    await page.waitFor("routines.bot", 10_000);
    await page.settle(400);

    await js(`(() => {
      const dialog = __rcn.topDialog();
      if (!dialog) throw new Error("new_routine_dialog_missing");
      const titleInput = dialog.querySelector("input:not([type])");
      if (!titleInput) throw new Error("routine_name_input_missing");
      __rcn.set(titleInput, ${JSON.stringify(name)});
      const botSelect = dialog.querySelector("select");
      if (botSelect && botSelect.options.length > 1) {
        __rcn.set(botSelect, botSelect.options[1].value);
      }
      const textarea = dialog.querySelector("textarea");
      if (!textarea) throw new Error("routine_instructions_missing");
      __rcn.set(textarea, "检查网页关键价格或版本是否变动。");
      if (!__rcn.clickButton(dialog, ${JSON.stringify(page.texts("routines.checkFirst.enable"))}, { exact: true })) {
        throw new Error("check_first_switch_missing");
      }
      return true;
    })()`);
    await page.settle(400);

    await js(`(() => {
      const dialog = __rcn.topDialog();
      if (!dialog) throw new Error("new_routine_dialog_missing");
      const urlInput = dialog.querySelector('input[type="url"]');
      if (!urlInput) throw new Error("check_url_input_missing");
      __rcn.set(urlInput, ${JSON.stringify(url)});
      if (!__rcn.clickButton(dialog, ${JSON.stringify(page.texts("routines.saveOnly"))}, { exact: true })) {
        throw new Error("routine_save_only_missing");
      }
      return true;
    })()`);
    await page.settle(500);
    await confirmLocalAccessIfShown();
    const refused = await page.has("routines.checkFirst.error.local_network_denied");
    if (refused) {
      throw new Error(
        `local_network_denied_for_host:${fixture.host} (run with an RFC 1918 interface or --arg bind=<rfc1918-ip>)`,
      );
    }
    await page.waitFor(name, 15_000);
    await page.settle(600);
  };

  const openRoutineDialog = async (name: string) => {
    const opened = await js<boolean>(`(() => {
      const btn = [...document.querySelectorAll("main button")].filter(__rcn.visible)
        .find((b) => (b.innerText || "").split("\\n")[0]?.trim() === ${JSON.stringify(name)});
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    if (!opened) throw new Error(`routine_not_found:${name}`);
    await page.settle(700);
    const openedCheckSettings = await js<boolean>(`(() => {
      const dialog = __rcn.topDialog();
      if (!dialog) return false;
      const row = [...dialog.querySelectorAll("button[aria-expanded]")].find((button) =>
        ${JSON.stringify(page.texts("routines.checkFirst.title"))}.some((label) =>
          __rcn.norm(button.innerText).startsWith(label)));
      if (!row) return false;
      if (row.getAttribute("aria-expanded") !== "true") row.click();
      return true;
    })()`);
    if (!openedCheckSettings) throw new Error("check_settings_missing");
  };

  const clickCheckNowAndWait = async () => {
    const checkNowLabels = page.texts("routines.checkFirst.checkNow");
    const checkingLabels = page.texts("routines.checkFirst.checking");
    const before = fixture.counts();
    await js(`(() => {
      const dialog = __rcn.topDialog();
      if (!dialog) throw new Error("routine_dialog_missing");
      if (!__rcn.clickButton(dialog, ${JSON.stringify(checkNowLabels)}, { exact: true })) {
        throw new Error("check_now_button_missing");
      }
      return true;
    })()`);
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      await page.settle(350);
      const state = await js<{ busy: boolean; outcome: string | null; text: string }>(`(() => {
        const dialog = __rcn.topDialog();
        const text = __rcn.norm(dialog?.innerText || "");
        const busy = !!__rcn.findButton(dialog || document, ${JSON.stringify(checkingLabels)}, { exact: true });
        const outcome = dialog?.querySelector("[data-outcome]")?.getAttribute("data-outcome") ?? null;
        return { busy, outcome, text };
      })()`);
      const after = fixture.counts();
      const fetched = after.baseline > before.baseline || after.threeStrikes > before.threeStrikes;
      if (!state.busy && fetched && state.outcome) return state;
    }
    throw new Error("check_now_timed_out");
  };

  const clickWhenReady = async (root: string, label: string, missing: string) => {
    const labels = page.texts(label);
    const deadline = Date.now() + 15_000;
    for (;;) {
      const clicked = await js<boolean>(`(() => {
        const row = ${root};
        return row ? __rcn.clickButton(row, ${JSON.stringify(labels)}, { exact: true }) : false;
      })()`);
      if (clicked) return;
      if (Date.now() > deadline) throw new Error(missing);
      await page.settle(150);
    }
  };

  const deleteOpenRoutine = async () => {
    await clickWhenReady(
      '__rcn.topDialog()?.querySelector(":scope > footer")',
      "routines.detail.deleteTask",
      "delete_routine_button_missing",
    );
    await clickWhenReady(
      `document.querySelector('dialog[open] [role="alertdialog"]')`,
      "routines.detail.deleteTask",
      "confirm_delete_routine_button_missing",
    );
    const deadline = Date.now() + 15_000;
    while (await js<boolean>("Boolean(__rcn.topDialog())")) {
      if (Date.now() > deadline) throw new Error("delete_routine_dialog_still_open");
      await page.settle(150);
    }
  };

  try {
    await step("reset-routines-page", async () => {
      await page.waitForApp(60_000);
      for (let i = 0; i < 3; i++) await page.key("Escape");
      return `fixture bound on ${fixture.host}:${fixture.port}`;
    });

    await step("baseline-double-fetch-auto-ignores-noise", async () => {
      await createWebCheckRoutine(ROUTINE_BASELINE, fixture.baselineUrl);
      await openRoutineDialog(ROUTINE_BASELINE);

      const baseline = await clickCheckNowAndWait();
      if (baseline.outcome !== "baseline") throw new Error(`expected_baseline:${baseline.outcome}`);
      const hitsAfterBaseline = fixture.counts().baseline;
      if (hitsAfterBaseline < 2) {
        throw new Error(`expected_baseline_double_fetch: hits=${hitsAfterBaseline}`);
      }
      await page.waitFor("routines.checkFirst.noiseSource.auto");
      const autoRule = await js<boolean>(`(() => {
        const dialog = __rcn.topDialog();
        return [...(dialog?.querySelectorAll("li") ?? [])].some((row) =>
          __rcn.visible(row) && row.innerText.includes("Live visit counter") &&
          !row.innerText.includes("Product status"));
      })()`);
      if (!autoRule) throw new Error("auto_noise_rule_did_not_stay_on_the_counter_line");

      const secondCheck = await clickCheckNowAndWait();
      if (secondCheck.outcome !== "unchanged") {
        throw new Error("subsequent_check_not_quiet_after_baseline_noise_ignore");
      }

      fixture.changePrice();
      const priceCheck = await clickCheckNowAndWait();
      if (priceCheck.outcome !== "changed")
        throw new Error("product_change_was_ignored_with_counter");
      const preview = await js<string>(`(() => {
        const change = [...(__rcn.topDialog()?.querySelectorAll("pre") ?? [])]
          .find((entry) => __rcn.visible(entry) && entry.innerText.includes("Price $59.00"));
        change?.scrollIntoView({ block: "center" });
        return change?.innerText ?? "";
      })()`);
      if (!preview.includes("Price $49.00") || !preview.includes("Price $59.00"))
        throw new Error("price_change_preview_missing_lines");
      await page.shot("price-change-preview");
      const rawMarkers = /^(--- a\/|\+\+\+ b\/|@@|\\ No newline at end of file)/m.test(preview);
      const markerEvidence = rawMarkers ? "raw diff headers present" : "no raw diff headers";

      await deleteOpenRoutine();
      return `baseline double-fetch hits=${hitsAfterBaseline}, counter stayed quiet, actual price change detected (${markerEvidence})`;
    });

    await step("three-strikes-noise-card-ignore-and-restore", async () => {
      await createWebCheckRoutine(ROUTINE_SUGGESTION, fixture.threeStrikesUrl);
      await openRoutineDialog(ROUTINE_SUGGESTION);

      // Run 1 establishes the steady baseline (fetches #1 & #2 match), then 3 single-line changes.
      const baseline = await clickCheckNowAndWait();
      if (baseline.outcome !== "baseline" || fixture.counts().threeStrikes !== 2)
        throw new Error(`expected_steady_suggestion_baseline:${baseline.outcome}`);
      for (let revision = 1; revision <= 3; revision += 1) {
        const check = await clickCheckNowAndWait();
        if (check.outcome !== "changed" || !check.text.includes(`revision-${revision}`))
          throw new Error(`expected_heartbeat_change:${revision}:${check.outcome}`);
      }

      const ignoreLabels = page.texts("routines.checkFirst.noiseIgnore");
      const keepLabels = page.texts("routines.checkFirst.noiseKeep");
      // The last-check result updates before the separate saved check status loads the card.
      await page.waitFor("routines.checkFirst.noiseIgnore", 15_000);
      const cardPresent = await js<boolean>(`(() => {
        const dialog = __rcn.topDialog();
        if (!dialog) return false;
        return !!__rcn.findButton(dialog, ${JSON.stringify(ignoreLabels)}, { exact: true })
          && !!__rcn.findButton(dialog, ${JSON.stringify(keepLabels)}, { exact: true });
      })()`);
      if (!cardPresent) {
        throw new Error("noise_suggestion_card_missing_after_3_checks");
      }

      await js(`(() => {
        const dialog = __rcn.topDialog();
        if (!__rcn.clickButton(dialog, ${JSON.stringify(ignoreLabels)}, { exact: true })) {
          throw new Error("noise_ignore_button_click_failed");
        }
        return true;
      })()`);
      await page.waitFor("routines.checkFirst.noiseRestore", 15_000);

      const postIgnore = await clickCheckNowAndWait();
      if (postIgnore.outcome !== "unchanged") {
        throw new Error("check_woke_again_after_user_ignored_noise_line");
      }

      const heartbeatRow = `[...(__rcn.topDialog()?.querySelectorAll("li") ?? [])]
        .find((row) => __rcn.visible(row) && row.innerText.includes("Mirror heartbeat batch: revision-3"))`;
      // The quiet check also reloads the saved status. Wait for the enabled action in its row.
      await clickWhenReady(
        heartbeatRow,
        "routines.checkFirst.noiseRestore",
        "noise_restore_button_missing",
      );
      const restoreDeadline = Date.now() + 15_000;
      while (await js<boolean>(`Boolean(${heartbeatRow})`)) {
        if (Date.now() > restoreDeadline) throw new Error("noise_rule_still_present_after_restore");
        await page.settle(150);
      }

      const restoredBaseline = await clickCheckNowAndWait();
      if (restoredBaseline.outcome !== "baseline")
        throw new Error("restore_did_not_reset_baseline");
      const restoredCheck = await clickCheckNowAndWait();
      if (restoredCheck.outcome !== "changed")
        throw new Error("restored_heartbeat_change_not_seen");

      await deleteOpenRoutine();
      return `3-in-a-row card appeared, ignore kept the next check quiet, and restore detected a later heartbeat (hits=${fixture.counts().threeStrikes})`;
    });
  } finally {
    await fixture.close().catch(() => {
      // Fixture server may already be closed after an aborted run.
    });
  }
}

export async function routineCheckNoise(
  page: Page,
  args: readonly string[] = [],
): Promise<FlowStep[]> {
  const steps: FlowStep[] = [];
  const step: FlowStepFn = async (name, run) => {
    try {
      const result = await run();
      steps.push({
        name,
        ok: true,
        ...(typeof result === "string" ? { detail: result.slice(0, 2000) } : {}),
        shot: await page.shot(name),
      });
    } catch (error) {
      steps.push({
        name,
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
        shot: await page.shot(`${name}-failed`).catch(() => undefined),
      });
    }
  };
  await runRoutineCheckNoise(page, step, args);
  return steps;
}

export default async function routineCheckNoiseScript(
  page: Page,
  step: FlowStepFn,
  env: FlowScriptEnv,
): Promise<void> {
  await runRoutineCheckNoise(page, step, env.args);
}
