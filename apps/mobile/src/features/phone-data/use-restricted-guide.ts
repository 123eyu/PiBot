import { useCallback, useRef, useState } from "react";
import type { PhoneControlStatus } from "../phone-control/native.ts";

/** `hidden`: nothing; `link`: one quiet line; `steps`: both steps; `last`: App info was visited. */
export type RestrictedGuideStep = "hidden" | "link" | "steps" | "last";

/**
 * Android 13+ answers the accessibility switch of an app installed from a file with "Restricted
 * setting" and nothing else. It only offers "Allow restricted settings" in App info after that
 * refusal, so the guide follows the trips the person makes: Accessibility first, then App info,
 * then Accessibility again. Kept in memory only; turning the service on ends it.
 */
export function useRestrictedGuide() {
  const [step, setStep] = useState<"idle" | "steps" | "last">("idle");
  const [returns, setReturns] = useState(0);
  const trip = useRef<"accessibility" | "app_info">(undefined);
  /** Back in Pi Bot with a fresh status: a trip that left the service off moves the guide on. */
  const returned = useCallback((status: PhoneControlStatus | undefined) => {
    const from = trip.current;
    trip.current = undefined;
    if (!status || status.accessibilityEnabled || status.restrictedSettings === "none") {
      setStep("idle");
      setReturns(0);
      return;
    }
    if (from === "app_info") setStep("last");
    if (from === "accessibility") {
      setReturns((n) => n + 1);
      if (status.restrictedSettings === "likely") setStep("steps");
    }
  }, []);
  return {
    leaveFor: (page: "accessibility" | "app_info") => {
      trip.current = page;
    },
    open: () => setStep("steps"),
    returned,
    view: (status: PhoneControlStatus | undefined): RestrictedGuideStep => {
      if (!status || status.accessibilityEnabled || status.restrictedSettings === "none")
        return "hidden";
      if (step !== "idle") return step;
      // Store installs are normally not restricted; offer the line only after two failed trips.
      return status.restrictedSettings === "likely" || returns >= 2 ? "link" : "hidden";
    },
  };
}
