import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { createPortal } from "react-dom";

const Context = createContext<{
  host: HTMLElement | null;
  setHost(host: HTMLElement | null): void;
} | null>(null);

export function YoloBadgeProvider({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const value = useMemo(() => ({ host, setHost }), [host]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function YoloBadgeHost({ className }: { className?: string }) {
  const context = useContext(Context);
  return <span ref={context?.setHost} className={className} data-yolo-host />;
}

export function YoloBadgePlacement({ children }: { children: ReactNode }) {
  const context = useContext(Context);
  // Keep the badge with the menu in views that do not have a composer.
  return context?.host ? createPortal(children, context.host) : children;
}
