import { z } from "zod";
import type { Approval } from "./approvals.ts";

/**
 * Sent with a no given by voice: the card as it was put to the person (`spokenBasis`). A yes is
 * always a click: speech is misheard too easily, and a question can sound like an answer.
 */
export const SpokenNoSchema = z.strictObject({ read: z.string().min(1).max(200_000) });

/**
 * Whether conversation mode may offer the yes to this card on the live island, with all it would
 * do; `risky` takes a second click there. Otherwise it is a click in the window, because the card
 * has several answers or its text does not say what the yes would do.
 */
export type IslandRule =
  | { where: "island"; risky: boolean }
  | { where: "window"; why: "choice" | "unread" | "unclear" | "long" };

const OUTWARD_STEP = "outward_step_confirmation";
/** Reasons that only ever stand for looking at files. */
const ONLY_LOOKS = new Set(["personal_file_read_confirmation", "broad_listing_confirmation"]);

export function islandRule(approval: Approval): IslandRule {
  // Asked right after reading something from outside, any step is a risky one.
  const wary = approval.risk !== "normal" || !!approval.afterUntrustedSource;
  const island = (risky = true): IslandRule => ({ where: "island", risky: risky || wary });
  if (
    approval.status !== "pending" ||
    approval.login ||
    approval.modelOptions?.length ||
    approval.preflightItems?.length ||
    approval.connectorNetworkSite ||
    approval.pibotConfirmation
  )
    return { where: "window", why: "choice" };
  // More than the ticked apps: seeing the screen and clicking anywhere on it is chosen by hand.
  if (approval.computer)
    return !wary &&
      !approval.computer.coordinatesRequested &&
      approval.computer.apps.every((app) => app.suggested && !app.blocked)
      ? island(false)
      : { where: "window", why: "choice" };
  if (approval.explanation?.some((step) => step.code === OUTWARD_STEP)) {
    const { outward } = approval;
    if (!outward?.deed) return { where: "window", why: "unclear" };
    return outward.partial ? { where: "window", why: "unread" } : island(outward.deed !== "send");
  }
  if (approval.draft)
    // An event's time and calendar are only on the card.
    return approval.draft.operation === "calendar_create"
      ? { where: "window", why: "long" }
      : island(false);
  // Which secret goes where is for the eyes.
  if (approval.secretUses?.length) return { where: "window", why: "long" };
  if (approval.category === "settings_change") return island();
  // A command loses its signs when it is read out; the island shows it, if it is short.
  if (approval.command || approval.category === "run_command")
    return { where: "window", why: "long" };
  // A category says little: memory covers forgetting, files cover sending and the trash. What the
  // tool does was put on the card when it was made.
  if (approval.action)
    return island(
      approval.risk !== "normal" ||
        approval.action === "trash" ||
        approval.action === "memoryDelete",
    );
  const looks =
    !wary &&
    (approval.category === "read_file" || approval.category === "list_dir") &&
    approval.explanation?.some((step) => ONLY_LOOKS.has(step.code));
  return looks ? island(false) : { where: "window", why: "unclear" };
}

/** Everything the answer is about. Compared as a whole, so any change makes the answer void. */
export function spokenBasis(approval: Approval): string {
  const { status, remembered, superseded, resolvedAt, createdAt, expiresAt, ...everything } =
    approval;
  // The window and the keeper of the card build it on their own: neither the order
  // of keys nor an empty field instead of none says anything.
  return JSON.stringify(everything, (key, value: unknown) =>
    value === null && key
      ? undefined
      : value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
        : value,
  );
}

/** Whether a no given by voice may stand; checked where the approval is kept. */
export function spokenNoStands(approval: Approval | undefined, read: string): boolean {
  return approval?.status === "pending" && spokenBasis(approval) === read;
}

/** The narrowest yes to an app-access card: the offered apps, this task, asking before the mouse. */
export function narrowestComputerAnswer(approval: Pick<Approval, "id" | "computer">) {
  const apps = (approval.computer?.apps ?? [])
    .filter((app) => app.suggested && !app.blocked)
    .map((app) => app.id);
  if (!apps.length) return undefined;
  return {
    approvalId: approval.id,
    decision: "allow" as const,
    apps,
    duration: "task" as const,
    foregroundAsk: true,
    allowCoordinates: false,
  };
}
