import { chmod, lstat, realpath, unlink } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { Methods } from "@pibot/protocol";
import { z } from "zod";

export const ControlRequestSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("status") }),
  z.strictObject({ operation: z.literal("setupProviders") }),
  z.strictObject({
    operation: z.literal("setupKey"),
    params: Methods["providers.setApiKey"].params,
  }),
  z.strictObject({ operation: z.literal("setupTest"), params: Methods["providers.test"].params }),
  z.strictObject({ operation: z.literal("setupModels"), provider: z.string().min(1) }),
  z.strictObject({
    operation: z.literal("setupDefault"),
    provider: z.string().min(1),
    model: z.string().min(1),
  }),
  z.strictObject({ operation: z.literal("agents"), refresh: z.boolean().optional() }),
  z.strictObject({
    operation: z.literal("addAgent"),
    params: Methods["externalAgents.createBot"].params,
    installAdapter: z.literal(true).optional(),
  }),

  z.strictObject({ operation: z.literal("devices") }),
  z.strictObject({
    operation: z.literal("pair"),
    name: z.string().min(1).max(80).optional(),
    kind: z.literal("runner").optional(),
  }),
  z.strictObject({ operation: z.literal("revoke"), device: z.string().min(1).max(100) }),
]);
export type ControlRequest = z.infer<typeof ControlRequestSchema>;
const ReplySchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), result: z.unknown() }),
  z.strictObject({ ok: z.literal(false), error: z.string().max(100) }),
]);
const SOCKET = "brain.sock";

export async function privateDirectory(root: string) {
  if (process.platform === "win32") throw new Error("resident_platform_unsupported");
  const stat = await lstat(root);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077)
    throw new Error("resident_data_directory_must_be_private");
}

async function leftoverSocket(path: string) {
  const stat = await lstat(path);
  if (!stat.isSocket() || stat.uid !== process.getuid?.()) return false;
  return new Promise<boolean>((resolve) => {
    const socket = createConnection(path);
    socket.setTimeout(1500, () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      socket.destroy();
      resolve(error.code === "ECONNREFUSED");
    });
  });
}

function requestLine(socket: Socket, limit: number, receive: (line: string) => void) {
  let data = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    data += chunk;
    if (Buffer.byteLength(data) > limit) return socket.destroy();
    const newline = data.indexOf("\n");
    if (newline >= 0) {
      socket.pause();
      receive(data.slice(0, newline));
    }
  });
}
const errorCode = (error: unknown) =>
  error instanceof Error && /^[a-z0-9_]{1,80}$/.test(error.message)
    ? error.message
    : "control_failed";

export async function startResidentControl(
  root: string,
  handle: (request: ControlRequest) => Promise<unknown>,
) {
  await privateDirectory(root);
  const path = join(root, SOCKET);
  const clients = new Set<Socket>();
  const server = createServer((socket) => {
    clients.add(socket);
    socket.setTimeout(100_000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("close", () => clients.delete(socket));
    requestLine(socket, 32_768, (line) => {
      void (async () => {
        try {
          const request = ControlRequestSchema.parse(JSON.parse(line));
          socket.end(`${JSON.stringify({ ok: true, result: await handle(request) })}\n`);
        } catch (error) {
          socket.end(`${JSON.stringify({ ok: false, error: errorCode(error) })}\n`);
        }
      })();
    });
  });
  server.maxConnections = 16;
  const listen = () =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        resolve();
      });
    });
  await listen().catch(async (error: NodeJS.ErrnoException) => {
    // The caller already holds the exclusive data-directory claim, so a socket left here is from
    // a brain that crashed. It is removed only if it is our own socket and nothing answers on it.
    if (error.code !== "EADDRINUSE" || !(await leftoverSocket(path))) throw error;
    await unlink(path);
    await listen();
  });
  // Node creates the socket before chmod; the verified 0700 parent protects that interval.
  const identity = await (async () => {
    try {
      await chmod(path, 0o600);
      return await lstat(path);
    } catch (error) {
      for (const socket of clients) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      throw error;
    }
  })();
  return async () => {
    for (const socket of clients) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    // Node normally removes the socket itself. If it did not, only unlink our own.
    try {
      const current = await lstat(path);
      if (current.ino === identity.ino && current.dev === identity.dev) await unlink(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  };
}

export async function residentRequest(dataDir: string, request: ControlRequest) {
  const root = await realpath(dataDir);
  await privateDirectory(root);
  const path = join(root, SOCKET);
  const stat = await lstat(path);
  if (!stat.isSocket() || stat.uid !== process.getuid?.() || stat.mode & 0o077)
    throw new Error("resident_control_unavailable");
  return new Promise<unknown>((resolve, reject) => {
    const socket = createConnection(path, () => {
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.setTimeout(100_000, () => socket.destroy(new Error("control_timeout")));
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("control_closed")));
    requestLine(socket, 1_000_000, (line) => {
      try {
        const reply = ReplySchema.parse(JSON.parse(line));
        if (!reply.ok) throw new Error(reply.error);
        resolve(reply.result);
      } catch (error) {
        reject(error);
      } finally {
        socket.destroy();
      }
    });
  });
}
