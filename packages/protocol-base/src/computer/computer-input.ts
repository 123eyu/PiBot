// Strict-mode providers make models fill every optional field (2026-11-21, gpt-6.1-sol: keys with
// text " " next to combo; ui_action "select" carrying a made-up path and a copy of itself in
// actions). Every such call failed validation, so computer use was unusable. Before validation,
// fields that carry nothing are dropped: null, blank strings, empty arrays, and for ui_action the
// fields the named `action` never reads. `action` is required and says which form the call takes,
// so nothing is guessed; the strict schema still checks the result, policy sees the normalised
// call. Meaningful keys text + combo is a valid "type, then press" call.
//
// A field that says something but belongs to another action is left out too when the action is
// complete without it, and the answer names it (`ignoredComputerFields`). It is never typed,
// clicked or pressed. Where it may have been a step of its own ("press" with a text), the call
// stays refused.

type Args = Record<string, unknown>;
/** Takes the name of a field that said something and is not used. */
type Ignore = (field: string) => void;

const empty = (value: unknown) =>
  value === null ||
  (typeof value === "string" && !value.trim()) ||
  (Array.isArray(value) && value.length === 0);

const absent = (value: unknown) => typeof value === "string" && !value.trim();

function without(args: Args, drop: (key: string, value: unknown) => boolean): Args {
  let changed = false;
  const kept: Args = {};
  for (const [key, value] of Object.entries(args)) {
    if (drop(key, value)) changed = true;
    else kept[key] = value;
  }
  return changed ? kept : args;
}

/** `without` for fields the action does not read; those that said something are named. */
function unread(args: Args, fields: (key: string) => boolean, ignore: Ignore): Args {
  return without(args, (key, value) => {
    if (!fields(key)) return false;
    // `repeat: 1` is what leaving it out means.
    if (!empty(value) && value !== false && !(key === "repeat" && value === 1)) ignore(key);
    return true;
  });
}

const TYPING: ReadonlySet<string> = new Set(["text", "combo", "repeat"]);
/** These do all they can do without a text or a shortcut, and nothing is sent by them. */
const NO_TYPING: ReadonlySet<unknown> = new Set(["select", "scrollTo", "showMenu"]);

/** The typing fields an element action has no use for and that cannot have been a step of their own. */
function strayTyping(args: Args): ReadonlySet<string> {
  const { action } = args;
  if (NO_TYPING.has(action) || (action === "setValue" && typeof args.value === "string"))
    return TYPING;
  const types = !empty(args.text ?? null) || !empty(args.combo ?? null);
  return (action === "press" || action === "focus") && !types ? new Set(["repeat"]) : new Set();
}

const names = (target: unknown) =>
  !!target &&
  typeof target === "object" &&
  Object.values(target).some((value) => typeof value === "string" && value.trim());

/**
 * "select" with nothing but a value: the value is the name of what to select. It is looked up as
 * any named target is, by its exact name and only if exactly one element has it.
 */
function nameInValue(step: Args): Args {
  const { value, ...rest } = step;
  if (step.action !== "select" || typeof value !== "string" || !value.trim()) return step;
  if (!empty(step.elementId ?? null) || names(step.target) || !empty(step.targets ?? null))
    return step;
  const several = listedNames(value);
  return several ? { ...rest, targets: several } : { ...rest, target: { name: value } };
}

/** Several names written as one text, `["a","b"]`: only a well-formed list of names counts. */
function listedNames(value: string): string[] | undefined {
  if (!/^\s*\[\s*"[\s\S]*"\s*\]\s*$/.test(value)) return undefined;
  try {
    const list: unknown = JSON.parse(value);
    return Array.isArray(list) && list.every((name) => typeof name === "string" && !!name.trim())
      ? (list as string[])
      : undefined;
  } catch {
    return undefined;
  }
}

const ROW_ROLE = /row|cell|item/i;

/**
 * One row listed as its cell and as the text field inside it is one row: the field has no name of
 * its own, so looking for it would stop the plan. Two rows that do share a name stay a refusal,
 * because the one entry left then matches both.
 */
