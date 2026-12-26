import { access, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createNavigationCheck, type UserBrowser } from "@pibot/browser/host";
import { EXTENSION_TAKEOVER_VERSION, extensionVersionAtLeast } from "@pibot/browser-contract";
import { browserPlatform as botBrowserPlatform } from "../browser-adapter/platform.ts";
import type { DesktopRegistrationSkipReason } from "../window/login-item-scope.ts";
import { type BrowserDetection, detectDefaultBrowser } from "./browser-detection.ts";
import type { ExtensionHost } from "./extension-host.ts";
import { startExtensionServer } from "./extension-server.ts";
import { extensionVersions } from "./extension-versions.ts";
import {
  BROWSERS,
  browserProfileRoot,
  type NativeBrowser,
  nativeManifestLauncher,
  registerNativeManifest,
  revokeNativeManifest,
} from "./native-registration.ts";
import { browserExtensionPlatform } from "./platform/index.ts";

const NAMES = {
  chrome: "Google Chrome",
  edge: "Microsoft Edge",
  brave: "Brave",
  chromium: "Chromium",
  firefox: "Firefox",
  ego: "ego lite",
  safari: "Safari",
  other: "",
} as const;
const RECOMMEND_ORDER: readonly NativeBrowser[] = [
  "chrome",
  "firefox",
  "edge",
  "brave",
  "chromium",
];
const DETECT_MS = 60_000;

async function detectInstalledBrowsers(
  platform: NodeJS.Platform,
  home: string,
): Promise<{ id: NativeBrowser; name: string }[]> {
  const localAppData = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
  const appData = process.env.APPDATA ?? join(home, "AppData", "Roaming");
  const winRoots: Record<NativeBrowser, string> = {
    chrome: join(localAppData, "Google", "Chrome", "User Data"),
    edge: join(localAppData, "Microsoft", "Edge", "User Data"),
    brave: join(localAppData, "BraveSoftware", "Brave-Browser", "User Data"),
    chromium: join(localAppData, "Chromium", "User Data"),
    firefox: join(appData, "Mozilla", "Firefox"),
  };
  const found: { id: NativeBrowser; name: string }[] = [];
  for (const id of RECOMMEND_ORDER) {
    const dir = platform === "win32" ? winRoots[id] : browserProfileRoot(platform, home, id);
    if (!dir) continue;
    try {
      await access(dir);
      found.push({ id, name: NAMES[id] });
    } catch {
      // Directory absent means the browser has no profile on this machine.
    }
  }
  return found;
}

/**
 * The desktop's half of "Bots work in the user's own browser": the extension endpoint, the
 * default browser, the native messaging manifests and the address policy for navigation checks.
 */
