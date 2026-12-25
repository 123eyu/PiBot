/** Letters and digits only: what is left of a value once an app has laid it out its own way. */
const bare = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{Extended_Pictographic}]/gu, "");
const amount = (text: string) => {
  const plain = text
    .normalize("NFKC")
    .replace(/[\s\p{Sc}]/gu, "")
    .replace(/^(-?\d{1,3})((?:,\d{3})+)(?=\.|$)/, (all) => all.replaceAll(",", ""));
  return /^-?\d+(?:\.\d+)?$/.test(plain) ? Number(plain) : undefined;
};
const groups = (text: string) => (text.normalize("NFKC").match(/\d+/g) ?? []).map(Number);
/** The fewest digits that name one phone number without its country code. */
const PHONE_DIGITS = 7;

/**
 * Whether a field that reads `now` took the text `wrote`. Apps group phone and card numbers, turn
 * dates around, add a currency or change the case; that is the same value, and calling it another
 * one would stop a form that is filled in correctly. An empty field never took anything.
 */
export function tookValue(wrote: string, now: string): boolean {
  const held = now.trim();
  const wanted = wrote.trim();
  if (!held) return !wanted;
  if (!wanted) return false;
  if (held.includes(wanted)) return true;
  const [a, b] = [amount(wanted), amount(held)];
  // "1.50" and "150" have the same digits. A leading zero or a length like a phone's is no amount.
  if (a !== undefined && b !== undefined && /[.,]|^-/.test(wanted + held)) return a === b;
  // A short number loses or gains its leading zeros ("08" in a month).
  if (/^\d{1,4}$/.test(wanted) && /^\d{1,4}$/.test(held)) return Number(wanted) === Number(held);
  const [w, h] = [bare(wanted), bare(held)];
  if (!w) return true;
  if (h.includes(w)) return true;
  // Shown values are cut.
  if (/(?:…|\.\.\.)$/.test(held) && h && w.startsWith(h)) return true;
  if (/^\d+$/.test(w) && /^\d+$/.test(h) && h.length >= PHONE_DIGITS && w.endsWith(h)) return true;
  if (/[•*]{2,}/.test(held) && h && w.endsWith(h)) return true;
  const date = groups(wanted);
  if (date.length !== 3 || !date.some((n) => n >= 1000)) return false;
  // The month may be a word by now.
  const shown = groups(held);
  return shown.length >= 2 && shown.length <= 3 && shown.every((n) => date.includes(n));
}

/**
 * The same for a value that replaced the old one: whatever else the field holds is then a fault,
 * apart from the way an app lays a value out. "beach.jpg.jpg" contains "beach.jpg" and is not it.
 */
export function isValue(wrote: string, now: string): boolean {
  if (!tookValue(wrote, now)) return false;
  const [w, h] = [bare(wrote), bare(now)];
  const at = w ? h.indexOf(w) : -1;
  // The same letters and digits, or another way to write it that `tookValue` knows.
  if (w === h || at < 0) return true;
  const [a, b] = [amount(wrote.trim()), amount(now.trim())];
  if (a !== undefined && a === b) return true;
  const rest = h.slice(0, at) + h.slice(at + w.length);
  // "9:05" becomes "09:05 AM", a number gets a unit.
  const same = groups(wrote).join() === groups(now).join();
  if (/^\d+$/.test(w))
    // A phone number gets its country code.
    return (
      (same && /^0?\p{L}{0,4}$/u.test(rest)) || (w.length >= PHONE_DIGITS && /^\d{1,3}$/.test(rest))
    );
  return /^https?:\/\//i.test(now.trim()) && /^(?:https?)?(?:www)?$/.test(rest);
}