function distinctRows(rows: readonly unknown[]): unknown[] {
  const kept: unknown[] = [];
  const at = new Map<string, number>();
  for (const row of rows) {
    const { name, within, role } = (row ?? {}) as Args;
    if (typeof name !== "string") {
      kept.push(row);
      continue;
    }
    const key = JSON.stringify([name.normalize("NFC").trim(), within ?? null]);
    const seen = at.get(key);
    if (seen === undefined) {
      at.set(key, kept.length);
      kept.push(row);
      continue;
    }
    const first = kept[seen] as Args;
    if (first.role === role || ROW_ROLE.test(String(first.role ?? ""))) continue;
    const { role: _, ...named } = first;
    kept[seen] = ROW_ROLE.test(String(role ?? "")) ? { ...named, role } : named;
  }
  return kept;
}

const namesNoRow = (row: unknown) =>
  empty(row ?? null) || (typeof row === "object" && Object.values(row as Args).every(empty));

/** Several rows, written as names or as targets; a single one is an ordinary select. */
function rowTargets(step: Args): Args {
  const { targets, ...rest } = step;
  if (empty(targets)) return rest;
  if (!Array.isArray(targets) || step.action !== "select") return step;
  const named = distinctRows(targets.map((row) => (typeof row === "string" ? { name: row } : row)));
  return named.length === 1 && rest.target === undefined && rest.elementId === undefined
    ? { ...rest, target: named[0] }
    : { ...rest, targets: named };
}

/**
 * A blank value means nothing except to setValue, where "" clears the field. A keys step is
 * cleaned as a keys call is (padded text next to a combo, placeholder keys), and the element
 * action fields it never reads are dropped.
 */
function elementStep(step: unknown, ignore: Ignore): unknown {
  if (!step || typeof step !== "object" || Array.isArray(step)) return step;
  step = nameInValue(step as Args);
  const action = (step as Args).action;
  if (action === "keys") {
    const { elementId } = step as Args;
    const keys = normalizeKeys(
      without(step as Args, (key) => key === "elementId" || key === "action" || key === "value"),
    );
    return { ...(elementId !== undefined ? { elementId } : {}), action: "keys", ...keys };
  }
  if ("targets" in (step as Args)) step = rowTargets(step as Args);
  const stray = strayTyping(step as Args);
  return without(
    unread(step as Args, (key) => stray.has(key), ignore),
    (key, value) =>
      value === null ||
      (key === "value" && action !== "setValue" && absent(value)) ||
      // Keys fields padded onto an element action carry nothing for it.
      ((key === "text" || key === "combo" || key === "repeat") && empty(value)),
  );
}

const UI_ACTION_FIELDS: Record<"batch" | "menu" | "element", ReadonlySet<string>> = {
  batch: new Set(["elementId", "path", "value", ...TYPING]),
  menu: new Set(["elementId", "value", "actions", ...TYPING]),
  element: new Set(["path", "actions"]),
};

const STEP_ONLY: ReadonlySet<unknown> = new Set(["drag", "wait", "check", "read"]);
const NAMED_STEP: ReadonlySet<unknown> = new Set([
  "press",
  "setValue",
  "focus",
  "select",
  "scrollTo",
  "showMenu",
  "keys",
]);
const STEP_FIELDS: ReadonlySet<string> = new Set([
  ...["action", "elementId", "target", "targets", "value", "text", "combo", "repeat"],
  ...["to", "title", "contains", "absent", "count"],
]);

/**
 * A step written as the whole call: a drag, a check, or a press that names its target by `target`
 * exist only inside a batch, so the call is a batch of that one step and is judged as one. A
 * change to what the person typed is asked on its own and never taken into a batch.
 */
