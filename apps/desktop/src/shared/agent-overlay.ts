/*
 * Main → agent-overlay window contract: the glow, the Bot's cursor and its avatar laid over a
 * window a Bot operates. The page has no script; its sandboxed preload draws what main sends.
 * Nothing in it takes a click, so it sends nothing back: the stop is in Live Island.
 */
import { z } from "zod";
import { IslandAvatarSchema } from "./live-island.ts";

export const AGENT_OVERLAY_STATE = "pibot-agent-overlay:state";
export const AGENT_OVERLAY_PERSON = "pibot-agent-overlay:person";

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
      /** What is left of the cursor's way to this point. */
      glideMs: z.number().int().min(0).max(1000),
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

/** Where the person's own mouse is, from the window's top-left; null when it is elsewhere. */
export const AgentOverlayPersonSchema = z
  .strictObject({ x: z.number().finite(), y: z.number().finite() })
  .nullable();
