import { createConnectorConnectionFactory } from "@pibot/agent";
import type { CapabilityContext } from "@pibot/brain/kit";
import { startUnisolatedConnectorServer, windowsSystemRoot } from "@pibot/execution";
import type { ControlledPhone, PhoneControlView } from "@pibot/remote-contract";
import { PinkyClient } from "./client.ts";
import { pinkyDriver } from "./driver.ts";
import { locatePinky, pinkySupported } from "./locate.ts";

/** What a Windows program needs to find the person's folders and its own named pipe. */
const WINDOWS_ENV = [
  "PATH",
  "PATHEXT",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "USERNAME",
  "TEMP",
  "TMP",
  "LANG",
];

function windowsEnv(env: Readonly<NodeJS.ProcessEnv>) {
  const keys = new Map(Object.keys(env).map((key) => [key.toUpperCase(), key]));
  return Object.fromEntries(
    WINDOWS_ENV.flatMap((name) => {
      const value = env[keys.get(name) ?? name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

export interface PinkyOptions {
  /** Whether the person turned on "phones through Pinky"; nothing starts while it is off. */
  enabled(): boolean;
  known(): ControlledPhone[];
  learned(phone: ControlledPhone): void;
}

/**
 * Pinky (github.com/DIYgod/pinky) as a phone driver. Its `mcp` command is a thin pipe to the
 * Pinky app's gateway over a socket only this user can open, so it runs as the person, outside
 * the sandbox: the settings switch that turns it on says so, and it is started and stopped
 * through packages/execution like every other program Pi Bot runs. Pi Bot never downloads,
 * installs or updates Pinky.
 */
export function createPinky(ctx: CapabilityContext, options: PinkyOptions) {
  const { platform, env, userHome } = ctx.local.deps;
  const warn = (code: string) =>
    ctx.logger.warn(JSON.stringify({ module: "remote", event: "pinky", code }));
  let located: { at: number; program?: string } | undefined;
  const locate = async (signal: AbortSignal) => {
    if (!pinkySupported(platform)) return undefined;
    // A short memory spares the disk on every list; installing or removing Pinky shows within it.
    if (located && Date.now() - located.at < 30_000) return located.program;
    const program = await locatePinky({ platform, env, userHome }, signal);
    located = { at: Date.now(), ...(program ? { program } : {}) };
    return program;
  };
  const client: PinkyClient = new PinkyClient({
    locate: async (signal) => (options.enabled() ? locate(signal) : undefined),
    start: (program, signal) =>
      startUnisolatedConnectorServer({
        platform,
        command: program,
        args: ["mcp"],
        cwd: userHome,
        ...(platform === "win32"
          ? { env: windowsEnv(env), windowsRoot: windowsSystemRoot(env), proxyEnv: {} }
          : { env: {}, outsideSandbox: { userHome, userEnv: env } }),
        signal,
        redactor: ctx.redactor,
      }),
    factory: createConnectorConnectionFactory(ctx.fetch),
    warn,
    beforeStop: () => pinky.release(),
  });
  const pinky = pinkyDriver({
    client,
    installed: async (signal) => options.enabled() && !!(await locate(signal)),
    known: options.known,
    learned: options.learned,
  });
  return {
    driver: pinky.driver,
    async status(signal: AbortSignal): Promise<PhoneControlView["pinky"]["status"]> {
      if (!pinkySupported(platform)) return "unsupported_platform";
      located = undefined;
      return (await locate(signal)) ? "installed" : "not_installed";
    },
    /** The switch went off: stop Pinky now instead of at the idle timeout. */
    stop: () => client.close(),
  };
}