function singleStep(args: Args): Args {
  const target = args.target;
  const named = names(target);
  // An empty target next to an element id says nothing.
  if (target !== undefined && !named && args.elementId !== undefined && !STEP_ONLY.has(args.action))
    return without(args, (key) => key === "target");
  if (args.replacePersonValue === true || (Array.isArray(args.actions) && args.actions.length))
    return args;
  // Only a plan can say its closing sentence, so a single step that has one is a plan of one.
  const closes = typeof args.closing === "string" && !!args.closing.trim();
  const menu = args.action === "menu";
  const rows = args.action === "select" && Array.isArray(args.targets) && args.targets.length > 0;
  if (!rows && !STEP_ONLY.has(args.action) && !((named || closes) && NAMED_STEP.has(args.action)))
    if (!(closes && menu)) return args;
  const step: Args = {};
  const call: Args = {};
  for (const [key, value] of Object.entries(args))
    if (STEP_FIELDS.has(key)) {
      // Blank text is a value to setValue; every other blank is padding.
      const blank = key === "value" && args.action === "setValue" ? value === null : empty(value);
      if (!blank && (key !== "target" || named)) step[key] = value;
    } else if (key === "path" && menu) step[key] = value;
    else if (key !== "path" && key !== "actions") call[key] = value;
  return { ...call, action: "batch", actions: [step] };
}

/** What a step does and to what, without its padding; fields its action never reads say nothing. */
function meaning(step: Args): Map<string, string> {
  const { action } = step;
  const reads = [
    "action",
    ...(action === "menu" ? ["path"] : ["elementId", "target"]),
    ...(action === "setValue" || action === "select" ? ["value"] : []),
    ...(action === "select" ? ["targets"] : []),
    ...(action === "keys" ? ["text", "combo", "repeat"] : []),
  ];
  const said = new Map<string, string>();
  for (const key of reads) {
    let value = step[key];
    if (key === "target" && value && typeof value === "object") {
      const named = Object.entries(value).filter(([, part]) => !empty(part));
      value = named.sort(([a], [b]) => (a < b ? -1 : 1));
    }
    if (value === undefined || (key === "value" ? value === null : empty(value))) continue;
    said.set(key, JSON.stringify(value));
  }
  return said;
}

/**
 * Whether a single action and the `actions` next to it say the same. Only a copy may be dropped:
 * with one button outside and another inside, the outer one was pressed and it was the wrong one.
 */
function repeats(args: Args, actions: readonly unknown[]): boolean {
  const [step] = actions;
  if (actions.length !== 1 || !step || typeof step !== "object") return false;
  const outer = meaning(args);
  return [...meaning(step as Args)].every(([key, value]) => outer.get(key) === value);
}

/** Whether a step could run as it stands: what it acts on, or what it types. */
function complete(step: Args): boolean {
  const { action } = step;
  const has = (key: string) => !empty(step[key] ?? null);
  if (action === "menu") return has("path");
  if (action === "keys") return has("text") || has("combo");
  if (has("elementId") && names(step.target)) return false;
  if (action === "select" && has("targets")) return true;
  if (action === "setValue" && typeof step.value !== "string") return false;
  return has("elementId") || names(step.target);
}

/** The fields around a list of one step that say more than the step itself does. */
function besides(args: Args, step: Args): string[] {
  const inner = meaning(step);
  const outer = meaning(args);
  return Object.entries(args).flatMap(([key, value]) => {
    if (key === "action" || (key !== "path" && !STEP_FIELDS.has(key))) return [];
    if (outer.has(key)) return inner.has(key) ? [] : [key];
    // Read by no such action. An empty value or target says nothing.
    return empty(value) || value === false || (key === "target" && !names(value)) ? [] : [key];
  });
}

/**
 * A single action with a list of one step that says the same, or less. Whatever only the outside
 * says is padding: a shortcut stood there with the text "1", which was typed before it. So the
 * step in the list counts, if it can run as it stands, and nothing from outside is added to it.
 * Undefined when nothing tells which of the two is meant.
 */
function oneOfBoth(args: Args, step: Args, ignore: Ignore): Args | undefined {
  if (typeof step.app === "string" && step.app !== args.app) return undefined;
  const extra = besides(args, step);
  const outside = () => without(args, (key) => key === "actions");
  if (!extra.length) return outside();
  if (!complete(step)) {
    // The list only repeats the word, or lacks nothing but the place.
    const bare = [...meaning(step).keys()].every((key) => key === "action");
    return bare || extra.every((key) => key === "elementId" || key === "target")
      ? outside()
      : undefined;
  }
  for (const key of extra) if (key !== "repeat" || args.repeat !== 1) ignore(key);
  const call = without(args, (key) => STEP_FIELDS.has(key) || key === "path" || key === "actions");
  const { app: _same, ...rest } = step;
  return { ...call, ...rest };
}

