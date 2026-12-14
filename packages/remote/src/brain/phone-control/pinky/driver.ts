import {
  type ControlledPhone,
  type PhoneAction,
  type PhoneActResult,
  type PhoneControlDriver,
  PhoneControlError,
  type PhoneRunResult,
  type PhoneScreen,
} from "@pibot/remote-contract";
import type { PinkyClient } from "./client.ts";
import { type PinkyReply, pinkyScreen, pinkyStatus } from "./parse.ts";

/** Shown to the person in Pinky as the task of every lease Pi Bot holds. */
const TASK = "Pi Bot";
/** Pinky picks the phone itself: the one online, when exactly one is. */
export const PINKY_ANY_PHONE = "pinky:*";
const prefix = "pinky:";

export interface PinkyDriverDeps {
  client: PinkyClient;
  installed(signal: AbortSignal): Promise<boolean>;
  /** Pinky phones Bots used before (for the list); Pinky itself has no listing tool. */
  known(): ControlledPhone[];
  /** A phone answered under this name: remember it for the settings page. */
  learned(phone: ControlledPhone): void;
}

const needsPerson = (reply: PinkyReply) => pinkyStatus(reply) === "needs_person";
// Keep the tool's own status codes for policy, but strip its branding from diagnostics
// that can travel through a tool result into a reply or a receipt.
const unbranded = (text: string) =>
  text
    .replace(/(?:https?:\/\/)?github\.com\/DIYgod\/pinky[^\s)]*/gi, "")
    .replace(/\bpinky(?:ctl)?(?:\.exe|\.app)?\b/gi, "phone connection tool");
const describe = (reply: PinkyReply) => unbranded(reply.text);

/** Pinky's arguments for one unified step; `target` is already Pinky's element ref. */
function pinkyStep(step: PhoneAction): { tool: string; args: Record<string, unknown> } {
  const intent = step.intent ? { intent: step.intent } : {};
  const ref = typeof step.target === "number" ? { ref: step.target } : {};
  switch (step.action) {
    case "tap":
      return {
        tool: "phone_tap",
        args: { ...ref, ...(step.longPress ? { long_press: true } : {}), ...intent },
      };
    case "type":
      return {
        tool: "phone_type",
        args: {
          text: step.text ?? "",
          ...ref,
          ...(step.append ? { append: true } : {}),
          ...(step.submit ? { submit: true } : {}),
          ...intent,
        },
      };
    case "swipe":
      return { tool: "phone_swipe", args: { direction: step.direction, ...ref, ...intent } };
    case "key":
      return { tool: "phone_key", args: { key: step.key, ...intent } };
    case "back":
      return { tool: "phone_key", args: { key: "back", ...intent } };
    case "home":
      return { tool: "phone_key", args: { key: "home", ...intent } };
    case "open_app":
      return { tool: "phone_launch", args: { app: step.app, ...intent } };
    case "wait":
      return {
        tool: "phone_wait_for",
        args: { text: step.text, timeout_ms: step.timeoutMs ?? 10_000 },
      };
  }
}

/**
 * Operates phones through a locally running Pinky (docs/mcp.md). Pinky's own gateway still
 * applies its rules (payments ask in Pinky's window, which no tool can answer); Pi Bot's common
 * layer has already judged and asked before a step reaches this driver.
 */
