// Text that Pi Bot has no keys for on Linux.
import { notDelivered } from "../core/errors.ts";

/** Cua's typed text loses these ("cua-linux 测试" arrived as "cua-linux"). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: printable ASCII range check
const OUTSIDE_ASCII = /[^\x09\x0a\x0d\x20-\x7e]/;

export const outsideAscii = (text: string | undefined) =>
  text !== undefined && OUTSIDE_ASCII.test(text);

/** Refused with none of the text entered. */
export const textRefused = () => notDelivered("unsupported", "text_not_typed_here");