const CALL_FIELDS: ReadonlySet<string> = new Set(["app", "window", "action", "actions", "closing"]);

/**
 * The call named after its first step: an action next to the list, but nothing it would act on or
 * with. On its own it could not run, so only the list can be meant.
 */
function namesNothing(args: Args): boolean {
  return Object.entries(args).every(([key, value]) => {
    if (CALL_FIELDS.has(key) || value === false) return true;
    // An empty value is one to setValue: it clears the field.
    if (key === "value" && args.action === "setValue") return value === null;
    if (key === "target" && value && typeof value === "object")
      return Object.values(value).every(empty);
    return empty(value);
  });
}

/**
 * A select that names its row only by `value`, next to a list that begins with a select which can
 * run as it stands: each select replaces the one before it, so the outer one would change nothing.
 */
function selectsAnew(args: Args): boolean {
  const [first] = args.actions as unknown[];
  if (args.action !== "select" || !first || typeof first !== "object") return false;
  const step = first as Args;
  const app = step.app === undefined || step.app === args.app;
  if (step.action !== "select" || !app || !complete(step)) return false;
  // With a value on both it could be a choice in a popup, which stays.
  if (!empty(step.value ?? null)) return false;
  return namesNothing(without(args, (key) => key === "value"));
}

function normalizeUiAction(args: Args, ignore: Ignore): Args {
  // A list of steps without the word for it can only be a batch.
  if (args.action === undefined && Array.isArray(args.actions) && args.actions.length)
    args = { ...args, action: "batch" };
  // Entries without a name are a form filled in for its own sake, whatever the action.
  if (Array.isArray(args.targets) && args.targets.every(namesNoRow))
    args = without(args, (key) => key === "targets");
  // Only a wait for the person reads these; next to another action they are filled in for form's sake.
  if (typeof args.action === "string" && args.action !== "wait_for_user")
    args = without(args, (key) => key === "need" || key === "next");
  const twice =
    (NAMED_STEP.has(args.action) || args.action === "menu") &&
    Array.isArray(args.actions) &&
    args.actions.length > 0;
  if (twice && namesNothing(args))
    args = { ...without(args, (key) => !CALL_FIELDS.has(key)), action: "batch" };
  else if (twice && selectsAnew(args)) {
    ignore("value");
    args = { ...without(args, (key) => !CALL_FIELDS.has(key)), action: "batch" };
  } else if (twice) {
    // Left as they are, the two are refused: nothing tells which one is meant.
    const list = args.actions as unknown[];
    const one = repeats(args, list) ? oneOfBoth(args, list[0] as Args, ignore) : undefined;
    if (!one) return args;
    args = one;
  }
  args = singleStep(nameInValue(args));
  const action = args.action;
  if (typeof action !== "string") return args;
  // Keys on an element, as a batch step writes them: `uiActionKeys` turns it into a keys call.
  if (action === "keys")
    return {
      action,
      ...normalizeKeys(
        without(
          unread(args, (key) => key === "value" || key === "path", ignore),
          (key) => key === "action" || key === "actions",
        ),
      ),
    };
  const form = action === "batch" ? "batch" : action === "menu" ? "menu" : "element";
  const unused = new Set([
    // Steps next to a wait for the person are no filler: the call is refused, not half of it done.
    ...[...UI_ACTION_FIELDS[form]].filter(
      (field) =>
        !(
          field === "actions" &&
          action === "wait_for_user" &&
          Array.isArray(args.actions) &&
          args.actions.length
        ),
    ),
    ...(form === "element" ? strayTyping(args) : []),
    ...(action === "wait_for_user" ? ["elementId", ...TYPING] : []),
  ]);
  const read = unread(args, (key) => unused.has(key), ignore);
  const trimmed = without(read, (key, value) => {
    // Only element actions get this far with a value (the other forms never read it).
    if (key === "value") return value === null || (action !== "setValue" && absent(value));
    return key !== "app" && key !== "action" && empty(value);
  });
  return form === "batch" && Array.isArray(trimmed.actions)
    ? {
        ...trimmed,
        actions: trimmed.actions.map((step, at) =>
          elementStep(step, (field) => ignore(`actions[${at}].${field}`)),
        ),
      }
    : trimmed;
}

