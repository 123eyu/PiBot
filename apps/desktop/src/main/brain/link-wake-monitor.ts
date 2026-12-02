import { networkInterfaces } from "node:os";
import type { RemoteWakeReason } from "@pibot/protocol";

export interface PowerWakeMonitor {
  on(event: "resume" | "unlock-screen", listener: () => void): unknown;
  off(event: "resume" | "unlock-screen", listener: () => void): unknown;
}

export interface LinkWakeMonitorOptions {
  monitor?: PowerWakeMonitor;
  interfaces?: () => ReturnType<typeof networkInterfaces>;
  pollMs?: number;
  debounceMs?: number;
  maxWaitMs?: number;
  onWake(event: { reason: RemoteWakeReason }): void;
}

/**
 * Deterministic fingerprint of non-internal network interfaces across macOS, Windows and Linux.
 * IPv6 link-local (fe80::) entries are skipped because NDP churn does not alter routable paths.
 */
export function networkInterfaceSignature(
  readInterfaces: () => ReturnType<typeof networkInterfaces> = networkInterfaces,
): string | undefined {
  let nics: ReturnType<typeof networkInterfaces>;
  try {
    nics = readInterfaces();
  } catch {
    return undefined;
  }
  const entries: string[] = [];
  for (const [name, list] of Object.entries(nics)) {
    if (!list) continue;
    for (const info of list) {
      if (info.internal) continue;
      const family = String(info.family);
      if (family === "IPv6" && info.address.toLowerCase().startsWith("fe80:")) continue;
      entries.push(`${name}|${family}|${info.address}|${info.netmask}`);
    }
  }
  entries.sort();
  return [...new Set(entries)].join("\n");
}

/**
 * Watches OS wake/unlock events and local network interface changes, coalescing bursts
 * (e.g. resume + unlock + Wi-Fi DHCP + VPN attach) into a single debounced recovery signal.
 */
export function createLinkWakeMonitor(options: LinkWakeMonitorOptions) {
  const readInterfaces = options.interfaces ?? networkInterfaces;
  const pollMs = options.pollMs ?? 3_000;
  const debounceMs = options.debounceMs ?? 800;
  const maxWaitMs = options.maxWaitMs ?? 3_000;
  let disposed = false;
  let lastSignature = networkInterfaceSignature(readInterfaces);
  let pendingReason: RemoteWakeReason | undefined;
  let burstStart: number | undefined;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    debounceTimer = undefined;
    if (disposed) return;
    const current = networkInterfaceSignature(readInterfaces);
    let reason: RemoteWakeReason = pendingReason ?? "wake";
    if (current !== undefined) {
      if (lastSignature !== undefined && current !== lastSignature) reason = "network_change";
      lastSignature = current;
    }
    pendingReason = undefined;
    burstStart = undefined;
    options.onWake({ reason });
  };

  const schedule = (reason: RemoteWakeReason) => {
    if (disposed) return;
    pendingReason =
      pendingReason === "network_change" || reason === "network_change" ? "network_change" : "wake";
    const now = Date.now();
    burstStart ??= now;
    clearTimeout(debounceTimer);
    const remaining = Math.max(0, maxWaitMs - (now - burstStart));
    debounceTimer = setTimeout(flush, Math.min(debounceMs, remaining));
    debounceTimer.unref?.();
  };

  const onPowerWake = () => {
    if (disposed) return;
    const current = networkInterfaceSignature(readInterfaces);
    if (current !== undefined && lastSignature !== undefined && current !== lastSignature) {
      lastSignature = current;
      schedule("network_change");
      return;
    }
    if (current !== undefined && lastSignature === undefined) lastSignature = current;
    schedule("wake");
  };

  const pollNetwork = () => {
    if (disposed) return;
    const current = networkInterfaceSignature(readInterfaces);
    if (current === undefined) return;
    if (lastSignature === undefined) {
      lastSignature = current;
      return;
    }
    if (current !== lastSignature) {
      lastSignature = current;
      schedule("network_change");
    }
  };

  const events = ["resume", "unlock-screen"] as const;
  for (const event of events) options.monitor?.on(event, onPowerWake);
  const pollTimer = setInterval(pollNetwork, pollMs);
  pollTimer.unref?.();

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      clearInterval(pollTimer);
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
      pendingReason = undefined;
      burstStart = undefined;
      for (const event of events) options.monitor?.off(event, onPowerWake);
    },
  };
}
