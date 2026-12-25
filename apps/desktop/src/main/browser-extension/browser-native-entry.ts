import { execFile } from "node:child_process";
import { readFile, readlink } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveDataDir } from "@pibot/storage/data-dir";
import { ExtensionEndpointSchema, extensionEndpointFile } from "./extension-server.ts";
import { readNativeMessages, writeNativeMessage } from "./native-messaging.ts";

/**
 * The process a browser starts for the extension (through the launcher, which sets
 * PIBOT_DATA_DIR). It relays the browser's framed messages to the running Pi Bot's extension
 * endpoint and back; it reads no message itself and logs nothing about them.
 */
export async function startBrowserNativeEntry(options: {
  env: Readonly<NodeJS.ProcessEnv>;
  dev: boolean;
}): Promise<number> {
  const dataDir = resolveDataDir({
    platform: process.platform,
    env: options.env,
    homedir: homedir(),
    dev: options.dev,
  });
  // Pi Bot is not running (or too old to have the endpoint): the extension sees a disconnect.
  const { endpoint, token } = ExtensionEndpointSchema.parse(
    JSON.parse(await readFile(extensionEndpointFile(join(dataDir, "background-runtime")), "utf8")),
  );
  const tcp = /^tcp:127\.0\.0\.1:(\d{1,5})$/.exec(endpoint);
  const socket: Socket = tcp
    ? createConnection({ host: "127.0.0.1", port: Number(tcp[1]) })
    : createConnection(endpoint);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  const app = await launchingApp();
  socket.write(`${JSON.stringify({ auth: token, ...(app ? { app } : {}) })}\n`);
  // Windows takes about a second to say it, so nothing waits for the answer there.
  if (process.platform === "win32")
    void windowsLauncher().then((id) => {
      if (id && !socket.destroyed) socket.write(`${JSON.stringify({ event: "app", app: id })}\n`);
    });
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      void writeNativeMessage(process.stdout, JSON.parse(line)).catch(() => socket.destroy());
    }
  });
  const ended = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  try {
    const reading = (async () => {
      for await (const message of readNativeMessages(process.stdin))
        socket.write(`${JSON.stringify(message)}\n`);
    })();
    // The browser closing stdin, or Pi Bot closing the socket, ends the host.
    await Promise.race([reading, ended]);
    return 0;
  } catch {
    return 1;
  } finally {
    socket.destroy();
  }
}

const output = (file: string, args: string[], timeout = 2000) =>
  new Promise<string>((resolve, reject) =>
    execFile(file, args, { timeout, maxBuffer: 64 * 1024, windowsHide: true }, (error, stdout) =>
      error ? reject(error) : resolve(stdout.trim()),
    ),
  );

/**
 * The app id (as on macOS) for a browser's program. Only the last folders count: the person's own
 * folder may be called anything. Unknown programs stay unknown.
 */
export function browserAppOf(program: string): string | undefined {
  const path = program.toLowerCase().split(/[\\/]/).slice(-4).join("/");
  if (/msedge|microsoft-edge|microsoft\/edge/.test(path)) return "com.microsoft.edgemac";
  if (path.includes("brave")) return "com.brave.browser";
  if (path.includes("chromium")) return "org.chromium.chromium";
  if (/google-chrome|google\/chrome/.test(path)) return "com.google.chrome";
  return undefined;
}

/** The browser starts our .cmd through cmd.exe, so it is one or two processes up. */
async function windowsLauncher(): Promise<string | undefined> {
  // Only this number of ours goes into the command text.
  const script = `$p=${Math.trunc(process.ppid)};1..3|%{$x=Get-CimInstance Win32_Process -Filter "ProcessId=$p";if($x){$x.ExecutablePath;$p=$x.ParentProcessId}}`;
  try {
    const paths = await output(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      8000,
    );
    for (const path of paths.split(/\r?\n/)) {
      const app = browserAppOf(path.trim());
      if (app) return app;
    }
  } catch {
    // Not known then, as before: the hello still names the engine.
  }
  return undefined;
}

/**
 * The bundle id of the browser that started this host (the launcher execs us, so our parent is
 * the browser). Edge, Brave and ego lite run Chrome's extension, so this is the only way Pi Bot
 * can tell them apart when several are open.
 */
async function launchingApp(): Promise<string | undefined> {
  if (process.platform === "linux")
    return readlink(`/proc/${process.ppid}/exe`).then(browserAppOf, () => undefined);
  if (process.platform !== "darwin") return undefined;
  try {
    const path = await output("/bin/ps", ["-o", "comm=", "-p", String(process.ppid)]);
    const app = /^(\/.+?\.app)\/Contents\/MacOS\//.exec(path)?.[1];
    if (!app) return undefined;
    const id = await output("/usr/bin/defaults", [
      "read",
      join(app, "Contents", "Info"),
      "CFBundleIdentifier",
    ]);
    return /^[\w.-]{1,200}$/.test(id) ? id : undefined;
  } catch {
    // Unknown launcher: the extension's own hello still names it, as before.
    return undefined;
  }
}