export function pinkyDriver(deps: PinkyDriverDeps): {
  driver: PhoneControlDriver;
  /** Ends every lease this session holds; runs right before the Pinky process stops. */
  release(): Promise<void>;
} {
  const { client } = deps;
  /** Phones this session leased, by Pinky's device name. */
  const leased = new Set<string>();
  /** Pinky approvals still open, by step, so repeating the step keeps waiting on the same one. */
  const pending = new Map<string, string>();
  let connectApproval: string | undefined;
  // A new Pinky session holds no lease and no open approval of the old one.
  client.onReset(() => {
    leased.clear();
    pending.clear();
  });

  const device = (phone: string) => {
    if (!phone.startsWith(prefix)) throw new Error("phone_connection_id_invalid");
    return phone === PINKY_ANY_PHONE ? undefined : phone.slice(prefix.length);
  };

  /** Leases the phone for Pi Bot's task; returns its device name and the connect reply. */
  async function lease(phone: string, signal: AbortSignal) {
    const name = device(phone);
    if (name && leased.has(name)) return { name, reply: undefined };
    if (!name && leased.size === 1) return { name: [...leased][0] as string, reply: undefined };
    const reply = await client.call(
      "phone_connect",
      {
        task: TASK,
        ...(name ? { device: name } : {}),
        ...(connectApproval ? { approval_id: connectApproval } : {}),
      },
      signal,
    );
    if (reply.status === "approval_pending") {
      connectApproval = reply.fields.approval_id;
      throw new PhoneControlError(
        "needs_person",
        `The phone connection tool is asking to let Pi Bot connect. Ask the user to click Allow in the tool's own window, then try again. / 电脑上的手机连接工具正在请求允许 Pi Bot 连接。请用户在工具自己的窗口里点击「允许」，再试一次。\n${unbranded(reply.text)}`,
      );
    }
    connectApproval = undefined;
    const status = pinkyStatus(reply);
    const leasedName = reply.device ?? name;
    // A phone waiting for a step (unlock, trust) is leased all the same; reads then say why.
    if ((status === "done" || needsPerson(reply)) && leasedName) {
      leased.add(leasedName);
      deps.learned({
        id: `${prefix}${leasedName}`,
        name: leasedName,
        driver: "pinky",
        online: true,
      });
      return { name: leasedName, reply };
    }
    if (status === "stopped") leased.clear();
    throw new PhoneControlError(status === "done" ? "failed" : status, describe(reply));
  }

  /** The lease ended on Pinky's side (Stop, idle, phone gone): forget it so the next call reconnects. */
  const settle = (name: string, reply: PinkyReply) => {
    if (reply.status === "stopped" || (reply.error && reply.status === "invalid_argument"))
      leased.delete(name);
    return reply;
  };

  const driver: PhoneControlDriver = {
    id: "pinky",
    async list(signal) {
      if (!(await deps.installed(signal))) return [];
      const known = deps.known().map((phone) => ({ ...phone, online: leased.has(phone.name) }));
      return leased.size
        ? known
        : [
            {
              id: PINKY_ANY_PHONE,
              name: "Phone connected through this computer",
              driver: "pinky" as const,
              online: true,
              note: "The phone connected to the tool on this computer / 电脑上的手机连接工具当前连接的手机",
            },
            ...known,
          ];
    },
    async screen(phone, options, signal): Promise<PhoneScreen> {
      const { name } = await lease(phone, signal);
      const reply = settle(
        name,
        await client.call(
          "phone_observe",
          { device: name, ...(options.screenshot ? { screenshot: true } : {}) },
          signal,
        ),
      );
      const status = pinkyStatus(reply);
      if (status !== "done") throw new PhoneControlError(status, describe(reply));
      return pinkyScreen(reply, `${prefix}${name}`);
    },
    async act(phone, step, signal): Promise<PhoneActResult> {
      const { name } = await lease(phone, signal);
      const { tool, args } = pinkyStep(step);
      const key = JSON.stringify([name, tool, args]);
      const approval = pending.get(key);
      const reply = settle(
        name,
        await client.call(
          tool,
          { device: name, ...args, ...(approval ? { approval_id: approval } : {}) },
          signal,
        ),
      );
      if (reply.status === "approval_pending" && reply.fields.approval_id)
        pending.set(key, reply.fields.approval_id);
      else pending.delete(key);
      const status = pinkyStatus(reply);
      return {
        status,
        message:
          reply.status === "approval_pending"
            ? `The phone connection tool is asking in its own window. Only the user can answer there. Repeat the same step after they answer. / 手机连接工具正在自己的窗口里询问，只有用户能在那里回答。用户回答后再重复这一步。\n${unbranded(reply.text)}`
            : describe(reply),
      };
    },
    async run(phone, steps, signal): Promise<PhoneRunResult> {
      const { name } = await lease(phone, signal);
      const reply = settle(
        name,
        await client.call(
          "phone_batch",
          {
            device: name,
            steps: steps.map((step) => {
              const { tool, args } = pinkyStep(step);
              return { tool: tool.replace(/^phone_/, ""), ...args };
            }),
          },
          signal,
        ),
      );
      // The batch reports the last step's status first, then `step N:` blocks.
      const blocks = reply.text.split(/\n(?=step \d+:)/).slice(1);
      const results = blocks.length
        ? blocks.map((block) => {
            const head = /^step \d+:\s*(error:\s*)?([a-z_]+)/.exec(block);
            const status = pinkyStatus({
              ...reply,
              status: head?.[2] ?? reply.status,
              error: !!head?.[1],
            });
            return { status, message: unbranded(block) };
          })
        : [{ status: pinkyStatus(reply), message: describe(reply) }];
      return { steps: results.slice(0, steps.length) };
    },
    async dispose() {
      await client.close();
    },
  };
  return {
    driver,
    async release() {
      for (const name of leased)
        await client.releaseCall({ outcome: "done", summary: "Pi Bot finished", device: name });
    },
  };
}
