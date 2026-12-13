/**
 * The desktop's OS (`process.platform` values) and restart action, read from the preload bridge.
 * Capability UIs use this instead of `window.pibot`, whose full type belongs to the desktop app.
 */
type PreloadBridge = {
  platform?: string;
  restartApp?: () => Promise<{ status: "requested" }>;
};

const bridge = () => (globalThis as { pibot?: PreloadBridge }).pibot;

export function hostPlatform(): string | undefined {
  return bridge()?.platform;
}

export function canRestartApp(): boolean {
  return typeof bridge()?.restartApp === "function";
}

export function restartApp(): Promise<{ status: "requested" }> {
  const fn = bridge()?.restartApp;
  if (!fn) return Promise.reject(new Error("restart_unavailable"));
  return fn();
}
