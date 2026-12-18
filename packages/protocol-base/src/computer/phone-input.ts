// Strict-mode and OpenAI-compatible providers (including DeepSeek on OpenRouter) frequently drop
// `anyOf` fields or pad every optional property with null / blank defaults. Normalising phone_act
// and phone_run before schema validation and policy keeps every step going through the same strict
// schema, screen resolution, block list and approval gate without failing on placeholder noise.

type Args = Record<string, unknown>;

const ALLOWED_STEP_FIELDS: Record<string, ReadonlySet<string>> = {
  tap: new Set(["target", "longPress"]),
  type: new Set(["target", "text", "submit", "append"]),
  swipe: new Set(["target", "direction"]),
  key: new Set(["key"]),
  open_app: new Set(["app"]),
  back: new Set([]),
  home: new Set([]),
  wait: new Set(["text", "timeoutMs"]),
};

const SWIPE_DIRECTIONS = new Set(["up", "down", "left", "right"]);

const isBlankString = (value: unknown): boolean => typeof value === "string" && !value.trim();

const isPlaceholderValue = (value: unknown): boolean =>
  value === null || value === undefined || isBlankString(value) || value === false || value === 0;

function coerceTargetToString(value: unknown): unknown {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    Number.isSafeInteger(value)
  ) {
    return String(value);
  }
  return value;
}

function normalizePhoneStep(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const input = raw as Args;
  const action = typeof input.action === "string" ? input.action : undefined;
  const allowed = action ? ALLOWED_STEP_FIELDS[action] : undefined;

  const next: Args = {};
  let changed = false;

  for (const [key, value] of Object.entries(input)) {
    if (value === null || value === undefined) {
      changed = true;
      continue;
    }
    if (key === "action") {
      next[key] = value;
      continue;
    }
    if (key === "intent") {
      if (isBlankString(value)) {
        changed = true;
        continue;
      }
      next[key] = value;
      continue;
    }
    if (key === "phone") {
      if (isBlankString(value)) {
        changed = true;
        continue;
      }
      next[key] = value;
      continue;
    }
    // Preserve non-empty `text` on `tap` / `open_app` / `swipe` temporarily so we can map common
    // model field swaps right below; drop placeholder values for fields unused by this action.
    if (allowed && !allowed.has(key)) {
      const keepForRecovery =
        (action === "tap" &&
          key === "text" &&
          typeof value === "string" &&
          value.trim().length > 0) ||
        (action === "open_app" &&
          (key === "target" || key === "text") &&
          typeof value === "string" &&
          value.trim().length > 0) ||
        (action === "swipe" &&
          key === "text" &&
          typeof value === "string" &&
          SWIPE_DIRECTIONS.has(value.trim().toLowerCase()));
      if (!keepForRecovery && isPlaceholderValue(value)) {
        changed = true;
        continue;
      }
    }
    if (key !== "text" && isBlankString(value)) {
      changed = true;
      continue;
    }
    if (key === "target") {
      const coerced = coerceTargetToString(value);
      if (coerced !== value) changed = true;
      next[key] = coerced;
      continue;
    }
    next[key] = value;
  }

  if (
    action === "tap" &&
    next.target === undefined &&
    typeof next.text === "string" &&
    next.text.trim()
  ) {
    next.target = next.text.trim();
    delete next.text;
    changed = true;
  } else if (action === "open_app" && next.app === undefined) {
    const candidate =
      typeof next.target === "string" && next.target.trim()
        ? next.target.trim()
        : typeof next.text === "string" && next.text.trim()
          ? next.text.trim()
          : undefined;
    if (candidate) {
      next.app = candidate;
      delete next.target;
      delete next.text;
      changed = true;
    }
  } else if (
    action === "swipe" &&
    next.direction === undefined &&
    typeof next.text === "string" &&
    SWIPE_DIRECTIONS.has(next.text.trim().toLowerCase())
  ) {
    next.direction = next.text.trim().toLowerCase();
    delete next.text;
    changed = true;
  }

  return changed ? next : raw;
}

/** Normalises phone_act / phone_run inputs (drops strict-mode placeholders, flattens target). */
export function normalizePhoneInput(tool: string, input: unknown): unknown {
  if (tool !== "phone_act" && tool !== "phone_run") return input;
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  if (tool === "phone_act") return normalizePhoneStep(input);
  const record = input as Args;
  let changed = false;
  const next: Args = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === "phone" && (value === null || value === undefined || isBlankString(value))) {
      changed = true;
      continue;
    }
    if (key === "steps" && Array.isArray(value)) {
      const steps = value.map(normalizePhoneStep);
      if (steps.some((step, index) => step !== value[index])) changed = true;
      next.steps = steps;
      continue;
    }
    next[key] = value;
  }
  return changed ? next : input;
}
