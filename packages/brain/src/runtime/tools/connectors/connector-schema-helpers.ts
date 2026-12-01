export type JsonSchemaNode = boolean | Record<string, unknown>;

const MAX_PATTERN_LENGTH = 256;
const MAX_QUANTIFIER_BOUND = 1000;
const MAX_GROUP_DEPTH = 16;
const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
const ARRAY_INDEX_PATTERN = /^(0|[1-9][0-9]*)$/;
const INVALID_POINTER_ESCAPE = /~(?![01])/;

export function isPlainSchemaObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Resolves a local RFC 6901 JSON Pointer (`#` or `#/...`) against the root schema. */
export function resolveLocalPointer(
  root: unknown,
  ref: string,
): { target: JsonSchemaNode; depth: number } | null {
  if (ref === "#") {
    if (typeof root !== "boolean" && !isPlainSchemaObject(root)) return null;
    return { target: root, depth: 0 };
  }
  if (!ref.startsWith("#/")) return null;
  const segments = ref.slice(2).split("/");
  if (segments.length > 24) return null;
  let cur: unknown = root;
  for (const raw of segments) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (INVALID_POINTER_ESCAPE.test(decoded)) return null;
    const segment = decoded.replace(/~1/g, "/").replace(/~0/g, "~");
    if (FORBIDDEN_SEGMENTS.has(segment)) return null;
    if (Array.isArray(cur)) {
      if (!ARRAY_INDEX_PATTERN.test(segment)) return null;
      const index = Number(segment);
      if (index >= cur.length) return null;
      cur = cur[index];
    } else if (isPlainSchemaObject(cur)) {
      if (!Object.hasOwn(cur, segment)) return null;
      cur = cur[segment];
    } else {
      return null;
    }
  }
  if (typeof cur !== "boolean" && !isPlainSchemaObject(cur)) return null;
  return { target: cur, depth: segments.length };
}

export function isMultipleOf(value: number, divisor: number): boolean {
  if (Number.isSafeInteger(value) && Number.isSafeInteger(divisor)) return value % divisor === 0;
  const quotient = value / divisor;
  if (!Number.isFinite(quotient)) return false;
  const nearest = Math.round(quotient);
  const tolerance = Math.max(1e-12, 16 * Number.EPSILON * Math.abs(quotient));
  return Math.abs(quotient - nearest) <= tolerance;
}

interface Quantifier {
  end: number;
  repeating: boolean;
  variable: boolean;
}

function readQuantifier(pattern: string, pos: number): Quantifier | null {
  const ch = pattern[pos];
  if (ch === "*" || ch === "+") {
    return { end: pattern[pos + 1] === "?" ? pos + 2 : pos + 1, repeating: true, variable: true };
  }
  if (ch === "?") {
    return { end: pattern[pos + 1] === "?" ? pos + 2 : pos + 1, repeating: false, variable: true };
  }
  if (ch === "{") {
    const match = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(pos));
    if (!match) return null;
    const min = Number(match[1]);
    const hasComma = match[2] !== undefined;
    const max = hasComma ? (match[2] === "" ? Number.POSITIVE_INFINITY : Number(match[2])) : min;
    if (
      min > MAX_QUANTIFIER_BOUND ||
      (Number.isFinite(max) && max > MAX_QUANTIFIER_BOUND) ||
      max < min
    )
      return { end: -1, repeating: true, variable: true };
    const end = pos + match[0].length + (pattern[pos + match[0].length] === "?" ? 1 : 0);
    return { end, repeating: max > 1, variable: max !== min };
  }
  return null;
}

/** Rejects ReDoS-prone regex features (nested quantifiers, backreferences, quantified lookarounds). */
export function compileSafePattern(pattern: string): RegExp | null {
  if (pattern.length > MAX_PATTERN_LENGTH) return null;
  type Frame = {
    lookaround: boolean;
    hasVarQ: boolean;
    hasAnyQ: boolean;
    hasAlt: boolean;
  };
  const stack: Frame[] = [{ lookaround: false, hasVarQ: false, hasAnyQ: false, hasAlt: false }];
  let inClass = false;
  let index = 0;
  while (index < pattern.length) {
    const ch = pattern[index];
    if (ch === "\\") {
      const next = pattern[index + 1];
      if (next === undefined) return null;
      if (!inClass && ((next >= "1" && next <= "9") || next === "k")) return null;
      index += 2;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      index += 1;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      index += 1;
      continue;
    }
    if (ch === "(") {
      if (stack.length > MAX_GROUP_DEPTH) return null;
      let lookaround = false;
      if (pattern[index + 1] === "?") {
        const marker = pattern[index + 2];
        if (marker === "=" || marker === "!") {
          lookaround = true;
          index += 3;
        } else if (marker === "<" && (pattern[index + 3] === "=" || pattern[index + 3] === "!")) {
          lookaround = true;
          index += 4;
        } else if (marker === ":") {
          index += 3;
        } else if (marker === "<") {
          const close = pattern.indexOf(">", index + 3);
          if (close === -1) return null;
          index = close + 1;
        } else {
          index += 2;
        }
      } else {
        index += 1;
      }
      stack.push({ lookaround, hasVarQ: false, hasAnyQ: false, hasAlt: false });
      continue;
    }
    if (ch === ")") {
      if (stack.length <= 1) return null;
      const frame = stack.pop();
      const parent = stack[stack.length - 1];
      if (!frame || !parent || (frame.lookaround && frame.hasAnyQ)) return null;
      index += 1;
      const q = readQuantifier(pattern, index);
      if (q) {
        if (q.end < 0 || frame.lookaround) return null;
        if (q.repeating && (frame.hasVarQ || frame.hasAlt)) return null;
        index = q.end;
        parent.hasAnyQ = true;
        if (q.variable || q.repeating || frame.hasVarQ) parent.hasVarQ = true;
      } else {
        if (frame.hasAnyQ) parent.hasAnyQ = true;
        if (frame.hasVarQ) parent.hasVarQ = true;
      }
      continue;
    }
    if (ch === "|") {
      const top = stack[stack.length - 1];
      if (top) top.hasAlt = true;
      index += 1;
      continue;
    }
    const q = readQuantifier(pattern, index);
    if (q) {
      if (q.end < 0) return null;
      const top = stack[stack.length - 1];
      if (top) {
        top.hasAnyQ = true;
        if (q.variable) top.hasVarQ = true;
      }
      index = q.end;
      continue;
    }
    index += 1;
  }
  if (inClass || stack.length !== 1) return null;
  try {
    return new RegExp(pattern, "u");
  } catch {
    try {
      return new RegExp(pattern);
    } catch {
      return null;
    }
  }
}
