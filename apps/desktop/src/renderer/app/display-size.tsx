import { hostPlatform, useSettings } from "@pibot/renderer-kit";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useState,
} from "react";

const factors = { small: 0.9, medium: 1, large: 1.12, extraLarge: 1.25 } as const;
export type DisplaySize = keyof typeof factors;
export const displaySizes = ["small", "medium", "large", "extraLarge"] as const;
const preferenceKey = "pibot.desktopDisplaySize";

const Context = createContext<{ size: DisplaySize; change(size: DisplaySize): void }>({
  size: "medium",
  change: () => {},
});

function readSize(): DisplaySize | undefined {
  try {
    const size = localStorage.getItem(preferenceKey);
    return displaySizes.find((value) => value === size);
  } catch {
    // A blocked storage backend falls back to the previous message-size preference.
    return undefined;
  }
}

export function DisplaySizeProvider({ children }: { children: ReactNode }) {
  const { settings } = useSettings();
  const [preference, setPreference] = useState(readSize);
  const size = preference ?? settings?.chatFontSize ?? "medium";
  const change = (next: DisplaySize) => {
    setPreference(next);
    try {
      localStorage.setItem(preferenceKey, next);
    } catch {
      // A blocked storage backend still lets the person adjust the open window.
    }
  };
  useLayoutEffect(() => {
    window.pibotDisplay?.(factors[size]);
  }, [size]);
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey) return;
    if (
      hostPlatform() === "darwin"
        ? !event.metaKey || event.ctrlKey
        : !event.ctrlKey || event.metaKey
    )
      return;
    const direction =
      event.key === "+" || event.key === "=" ? 1 : event.key === "-" || event.key === "−" ? -1 : 0;
    if (!direction && event.key !== "0") return;
    event.preventDefault();
    const index = displaySizes.indexOf(size);
    const next = displaySizes[Math.max(0, Math.min(displaySizes.length - 1, index + direction))];
    if (event.key === "0") change("medium");
    else if (next && next !== size) change(next);
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => shortcut(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  return <Context.Provider value={{ size, change }}>{children}</Context.Provider>;
}

export function useDisplaySize() {
  return useContext(Context);
}
