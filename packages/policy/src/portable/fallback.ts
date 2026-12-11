// Decisions for the phone's fallback tools (no host reachable). Like the rest of the portable
// entry, they are made from the request alone: the computer's website level and listed domains
// travel in the request, and a page address is judged by its literal host (a phone has no
// resolver facts), so anything that names a private, local or metadata address is refused.
import { z } from "zod";
import { createPolicyTrace } from "../core/explain.ts";
import type { PolicyResult } from "../core/types.ts";

const level = z.enum(["never", "ask", "always"]);
export const PortableFallbackRequestSchema = z.discriminatedUnion("category", [
  z.strictObject({
    category: z.literal("web"),
    operation: z.enum(["search", "fetch"]),
    url: z.string().max(2048).optional(),
    /** The Bot's effective website level on the computer. */
    level,
    /** The host is on the computer's list, or the Bot holds "always allow" for reading pages. */
    listed: z.boolean(),
    /** A routine run with nobody to ask; `routine_auto` when its auto-approve is on. */
    unattended: z.enum(["routine", "routine_auto"]).optional(),
  }),
  /** To-dos, reminders, drafts and the routine-results cache: the phone's own records. */
  z.strictObject({
    category: z.literal("phone_local"),
    operation: z.enum(["todo_read", "todo_write", "reminder", "draft", "routine_results"]),
  }),
  /** Queueing a task for a host; the host decides the task itself again with its full policy. */
  z.strictObject({
    category: z.literal("work_dispatch"),
    unattended: z.literal(true).optional(),
  }),
]);
export type PortableFallbackRequest = z.infer<typeof PortableFallbackRequestSchema>;

const PRIVATE_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet"];
function privateIpv4(host: string) {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return undefined;
  const [a, b] = parts.map(Number) as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}
/** A host a phone must not read for a Bot: loopback, private ranges, link-local, local names. */
export function isPrivateHost(raw: string) {
  const host = raw
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (!host || host === "localhost") return true;
  // A single-label name only resolves inside a network (intranet, router, printer).
  if (!host.includes(".") && !host.includes(":")) return true;
  if (PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  const v4 = privateIpv4(host);
  if (v4 !== undefined) return v4;
  if (host.includes(":"))
    return (
      host === "::" ||
      host === "::1" ||
      /^f[cd]/.test(host) ||
      /^fe[89ab]/.test(host) ||
      host.startsWith("::ffff:")
    );
  // Numeric forms browsers accept as IPv4 (decimal, hex, octal) are never a public name.
  return /^(0x[0-9a-f]+|\d+)$/.test(host);
}

// The same reason code as the computer's routine auto-approve (core/routine-auto-approve.ts);
// importing that module would pull Node-only checks into the phone bundle.
const ROUTINE_AUTO_APPROVE_REASON = "routine_auto_approve";
type Outcome = Pick<PolicyResult, "decision" | "reason" | "explanation">;
export function decideFallback(request: PortableFallbackRequest): Outcome {
  const trace = createPolicyTrace();
  const result = (decision: PolicyResult["decision"], reason: string): Outcome => {
    const value = trace.result(
      { decision, reason, risk: "normal", facts: [], canRemember: false },
      "intrinsic",
    );
    return { decision: value.decision, reason: value.reason, explanation: value.explanation };
  };
  if (request.category === "phone_local") return result("allow", "phone_local_record");
  if (request.category === "work_dispatch")
    // Unattended (a routine run) only queues: the host asks again when it does the task.
    return request.unattended
      ? result("allow", "queued_for_host_recheck")
      : result("ask", "queue_confirmation");
  if (request.level === "never") return result("deny", "web_never");
  if (request.operation === "search") return result("allow", "phone_web_search");
  let url: URL;
  try {
    url = new URL(request.url ?? "");
  } catch {
    return result("deny", "invalid_url");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    return result("deny", "invalid_url");
  if (isPrivateHost(url.hostname)) return result("deny", "private_network_unavailable_on_phone");
  if (request.level === "always" || request.listed) return result("allow", "phone_web_read");
  // Auto-approve covers only reads like this one; without it nobody is there to ask.
  if (request.unattended === "routine_auto") return result("allow", ROUTINE_AUTO_APPROVE_REASON);
  if (request.unattended) return result("deny", "approval_unavailable_unattended");
  return result("ask", "phone_web_confirmation");
}
