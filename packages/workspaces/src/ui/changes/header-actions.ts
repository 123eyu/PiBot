import { createContext } from "react";

/** Standalone changes panels keep their actions in the repository bar. */
export const ChangesHeaderActions = createContext<HTMLElement | null>(null);