function normalizeKeys(args: Args): Args {
  // A placeholder shortcut such as [""] carries no key; keep only the named ones.
  const keys = Array.isArray(args.combo)
    ? args.combo.filter((key) => !(typeof key === "string" && !key.trim()))
    : args.combo;
  const combo = Array.isArray(keys) && keys.length > 0;
  const trimmed = without(args, (key, value) => {
    if (key === "app") return false;
    // Whitespace typed next to a shortcut is filler; on its own it is a real space to type.
    if (key === "text") return value === null || value === "" || (combo && !String(value).trim());
    if (key === "combo") return value === null || (Array.isArray(keys) && !keys.length);
    return empty(value);
  });
  return combo && Array.isArray(args.combo) && keys.length !== args.combo.length
    ? { ...trimmed, combo: keys }
    : trimmed;
}

/** A pointer's `check` is a plan's check step; written as a bare name, or without `target`, it is one. */
function withCheck(args: Args): Args {
  const { check } = args;
  if (typeof check === "string" && check.trim())
    return { ...args, check: { target: { name: check } } };
  if (!check || typeof check !== "object" || Array.isArray(check)) return args;
  const { action: _step, name, role, within, ...rest } = check as Args;
  const padded = (key: string, value: unknown) =>
    key === "value" ? value === null : empty(value) || value === false;
  const step = without(rest, padded);
  if (step.target === undefined && typeof name === "string" && name.trim())
    step.target = without(
      { name, role, within },
      (_key, value) => value === undefined || empty(value),
    );
  const kept = without(args, (key) => key === "check");
  return Object.keys(step).length ? { ...kept, check: step } : kept;
}

/**
 * `kind` says which fields a pointer step reads: only a drag has a destination and only a scroll
 * has dx / dy. A padded `to: {x: 0, y: 0}` on a click made the foreground driver check a drag
 * destination at the screen corner and refuse every right-click as occluded.
 */
function normalizePointer(args: Args): Args {
  const kind = args.kind;
  if (typeof kind !== "string") return args;
  args = withCheck(args);
  return without(args, (key, value) => {
    if (key === "to") return kind !== "drag" || value === null;
    if (key === "closing" || key === "check") return empty(value);
    if (key === "dx" || key === "dy") return kind !== "scroll" || value === null;
    return key !== "app" && key !== "kind" && value === null;
  });
}

/** Drops placeholder fields from keys / ui_action / pointer arguments; other tools pass through. */
export function normalizeComputerInput(tool: string, input: unknown): unknown {
  return readInput(tool, input, () => {});
}

/** The fields of a call that said something and were left out; their names only. */
export function ignoredComputerFields(tool: string, input: unknown): string[] {
  const ignored = new Set<string>();
  readInput(tool, input, (field) => ignored.add(field));
  return [...ignored];
}

function readInput(tool: string, input: unknown, ignore: Ignore): unknown {
  if (tool !== "keys" && tool !== "ui_action" && tool !== "pointer") return input;
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const args = input as Args;
  // A place on a screenshot is whole without them; a text next to it may be a step of its own.
  if (tool === "pointer")
    return normalizePointer(
      unread(args, (key) => ["elementId", "value", "path", "repeat"].includes(key), ignore),
    );
  if (tool === "ui_action") return normalizeUiAction(args, ignore);
  const types = !empty(args.text ?? null) || !empty(args.combo ?? null);
  return normalizeKeys(
    types ? unread(args, (key) => ["action", "value", "path"].includes(key), ignore) : args,
  );
}

/**
 * The keys call a ui_action with action "keys" stands for, or undefined. Models carry the batch
 * step's form over to a single call (three DeepSeek runs of one bench batch, a rejected call each
 * time); as a keys call it meets the same gate, checks and foreground question as any other.
 */
export function uiActionKeys(tool: string, args: unknown): Args | undefined {
  if (tool !== "ui_action" || !args || typeof args !== "object") return undefined;
  const { action, ...keys } = args as Args;
  return action === "keys" ? keys : undefined;
}
