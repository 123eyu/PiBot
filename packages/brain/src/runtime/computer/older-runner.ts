import { HostComputerMethods, RpcError, RpcErrorCodes } from "@pibot/protocol-base";

type Method = keyof typeof HostComputerMethods;

/**
 * What a read may ask for beyond the window itself. Without these the read is the same read, only
 * plainer, so a runner that does not know them can still answer it.
 */
const READ_EXTRAS = ["settle", "keepIds", "naming", "newWindow", "onlyWindow"] as const;

/** Refused steps in a row after which the answer says to stop trying steps of this kind. */
const REFUSED_OFTEN = 3;
/**
 * Refused steps in a row after which nothing more is sent in this run. Every one of them said what
 * to do instead, so this is a loop. A step that was carried out starts the count again; a read does
 * not, because reads work between any two refusals.
 */
const REFUSED_MAX = 10;

const ACTIONS = new Set<Method>([
  "host.computer.uiAction",
  "host.computer.keys",
  "host.computer.pointer",
]);

const notSent = (detail: string) => ({
  ok: false,
  code: "unsupported",
  detail,
  disposition: { delivered: "no", retry: "safe" },
});

/** The peer checks the input before anything runs, so this refusal means that nothing was done. */
const refusedInput = (error: unknown) =>
  error instanceof RpcError &&
  error.code === RpcErrorCodes.invalidParams &&
  error.message === "Schema validation failed";

function plainRead(input: unknown) {
  const plain = { ...(input as Record<string, unknown>) };
  let changed = false;
  for (const key of READ_EXTRAS) {
    if (plain[key] === undefined) continue;
    delete plain[key];
    changed = true;
  }
  return changed ? plain : undefined;
}

/**
 * Calls a runner that may be older than this app and refuses fields it does not know. A read is
 * asked again without its extras, and that is kept for the connection: an updated runner connects
 * anew. An action is never cut down, since its fields say what it does or guard it; it comes back
 * as not sent. Steps the runner knows always go out.
 */
export function olderRunnerCalls() {
  const plainReaders = new WeakSet<object>();
  const keepsLists = new WeakSet<object>();
  /** Refused steps in a row, by connection and run. */
  const refusals = new WeakMap<object, Map<string, number>>();
  // The input keeps the type the caller has for it, so what `send` gets is what it would have sent.
  return async <I, R>(
    connection: object,
    runId: string,
    method: Method,
    input: I,
    send: (input: I) => Promise<R>,
  ): Promise<R> => {
    const plain =
      method === "host.computer.uiTree" ? (plainRead(input) as I | undefined) : undefined;
    if (plain && plainReaders.has(connection)) return send(plain);
    // Asked before every card: each refusal would leave an open entry in the connection's ledger.
    const closesLists = method === "host.computer.closeLists";
    if (closesLists && keepsLists.has(connection)) return { closed: false } as R;
    const refused = refusals.get(connection)?.get(runId) ?? 0;
    if (ACTIONS.has(method) && refused >= REFUSED_MAX) return notSent("runner_older_end") as R;
    try {
      const result = await send(input);
      if (refused && ACTIONS.has(method) && (result as { ok?: unknown } | undefined)?.ok === true)
        refusals.get(connection)?.delete(runId);
      return result;
    } catch (error) {
      if (!refusedInput(error)) throw error;
      // Input that is wrong for this app as well is a fault here, not an older runner.
      if (!HostComputerMethods[method].params.safeParse(input).success) throw error;
      if (plain) {
        const result = await send(plain);
        plainReaders.add(connection);
        return result;
      }
      if (closesLists) {
        keepsLists.add(connection);
        return { closed: false } as R;
      }
      if (!ACTIONS.has(method)) throw error;
      const runs = refusals.get(connection) ?? new Map<string, number>();
      refusals.set(connection, runs.set(runId, refused + 1));
      return notSent(refused + 1 < REFUSED_OFTEN ? "runner_older_step" : "runner_older_stop") as R;
    }
  };
}