export async function createUserBrowser(options: {
  dataDir: string;
  registrationSkipReason: DesktopRegistrationSkipReason | undefined;
  executable: string;
  entry?: string;
  args?: readonly string[];
  logger: { info(message: string): void; warn(message: string): void };
  /** Tell brain about a fallback (one grey line in the run's topic). */
  fallback(
    botId: string,
    runId: string,
    reason?: "update_required" | "needs_approval" | "not_responding" | "dialog_open",
  ): void;
  /** Tell brain the person took a Bot's tab over or gave it back (audited when it ends). */
  takeover(input: {
    botId: string;
    on: boolean;
    browser: (typeof BROWSERS)[number] | "unknown";
    domain?: string;
    durationMs?: number;
  }): void;
  changed(): void;
}): Promise<UserBrowser & { close(): Promise<void> }> {
  const stops = new Set<string>();
  const told = new Set<string>();
  // Bots whose tab the person has taken over from the pill, and through which connection.
  const takeovers = new Map<string, { since: number; host: ExtensionHost }>();
  const browserOf = (host: ExtensionHost) =>
    BROWSERS.find((known) => known === host.browser) ?? "unknown";
  const endTakeover = (botId: string, domain?: string) => {
    const taken = takeovers.get(botId);
    if (!taken) return;
    takeovers.delete(botId);
    options.takeover({
      botId,
      on: false,
      browser: browserOf(taken.host),
      ...(domain ? { domain } : {}),
      durationMs: Math.max(0, Date.now() - taken.since),
    });
  };
  const seenPath = join(options.dataDir, "background-runtime", "browser-extension-seen.json");
  type Seen = Partial<Record<(typeof BROWSERS)[number], number>>;
  // Which browsers' extensions have said hello, and when: the browser to start when none is open.
  const seen: Seen = await readFile(seenPath, "utf8").then(
    (value) => {
      const parsed: unknown = JSON.parse(value);
      const out: Seen = {};
      if (parsed && typeof parsed === "object")
        for (const browser of BROWSERS) {
          const at = (parsed as Record<string, unknown>)[browser];
          if (typeof at === "number" && Number.isFinite(at)) out[browser] = at;
        }
      return out;
    },
    // Missing or unreadable: no browser has connected yet on this data folder.
    () => ({}),
  );
  const versions = await extensionVersions(options.dataDir, options.logger);
  // A start attempt found no extension; with an old version on record that means "allow it".
  let startFailed = false;
  // Browsers whose extension connected since Pi Bot started, where it is certain which one it was.
  const connectedFrom = new Set<string>();
  let server: Awaited<ReturnType<typeof startExtensionServer>> | undefined;
  server = await startExtensionServer({
    dataDir: options.dataDir,
    logger: options.logger,
    onChange: () => {
      for (const id of [...BROWSERS, "ego"]) if (server?.find(id)) connectedFrom.add(id);
      const browser = server?.host?.browser as (typeof BROWSERS)[number] | undefined;
      const version = server?.host?.version;
      if (browser && version) versions.remember(browser, version);
      if (browser) {
        startFailed = false;
        seen[browser] = Date.now();
        void writeFile(seenPath, JSON.stringify(seen), { mode: 0o600 }).catch(() =>
          options.logger.warn(
            JSON.stringify({ module: "browser-extension", event: "seen_write_failed" }),
          ),
        );
      }
      options.changed();
    },
    events: {
      // The toolbar's stop: the Bot's next page action ends with a clear "stopped in your browser".
      stop: ({ botId }) => {
        stops.add(botId);
      },
      takeover: ({ botId, on, domain }, host) => {
        if (!on) {
          endTakeover(botId, domain);
          return;
        }
        if (takeovers.has(botId)) return;
        if (takeovers.size >= 256) endTakeover(takeovers.keys().next().value ?? "");
        takeovers.set(botId, { since: Date.now(), host });
        options.takeover({ botId, on: true, browser: browserOf(host) });
      },
    },
    // A browser that went away cannot be holding a tab for the person any more.
    onClosed: (host) => {
      for (const [botId, taken] of [...takeovers]) if (taken.host === host) endTakeover(botId);
    },
    // With several browsers connected (say ego lite and Chrome), Bots work in the default one.
    preferred: () => (detected?.value.kind === "supported" ? detected.value.browser : undefined),
  });
  const navigation = createNavigationCheck(botBrowserPlatform().address);
  let detected: { at: number; value: BrowserDetection } | undefined;
  const detect = async () => {
    if (!detected || performance.now() - detected.at > DETECT_MS)
      detected = { at: performance.now(), value: await detectDefaultBrowser(process.platform) };
    return detected.value;
  };
  // Detection runs a system command; keep a fresh answer so routing never waits on it.
  void detect();
  const platform = browserExtensionPlatform();
  // One start attempt at a time, and after a browser that was started never connected (the
  // extension was removed, the browser is broken) page actions go straight to the Bot browser for
  // a while instead of each waiting out the 15 s.
  // Kept apart for each browser asked for, so one that fails does not hold up another.
  type Wanted = Parameters<NonNullable<UserBrowser["ensureConnected"]>>[1];
  // `undefined`: the caller that started it was stopped, which says nothing about the browser.
  const starting = new Map<Wanted, Promise<boolean | undefined>>();
  const failedAt = new Map<Wanted, number>();
  const ensureConnected = (signal?: AbortSignal, wanted?: Wanted): Promise<boolean> => {
    if (wanted ? server?.find(wanted) : server?.host) return Promise.resolve(true);
    if (Date.now() - (failedAt.get(wanted) ?? 0) < 5 * 60_000) return Promise.resolve(false);
    const running = starting.get(wanted);
    if (running)
      return running.then(
        (ok) => ok ?? (signal?.aborted ? false : ensureConnected(signal, wanted)),
      );
    const start = (wanted ? startWanted(wanted, signal) : startBrowser(signal))
      .then(
        (ok) => {
          if (!ok && signal?.aborted) return undefined;
          if (!ok) failedAt.set(wanted, Date.now());
          if (!wanted) startFailed = !ok;
          return ok;
        },
        () => {
          if (signal?.aborted) return undefined;
          failedAt.set(wanted, Date.now());
          if (!wanted) startFailed = true;
          return false;
        },
      )
      .finally(() => {
        starting.delete(wanted);
      });
    starting.set(wanted, start);
    return start.then((ok) => ok ?? false);
  };
  const connects = async (there: () => boolean, signal?: AbortSignal, withinMs = 15_000) => {
    const deadline = Date.now() + withinMs;
    while (Date.now() < deadline) {
      if (there()) return true;
      await new Promise((resolve) => setTimeout(resolve, 250));
      signal?.throwIfAborted();
    }
    return there();
  };
  /**
   * This browser and no other. It is started only when its extension has connected before. The
   * list on disk cannot tell Chromium browsers apart (all say "chrome"): then there is just a
   * short wait for one that is reconnecting, since the address opens the browser anyway.
   */
  const startWanted = async (wanted: NonNullable<Wanted>, signal?: AbortSignal) => {
    if (wanted === "safari") return false;
    const known = connectedFrom.has(wanted) || (wanted === "firefox" && !!seen.firefox);
    if (known) await platform.launch(wanted, signal).catch(() => undefined);
    else if (!seen.chrome || wanted === "firefox") return false;
    return connects(() => !!server?.find(wanted), signal, known ? 15_000 : 2_000);
  };
  const startBrowser = async (signal?: AbortSignal) => {
    const value = await detect();
    const candidates = BROWSERS.filter((browser) => seen[browser]);
    // ego lite runs the Chrome Web Store build, which says hello as "chrome", and reads Chrome's
    // native messaging hosts: when it is the default browser, start it rather than Chrome.
    const egoDefault = value.kind === "supported" && value.browser === "ego" && !!seen.chrome;
    const connectedDefault =
      value.kind === "supported" && value.browser !== "ego" && candidates.includes(value.browser);
    const browser =
      value.kind === "supported" && (connectedDefault || egoDefault)
        ? value.browser
        : candidates.sort((a, b) => (seen[b] ?? 0) - (seen[a] ?? 0))[0];
    if (!browser) return false;
    await platform.launch(browser, signal).catch(() => undefined);
    return connects(() => !!server?.host, signal);
  };
  /**
   * Drops the connection Bots use and waits for the extension to come back: it reconnects about
   * two seconds after a disconnect. With `start`, a browser that does not come back is started.
   */
  const reconnect = async (signal?: AbortSignal, options: { start?: boolean } = {}) => {
    signal?.throwIfAborted();
    const before = server?.host;
    if (before) server?.drop();
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline && !signal?.aborted) {
      // The server keeps Bots on the browser they were using, so this is that browser back.
      const host = server?.host;
      if (host && host !== before) return true;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (server?.host) return true;
    if (!options.start || signal?.aborted) return false;
    // The person asked for it: an earlier failed start must not hold this one back.
    failedAt.clear();
    return ensureConnected(signal);
  };
  let registered = false;
  let registration: "separate_data_dir" | "other_instance" | "registration_failed" | undefined =
    options.registrationSkipReason ? "separate_data_dir" : undefined;
  if (options.registrationSkipReason)
    options.logger.info(
      JSON.stringify({
        module: "browser-extension",
        event: "register_skipped",
        reason: options.registrationSkipReason,
      }),
    );
  const home = homedir();
  const log = (event: string, browser: NativeBrowser, reason: string) =>
    options.logger.info(JSON.stringify({ module: "browser-extension", event, browser, reason }));
  // The manifest names one launcher; which Pi Bot it belongs to is that launcher's data folder.
  const launcherFor = (browser: NativeBrowser) =>
    nativeManifestLauncher({ platform: process.platform, home, browser });
  const exists = (path: string) =>
    access(path).then(
      () => true,
      () => false,
    );
  let ownLauncher: string | undefined;
  /** Removes only manifests that start this instance's own launcher. */
  const revokeOwn = async (reason: string) => {
    if (!ownLauncher) return;
    for (const browser of BROWSERS) {
      if ((await launcherFor(browser)) !== ownLauncher) continue;
      if (await revokeNativeManifest({ platform: process.platform, home, browser }))
        log("revoked", browser, reason);
    }
  };
  const register = async (
    enabled: boolean,
    request: { explicit?: boolean; takeOver?: boolean },
  ) => {
    // Enable, takeover and disable all touch the account's browser host registrations.
    if (options.registrationSkipReason) return;
    ownLauncher ??= await platform.createLauncher({
      dataDir: options.dataDir,
      executable: options.executable,
      entry: options.entry,
      args: options.args,
    });
    if (!enabled) {
      await revokeOwn("preference_off");
      registered = false;
      registration = undefined;
      return;
    }
    let other = false;
    for (const browser of BROWSERS) {
      // Only browsers this user has (their profile folder exists); Windows reads the registry.
      const root = browserProfileRoot(process.platform, home, browser);
      if (
        root &&
        !(await stat(root).then(
          (info) => info.isDirectory(),
          () => false,
        ))
      )
        continue;
      const current = await launcherFor(browser);
      // Another Pi Bot whose launcher still exists keeps its manifest unless the user confirms.
      if (current && current !== ownLauncher && (await exists(current)) && !request.takeOver) {
        other = true;
        log("register_kept_other", browser, "other_instance");
        continue;
      }
      if (
        await registerNativeManifest({
          platform: process.platform,
          home,
          browser,
          launcher: ownLauncher,
        })
      )
        log(
          "registered",
          browser,
          request.takeOver
            ? "user_takeover"
            : current && current !== ownLauncher
              ? "stale_manifest"
              : request.explicit
                ? "user_enabled"
                : "default_install",
        );
    }
    registered = true;
    registration = other ? "other_instance" : undefined;
  };
  let registrationWork = Promise.resolve();
  return {
    reconnected: (signal?: AbortSignal) => server?.reconnected(signal) ?? Promise.resolve(),
    defaultBrowser: async () => {
      const value = await detect();
      return value.browser;
    },
    extension: (browser) => {
      const host = browser ? server?.find(browser) : server?.host;
      return host
        ? {
            call: (method, params, signal) => {
              server?.used(host);
              return host.call(method as never, params, signal);
            },
          }
        : undefined;
    },
    browserId: () => {
      const browser = server?.host?.browser;
      return BROWSERS.find((known) => known === browser);
    },
    connection: (browser) => {
      const host = browser ? server?.find(browser) : server?.host;
      const identity = host?.identity;
      return host && identity ? { ...identity, version: host.version ?? "" } : undefined;
    },
    needsApproval: () => !server?.host && startFailed && versions.awaitingPermission(),
    ensureConnected,
    reconnect,
    supported: () => detected?.value.kind === "supported" || Object.keys(seen).length > 0,
    navigation,
    takeStop: (botId: string) => stops.delete(botId),
    takenOver: (botId: string) => takeovers.has(botId),
    reveal: async (botId: string, signal?: AbortSignal) => {
      const host = server?.host;
      // Older extensions drop a method they do not know; the call would only time out.
      if (!host || !extensionVersionAtLeast(host.version, EXTENSION_TAKEOVER_VERSION)) return false;
      return host.call("reveal", { botId }, signal).then(
        () => true,
        // The chat line tells the person to find the window themselves; nothing else to do.
        () => false,
      );
    },
    fallback: (botId, runId, reason) => {
      // Every page action of a run without the extension lands here; tell the brain once per run.
      const key = `${runId}:${reason ?? ""}`;
      if (!runId) {
        // Without a run the brain cannot find the topic for the line.
        options.logger.warn(
          JSON.stringify({ module: "browser-extension", event: "fallback_no_run", botId }),
        );
        return;
      }
      if (told.has(key)) return;
      told.add(key);
      if (told.size > 500) told.delete(told.values().next().value as string);
      options.fallback(botId, runId, reason);
    },
    async status() {
      const value = await detect();
      const id = value.kind === "supported" ? value.browser : (value.browser ?? null);
      const active = server?.host?.id as keyof typeof NAMES | undefined;
      const installedBrowsers =
        value.kind === "supported"
          ? undefined
          : await detectInstalledBrowsers(process.platform, home);
      return {
        defaultBrowser: id ? { id, name: NAMES[id] } : null,
        supported: value.kind === "supported",
        ...(installedBrowsers?.length ? { installedBrowsers } : {}),
        ...(registration && !server?.host ? { registration } : {}),
        ...(!server?.host && startFailed && versions.awaitingPermission()
          ? { needsApproval: true as const }
          : {}),
        // The Chrome build of the extension also runs in Edge, Brave and Chromium and says
        // "chrome" there, so it cannot tell those apart from Chrome; naming Chrome would be wrong
        // when the default Edge is the one connected (Windows acceptance 2026-12-12).
        ...(active &&
        active !== id &&
        NAMES[active] &&
        !(active === "chrome" && (id === "edge" || id === "brave" || id === "chromium"))
          ? { activeBrowser: { name: NAMES[active] } }
          : {}),
        extension: server?.host
          ? "connected"
          : registered && Object.keys(seen).length > 0
            ? "installed"
            : value.kind === "supported"
              ? "not_installed"
              : "unsupported",
      };
    },
    register(enabled, request = {}) {
      const work = registrationWork
        .then(() => register(enabled, request))
        .catch((error: unknown) => {
          if (!enabled) throw error;
          registered = false;
          registration = "registration_failed";
          options.logger.warn(
            JSON.stringify({ module: "browser-extension", event: "register_failed" }),
          );
        });
      registrationWork = work.catch(() => {
        // A failed disable is reported by its caller. Later requests can still retry.
      });
      return work;
    },
    close: async () => {
      await server?.close();
    },
  };
}
