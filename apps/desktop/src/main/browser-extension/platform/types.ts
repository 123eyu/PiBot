/** Platform-specific launcher the browser starts as Pi Bot's native host. */
export interface BrowserExtensionPlatform {
  launch(
    browser: "chrome" | "edge" | "brave" | "chromium" | "firefox" | "ego",
    signal?: AbortSignal,
  ): Promise<void>;
  /**
   * Browsers start the manifest's `path` with only their own arguments, so a small script carries
   * ours: which data folder (this instance) and, in development, the entry script.
   */
  createLauncher(options: {
    dataDir: string;
    executable: string;
    /** Script passed to the runtime (bundled helper-Node entry, or app entry in dev). */
    entry?: string;
    /** Extra flags before the browser's own arguments; defaults to `--pibot-browser-native-host`. */
    args?: readonly string[];
  }): Promise<string>;
  removeLauncher(path: string): Promise<void>;
}
