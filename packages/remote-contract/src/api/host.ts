import { z } from "zod";

export const RemoteWakeReasonSchema = z.enum(["wake", "network_change"]);
export type RemoteWakeReason = z.infer<typeof RemoteWakeReasonSchema>;

/** Host push signal delivered to the brain utility process after sleep wake or network change. */
export const RemoteWakeControlSchema = z.strictObject({
  type: z.literal("remote-wake"),
  reason: RemoteWakeReasonSchema,
});
export type RemoteWakeControl = z.infer<typeof RemoteWakeControlSchema>;

/** Private main/brain channel; never part of the renderer or phone method tables. */
export const RemoteHostMethods = {
  "host.remote.keepAwake": {
    params: z.strictObject({ enabled: z.boolean() }),
    result: z.enum(["off", "requested", "unsupported"]),
  },
} as const;
