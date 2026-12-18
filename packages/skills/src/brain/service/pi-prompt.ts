// Keep quoting and replacement compatible with the pinned Pi SDK's core/prompt-templates.js.
const placeholders =
  /\$\{(\d+|ARGUMENTS|@):-([^}]*)\}|\$\{@:(\d+)(?::(\d+))?\}|\$(ARGUMENTS|@|\d+)/gu;

export function piPromptArguments(body: string, argumentHint?: string) {
  const hint = argumentHint
    ?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .trim()
    .slice(0, 160);
  let positions = 0;
  let rest = false;
  for (const [, target = "", , start, , simple = ""] of body.matchAll(placeholders)) {
    const token = target || simple;
    if (start || token === "@" || token === "ARGUMENTS") rest = true;
    else positions = Math.max(positions, Math.min(9, Number(token)));
  }
  return { positions, rest, ...(hint ? { hint } : {}) };
}

function parseArguments(input: string) {
  const args: string[] = [];
  let value = "";
  let started = false;
  let quote: string | undefined;
  let quoteStart = 0;
  for (let index = 0; index < input.length; index++) {
    const char = input.charAt(index);
    if (quote) {
      if (char === "\\" && input[index + 1] === quote) {
        value += quote;
        index++;
      } else if (char === quote) quote = undefined;
      else value += char;
    } else if (!started && (char === "'" || char === '"')) {
      started = true;
      quote = char;
      quoteStart = index;
    } else if (/\s/u.test(char)) {
      if (started) args.push(value);
      value = "";
      started = false;
    } else {
      value += char;
      started = true;
    }
    if (quote && index === input.length - 1) {
      // Without a matching end quote, Pi keeps the opening character and re-reads the rest.
      quote = undefined;
      value = input.charAt(quoteStart);
      index = quoteStart;
    }
  }
  if (started) args.push(value);
  return args;
}

export function expandPiPrompt(body: string, input: string) {
  const args = parseArguments(input);
  const arg = (token: string) =>
    token === "ARGUMENTS" || token === "@" ? args.join(" ") : (args[Number(token) - 1] ?? "");
  return body.replace(placeholders, (_match, target, fallback, start, length, simple) => {
    if (target !== undefined) return arg(target) || fallback;
    if (start !== undefined) {
      const offset = Math.max(0, Number(start) - 1);
      return args
        .slice(offset, length === undefined ? undefined : offset + Number(length))
        .join(" ");
    }
    return arg(simple);
  });
}
