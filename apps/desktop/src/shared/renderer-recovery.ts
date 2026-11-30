import { z } from "zod";

export const RENDERER_RECOVERY_CHANNEL = "pibot:renderer-recovery";
export const RendererRecoveryActionSchema = z.enum(["render_error", "bootstrap_error", "reload"]);
export type RendererRecoveryFault = Exclude<z.infer<typeof RendererRecoveryActionSchema>, "reload">;
