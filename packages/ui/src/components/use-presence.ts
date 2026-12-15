import { type RefObject, useCallback, useLayoutEffect, useState } from "react";

export interface UsePresenceOptions {
  /** Ref to the animated element; lets the hook await active CSS animations or transitions. */
  ref?: RefObject<HTMLElement | null>;
  /** Safety timeout (ms) if an exit animation never reports completion. */
  fallbackMs?: number;
}

export interface PresenceState {
  /** True while open or playing the exit transition; keep the surface mounted while true. */
  present: boolean;
  /** True only during the exit phase (`!open && present`); bind to `data-closing`. */
  closing: boolean;
  /** Attach to `onAnimationEnd` or `onTransitionEnd` on the exiting element. */
  onExitEnd: (event: { currentTarget: EventTarget; target: EventTarget }) => void;
}

/**
 * Keeps a conditionally rendered surface (dialog, drawer, popover, menu) mounted just long enough
 * for its CSS exit transition to finish, then unmounts it. In environments without CSS animations
 * (such as jsdom unit tests or hidden containers), it unmounts synchronously without stray timers.
 */
export function usePresence(open: boolean, options: UsePresenceOptions = {}): PresenceState {
  const { ref, fallbackMs = 350 } = options;
  const [mounted, setMounted] = useState(open);

  useLayoutEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (!mounted) return;

    const node = ref?.current ?? null;
    if (node) {
      if (typeof node.getAnimations !== "function") {
        setMounted(false);
        return;
      }
      const animations = node.getAnimations();
      if (animations.length === 0) {
        setMounted(false);
        return;
      }
      let cancelled = false;
      const finish = () => {
        if (!cancelled) setMounted(false);
      };
      void Promise.allSettled(animations.map((animation) => animation.finished)).then(finish);
      const timer = setTimeout(finish, fallbackMs);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }

    if (typeof Element === "undefined" || typeof Element.prototype.getAnimations !== "function") {
      setMounted(false);
      return;
    }
    const timer = setTimeout(() => setMounted(false), fallbackMs);
    return () => clearTimeout(timer);
  }, [open, mounted, ref, fallbackMs]);

  const present = open || mounted;
  const closing = !open && mounted;

  const onExitEnd = useCallback(
    (event: { currentTarget: EventTarget; target: EventTarget }) => {
      if (!closing || event.currentTarget !== event.target) return;
      setMounted(false);
    },
    [closing],
  );

  return { present, closing, onExitEnd };
}
