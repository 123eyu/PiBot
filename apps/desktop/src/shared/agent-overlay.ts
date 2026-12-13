/*
 * Main ↔ agent-overlay window contract: the glow, the Bot's cursor and the corner pill laid over
 * a window a Bot operates. The page has no script; its sandboxed preload draws what main sends,
 * reports clicks, and says when the pointer is over the pill so only the pill takes clicks.
 */
import { z } from "zod";
import { IslandAvatarSchema } from "./live-island.ts";

export const AGENT_OVERLAY_STATE = "pibot-agent-overlay:state";
export const AGENT_OVERLAY_ACTION = "pibot-agent-overlay:action";
export const AGENT_OVERLAY_HOVER = "pibot-agent-overlay:hover";

const line = z.string().min(1).max(400);
const id = z.string().min(1).max(200);

export const AgentOverlayStateSchema = z.strictObject({
  theme: z.enum(["light", "dark"]),
  botId: id,
  botName: line,
  avatar: IslandAvatarSchema,
  color: z
    .string()
    .regex(/^[a-z]{1,20}$/)
    .optional(),
  mode: z.enum(["background", "foreground", "paused", "waiting"]),
  text: line,
  pointer: z
    .strictObject({
      x: z.number().finite(),
      y: z.number().finite(),
      kind: z.enum(["click", "type", "scroll"]),
      seq: z.number().int().nonnegative(),
    })
    .optional(),
  canResume: z.boolean(),
  showEscHint: z.boolean(),
  confirm: z.strictObject({ requestId: id, text: line, allowLabel: line.optional() }).nullable(),
  labels: z.strictObject({
    label: line,
    takeOver: line,
    resume: line,
    stop: line,
    allow: line,
    skip: line,
    escHint: line,
  }),
});
export type AgentOverlayState = z.infer<typeof AgentOverlayStateSchema>;

/** What the pill sends back; main checks the Bot against the state it last sent. */
export const AgentOverlayActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.enum(["pause", "resume", "stop"]), botId: id }),
  z.strictObject({ kind: z.literal("foreground"), requestId: id, allow: z.boolean() }),
]);
export const AgentOverlayHoverSchema = z.boolean();
