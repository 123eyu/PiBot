export const LAST_BOT_KEY = "pibot.quickAsk.botId";

export function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    // Storage may be unavailable in restricted contexts; fall back to defaults.
    return null;
  }
}

export function writeStorage(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // In-memory choice still applies for the open session.
  }
}
