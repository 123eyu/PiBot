import type {
  PhoneActStatus,
  PhoneElement,
  PhoneScreen,
  PhoneScreenshot,
} from "@pibot/remote-contract";
import { z } from "zod";

// Pinky's results are text for models (docs/mcp.md "Results"): a status line, sentences, then the
// screen as one `[ref] role "label" @x,y state` line per element (or a diff after an action).
// Everything here is untrusted text from a third-party program; it is parsed defensively and
// never trusted to decide anything on its own.

const ContentSchema = z.object({
  content: z
    .array(
      z.union([
        z.object({ type: z.literal("text"), text: z.string() }),
        z.object({ type: z.literal("image"), data: z.string(), mimeType: z.string() }),
        z.object({ type: z.string() }),
      ]),
    )
    .max(64),
});

export interface PinkyReply {
  /** `settled`, `uncertain`, …, or the code of an `error: <code>` line. */
  status: string;
  error: boolean;
  /** The phone's name, when the status line carries one. */
  device?: string;
  fields: Record<string, string>;
  text: string;
  image?: PhoneScreenshot;
}

const IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);
/** Pictures above this stay out of results and cards (no resizing in the brain). */
const MAX_IMAGE_BASE64 = 1_400_000;

export function pinkyReply(result: unknown, errorText?: string): PinkyReply {
  const parsed = ContentSchema.safeParse(result);
  const blocks = parsed.success ? parsed.data.content : [];
  const text =
    errorText ??
    blocks
      .flatMap((block) => ("text" in block && typeof block.text === "string" ? [block.text] : []))
      .join("\n");
  const picture = blocks.find(
    (block): block is { type: "image"; data: string; mimeType: string } =>
      block.type === "image" && "data" in block,
  );
  const first = text.split("\n", 1)[0]?.trim() ?? "";
  const segments = first.split(" · ").map((part) => part.trim());
  const head = segments.shift() ?? "";
  const error = /^error:\s*/.exec(head);
  const fields: Record<string, string> = {};
  let device: string | undefined;
  for (const segment of segments) {
    const pair = /^([a-z_]+):\s*(.*)$/.exec(segment);
    if (pair?.[1]) fields[pair[1]] = pair[2] ?? "";
    else if (device === undefined && segment && !/^(?:no change|allowed once)$/.test(segment))
      device = segment.slice(0, 200);
  }
  return {
    status: error ? head.slice(error[0].length).trim() : head,
    error: !!error,
    ...(device ? { device } : {}),
    fields,
    text,
    ...(picture && IMAGE_TYPES.has(picture.mimeType) && picture.data.length <= MAX_IMAGE_BASE64
      ? {
          image: {
            mimeType: picture.mimeType as PhoneScreenshot["mimeType"],
            data: picture.data,
          },
        }
      : {}),
  };
}

const ELEMENT = /^\s*\[(\d{1,9})\]\s+([A-Za-z_][\w-]{0,39})\s+"((?:[^"\\]|\\.)*)"(.*)$/;
const AT = /@(-?\d{1,6}),(-?\d{1,6})/;
const unquote = (text: string) => text.replace(/\\(["\\])/g, "$1");

/** The full screen of an observe or connect result. */
export function pinkyScreen(reply: PinkyReply, phone: string): PhoneScreen {
  const elements: PhoneElement[] = [];
  const texts: string[] = [];
  let app: PhoneScreen["app"] = {};
  let size: PhoneScreen["size"];
  let locked = false;
  let blocked = false;
  for (const line of reply.text.split("\n")) {
    if (line.startsWith("screen ")) {
      for (const part of line.split(" · ")) {
        const dims = /^screen (\d{2,5})x(\d{2,5})/.exec(part);
        if (dims) size = { width: Number(dims[1]), height: Number(dims[2]) };
        const named = /^app:\s*(.*?)(?:\s+\(([^()]+)\))?$/.exec(part.trim());
        if (named) {
          if (/^blocked app$/i.test(named[1] ?? "")) blocked = true;
          else
            app = {
              ...(named[1] ? { name: named[1].slice(0, 200) } : {}),
              ...(named[2] ? { id: named[2].slice(0, 200) } : {}),
            };
        }
        if (/^(?:locked|lock screen)$/i.test(part.trim())) locked = true;
      }
      continue;
    }
    const element = ELEMENT.exec(line);
    if (element) {
      const rest = element[4] ?? "";
      const at = AT.exec(rest);
      elements.push({
        id: Number(element[1]),
        role: (element[2] ?? "other").toLowerCase(),
        text: unquote(element[3] ?? "").slice(0, 500),
        ...(at ? { at: { x: Number(at[1]), y: Number(at[2]) } } : {}),
        states: rest
          .replace(AT, " ")
          .split(/\s+/)
          .filter((word) => /^[a-z_]{1,40}$/.test(word))
          .slice(0, 16),
      });
      continue;
    }
    const extra = /^(?:ocr|toast|notification|dialog):?\s+(.*)$/.exec(line.trim());
    if (extra?.[1]) texts.push(unquote(extra[1].replace(AT, "").trim().replace(/^"|"$/g, "")));
  }
  return {
    phone,
    app,
    ...(locked ? { locked: true } : {}),
    ...(blocked ? { blocked: true } : {}),
    ...(size ? { size } : {}),
    elements: elements.slice(0, 600),
    texts: texts.slice(0, 200).map((text) => text.slice(0, 500)),
    ...(reply.image ? { screenshot: reply.image } : {}),
  };
}

/** Pinky's status in the unified vocabulary (docs/mcp.md "Statuses" and "Errors"). */
export function pinkyStatus(reply: PinkyReply): PhoneActStatus {
  if (reply.error)
    return reply.status === "device_offline" || reply.status === "device_paused"
      ? "phone_offline"
      : reply.status === "not_found"
        ? "not_found"
        : reply.status === "unsupported"
          ? "unsupported"
          : reply.status === "device_busy" || reply.status === "lease_held"
            ? "needs_person"
            : "failed";
  switch (reply.status) {
    case "settled":
      return "done";
    case "uncertain":
      return "uncertain";
    case "stale":
      return "stale";
    case "blocked_by_policy":
      return "refused";
    case "approval_denied":
      return "declined";
    case "approval_pending":
    case "device_locked":
    case "device_needs_setup":
    case "paused":
      return "needs_person";
    case "user_took_over":
    case "stopped":
      return "stopped";
    default:
      return "failed";
  }
}
