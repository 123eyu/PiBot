import { grownNameBox } from "./name-box.ts";
import { near, TEXT_ROLE } from "./secure-input.ts";
import { type ElementFacts, identityKey } from "./tree.ts";

export interface Identified {
  token: string;
  facts: ElementFacts;
}

/**
 * The identity of an element across two reads: role, label and the whole ancestor chain, which
 * `toElements` stores on the facts so they stand on their own. A chain that could not
 * be read (a truncated tree) proves nothing and never matches.
 */
function related(was: ElementFacts, now: ElementFacts): boolean {
  // One string on both sides: this is the same comparison the password scan's certification makes
  // (`tree-read.ts`), so "the same element" means the same thing before acting and before input.
  const before = identityKey(was);
  const after = identityKey(now);
  return before !== undefined && before === after;
}

/**
 * The same text field after it gained or lost its name: an empty field may be called by its
 * placeholder and have no name once it holds text. Its role, ancestors and place must be what they
 * were, one of the two names must be missing, and the old name must be gone from such fields.
 */
function renamed(was: ElementFacts, current: Map<string, ElementFacts>): Identified | undefined {
  const { chain, frame } = was;
  if (!TEXT_ROLE.test(was.role) || /^(?:AXStaticText|Text)$/.test(was.role) || was.secure)
    return undefined;
  if (!chain || !frame) return undefined;
  const label = was.label?.trim() ?? "";
  const alike = [...current].filter(
    ([, now]) =>
      now.role === was.role &&
      now.chain?.length === chain.length &&
      now.chain.every((up, at) => up === chain[at]),
  );
  if (label && alike.some(([, now]) => now.label?.trim() === label)) return undefined;
  const here = alike.filter(([, now]) => now.frame && near(frame, now.frame));
  const [found] = here;
  if (here.length !== 1 || !found) return undefined;
  const [token, facts] = found;
  return !facts.secure && !label !== !facts.label?.trim() ? { token, facts } : undefined;
}

/** An element without a name is only known by its place, but for the box an entry is renamed in. */
const inPlace = (was: ElementFacts, now: ElementFacts) =>
  (!!was.frame && !!now.frame && near(was.frame, now.frame)) || grownNameBox(was, now);

/**
 * Whether an id given out for `was` would still be found where `now` is, the same element by
 * everything but its place. One without a name that moved or grew would be refused at every step,
 * however often it is read again; it needs a new id. An entry of a list is followed by its row.
 */
export const keepsId = (was: ElementFacts, now: ElementFacts) =>
  !!was.label?.trim() || !!now.row || !now.frame || inPlace(was, now);

/**
 * The element `was` names, in the read taken right before an action; `undefined` when
 * that read no longer holds it or holds more than one candidate, which callers turn into
 * `stale_element` rather than acting on a guess.
 *
 * A labelled element is allowed to have moved: a list that reordered keeps its rows, and acting on
 * the row whose role, label and whole ancestor chain are the row that was read is not a guess.
 * Identical siblings (three buttons both called "Same") are the case the chain cannot settle, so
 * their position within that group decides — and only while the group keeps its size, since a
 * group that grew or shrank means the element in that place is a different one. An
 * unlabelled element has no identity at all and only counts when neither read moved it, but for
 * the box an entry is renamed in, which grows with its text.
 */
export function verifyAtActionTime(
  was: ElementFacts,
  current: Map<string, ElementFacts>,
): Identified | undefined {
  const unlabelled = !was.label?.trim();
  const candidates: Identified[] = [];
  for (const [token, facts] of current) {
    if (!related(was, facts)) continue;
    if (unlabelled && !inPlace(was, facts)) continue;
    candidates.push({ token, facts });
  }
  if (candidates.length === 1) return candidates[0];
  if (!candidates.length) return renamed(was, current);
  // Same role, label and ancestors more than once: where it sits among those siblings is the only
  // remaining tell. Two elements can only be told apart if exactly one of them took its place.
  const at = candidates.filter(
    ({ facts }) => facts.ordinal === was.ordinal && facts.siblings === was.siblings,
  );
  return at.length === 1 ? at[0] : undefined;
}

/**
 * The same entry of a list that was sorted since or gained rows: the list still has every row it
 * had, the element's role and name are in one row only, as they were, and that row shows what it
 * showed. A list that lost a row is looked at again: the one left may be the lookalike.
 * Only for a press; anything less is looked at again.
 */
export function movedInList(
  was: ElementFacts,
  current: Map<string, ElementFacts>,
): Identified | undefined {
  const { row } = was;
  if (!row || was.secure) return undefined;
  const found = [...current].filter(
    ([, now]) =>
      now.row?.self === row.self &&
      now.row.shows === row.shows &&
      (now.row.list === row.list ||
        (now.row.place === row.place && holdsAll(now.row.rows, row.rows))),
  );
  const [only] = found;
  return only && found.length === 1 ? { token: only[0], facts: only[1] } : undefined;
}

/** Whether every row of `had` is still in `has`, as often as before. Both are sorted. */
function holdsAll(has: readonly string[], had: readonly string[]): boolean {
  let at = 0;
  for (const name of had) {
    while (at < has.length && (has[at] as string) < name) at++;
    if (has[at] !== name) return false;
    at++;
  }
  return true;
}

/**
 * The same while a page is being scrolled, only to follow where the element goes. One without a
 * name moves with the page like any other: its role, ancestors, place among its siblings, column
 * and size have to be what they were. Never enough to press something.
 */
export function verifyScrolled(
  was: ElementFacts,
  current: Map<string, ElementFacts>,
): Identified | undefined {
  const found = verifyAtActionTime(was, current);
  const { frame } = was;
  if (found || was.label?.trim() || !frame) return found;
  const moved = [...current].filter(
    ([, now]) => related(was, now) && now.frame && near({ ...now.frame, y: frame.y }, frame),
  );
  const [only] = moved;
  return only && moved.length === 1 ? { token: only[0], facts: only[1] } : undefined;
}
