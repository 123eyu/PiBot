import { z } from "zod";

/**
 * The volume of the sound output. The brain says what to set; the host reads before and after, so
 * an answer never rests on a change that was only asked for.
 */

/**
 * Why there is no reading, the engine's own code. `failed`: nothing was changed. `unconfirmed`:
 * the change went out, and nobody knows what it did.
 */
export const LevelsFailureSchema = z.enum(["unsupported", "no_device", "failed", "unconfirmed"]);
export type LevelsFailure = z.infer<typeof LevelsFailureSchema>;

const Percent = z.number().int().min(0).max(100);
/** Some systems amplify past 100; that is read, never set. */
const Reading = z.number().int().min(0).max(1000);

export const SoundOutputSchema = z.strictObject({
  name: z.string().max(200).optional(),
  /** Absent: this output has no volume control of its own. */
  volume: Reading.optional(),
  /** Absent: this output cannot be muted. */
  muted: z.boolean().optional(),
});
export type SoundOutput = z.infer<typeof SoundOutputSchema>;

const Failed = z.strictObject({ failed: LevelsFailureSchema });

export const LevelsRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("read_volume") }),
  z.strictObject({
    action: z.literal("set_volume"),
    volume: Percent.optional(),
    muted: z.boolean().optional(),
  }),
]);
export type LevelsRequest = z.infer<typeof LevelsRequestSchema>;

export const LevelsReplySchema = z.union([
  z.strictObject({ output: SoundOutputSchema }),
  z.strictObject({ before: SoundOutputSchema, after: SoundOutputSchema }),
  Failed,
]);
export type LevelsReply = z.infer<typeof LevelsReplySchema>;

export const LevelsHostMethods = {
  "host.levels": { params: LevelsRequestSchema, result: LevelsReplySchema },
} as const;

/** The summary of a step that left the sound output muted; voice mode shows it on screen. */
export const COMPUTER_MUTED = { zh: "电脑已静音", en: "The computer is muted" } as const;
