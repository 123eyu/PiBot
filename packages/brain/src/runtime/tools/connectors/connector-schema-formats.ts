import { isIPv4, isIPv6 } from "node:net";

const FORMAT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):?(\d{2}))?$/;
const DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):?(\d{2}))?$/;
const ASCII_HOSTNAME_LABEL = /^[a-zA-Z0-9-]+$/;
const IDN_FORBIDDEN_LABEL = /[/@:?#[\]!$&'()*+,;=\\]/;
const INVALID_POINTER_ESCAPE = /~(?![01])/;
const RELATIVE_JSON_POINTER = /^(?:0|[1-9]\d*)(#|\/.*)?$/;
const WEEK_DURATION = /^P\d+W$/;

function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isAsciiVisible(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) return false;
  }
  return value.length > 0;
}

export function isValidFormatName(name: string): boolean {
  return FORMAT_NAME.test(name);
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= (days[month - 1] ?? 0);
}

function isValidTimeParts(
  hour: number,
  minute: number,
  second: number,
  offsetHour?: number,
  offsetMinute?: number,
): boolean {
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 60) return false;
  if (offsetHour !== undefined && (offsetHour < 0 || offsetHour > 23)) return false;
  if (offsetMinute !== undefined && (offsetMinute < 0 || offsetMinute > 59)) return false;
  return true;
}

function isValidDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  return (
    match !== null && isValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))
  );
}

function isValidTime(value: string): boolean {
  const match = TIME_PATTERN.exec(value);
  if (!match) return false;
  return isValidTimeParts(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    match[5] ? Number(match[5]) : undefined,
    match[6] ? Number(match[6]) : undefined,
  );
}

function isValidDateTime(value: string): boolean {
  const match = DATE_TIME_PATTERN.exec(value);
  if (!match) return false;
  return (
    isValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3])) &&
    isValidTimeParts(
      Number(match[4]),
      Number(match[5]),
      Number(match[6]),
      match[8] ? Number(match[8]) : undefined,
      match[9] ? Number(match[9]) : undefined,
    )
  );
}

function isAsciiDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isValidDuration(value: string): boolean {
  if (!value.startsWith("P") || value.length < 3) return false;
  if (WEEK_DURATION.test(value)) return true;
  let index = 1;
  let inTime = false;
  let stage = 0;
  let hasUnit = false;
  let hasTimeUnit = false;
  while (index < value.length) {
    if (value[index] === "T") {
      if (inTime) return false;
      inTime = true;
      stage = 3;
      index += 1;
      continue;
    }
    const digitStart = index;
    while (index < value.length && isAsciiDigit(value.charCodeAt(index))) index += 1;
    if (index === digitStart || index >= value.length) return false;
    let hasFraction = false;
    if (inTime && (value[index] === "." || value[index] === ",")) {
      hasFraction = true;
      index += 1;
      const fracStart = index;
      while (index < value.length && isAsciiDigit(value.charCodeAt(index))) index += 1;
      if (index === fracStart || index >= value.length) return false;
    }
    const unit = value[index];
    index += 1;
    const nextStage = !inTime
      ? unit === "Y"
        ? 1
        : unit === "M"
          ? 2
          : unit === "D"
            ? 3
            : 0
      : unit === "H"
        ? 4
        : unit === "M"
          ? 5
          : unit === "S"
            ? 6
            : 0;
    if (nextStage <= stage || (hasFraction && unit !== "S")) return false;
    stage = nextStage;
    hasUnit = true;
    if (inTime) hasTimeUnit = true;
  }
  return hasUnit && (!inTime || hasTimeUnit);
}

function isValidHostname(value: string, allowUnicode: boolean): boolean {
  if (value.length < 1 || value.length > 253 || hasControlOrSpace(value)) return false;
  for (const label of value.split(".")) {
    if (label.length < 1 || label.length > 63 || label.startsWith("-") || label.endsWith("-"))
      return false;
    if (allowUnicode ? IDN_FORBIDDEN_LABEL.test(label) : !ASCII_HOSTNAME_LABEL.test(label))
      return false;
  }
  return true;
}

function isValidEmail(value: string, allowUnicode: boolean): boolean {
  if (value.length < 3 || value.length > 320 || hasControlOrSpace(value)) return false;
  if (!allowUnicode && !isAsciiVisible(value)) return false;
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) return false;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length > 64 || domain.length < 3 || domain.length > 253) return false;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  return domain.includes(".") && isValidHostname(domain, allowUnicode);
}

function isValidUri(value: string): boolean {
  if (!value.length || hasControlOrSpace(value)) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

function isValidUriReference(value: string): boolean {
  if (hasControlOrSpace(value)) return false;
  try {
    new URL(value, "https://example.invalid/");
    return true;
  } catch {
    return false;
  }
}

function isValidJsonPointer(value: string): boolean {
  return value === "" || (value.startsWith("/") && !INVALID_POINTER_ESCAPE.test(value));
}

function isValidRelativeJsonPointer(value: string): boolean {
  const match = RELATIVE_JSON_POINTER.exec(value);
  if (!match) return false;
  return !match[1] || match[1] === "#" || !INVALID_POINTER_ESCAPE.test(match[1]);
}

function isValidRegexSyntax(value: string): boolean {
  if (value.length > 4096) return false;
  try {
    new RegExp(value);
    return true;
  } catch {
    return false;
  }
}

export function matchesFormat(format: string, value: string): boolean {
  switch (format) {
    case "date-time":
      return isValidDateTime(value);
    case "date":
      return isValidDate(value);
    case "time":
      return isValidTime(value);
    case "duration":
      return isValidDuration(value);
    case "email":
      return isValidEmail(value, false);
    case "idn-email":
      return isValidEmail(value, true);
    case "uri":
    case "iri":
      return isValidUri(value);
    case "uri-reference":
    case "iri-reference":
      return isValidUriReference(value);
    case "uuid":
      return UUID_PATTERN.test(value);
    case "ipv4":
      return isIPv4(value);
    case "ipv6":
      return isIPv6(value);
    case "hostname":
      return isValidHostname(value, false);
    case "idn-hostname":
      return isValidHostname(value, true);
    case "json-pointer":
      return isValidJsonPointer(value);
    case "relative-json-pointer":
      return isValidRelativeJsonPointer(value);
    case "regex":
      return isValidRegexSyntax(value);
    default:
      // Draft 2020-12 treats unrecognized and numeric/binary format hints as annotations.
      return true;
  }
}
