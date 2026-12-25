import { randomBytes } from "node:crypto";
import type { Point, Size } from "../core/types.ts";
import type { Shown } from "./aimed-at.ts";
import type { ElementFacts } from "./tree.ts";

/**
 * What a screenshot showed, so a later pointer call can turn the model's pixel coordinates
 * back into global logical points:
 *   point = origin + pixel × logicalSize / pixelSize
 * per window or per display, which is what keeps Retina (2×) and 1× external displays right.
 */
export interface Frame {
  kind: "window" | "display";
  /** Grant the screenshot was taken under; frames are not shared across runs. */
  grantKey: string;
  pid?: number;
  windowId?: string;
  /** Global logical point of the image's top-left pixel. */
  origin: Point;
  /** Logical size the image covers. */
  size: Size;
  /** Pixel size of the image the model received. */
  pixels: Size;
  /** The app's window under the last point aimed at on a picture of a display. */
  aimed?: { pid: number; windowId: string } | undefined;
  /** What was where in the window when the picture was taken, when a read says so. */
  shown?: Shown | undefined;
  /** Where the caller was told a thing went since, as a global point. */
  told?: { at: Point; facts: ElementFacts };
  /** The same for a drag in one window that took its points from a read after the picture. */
  dragged?: { window: string; shown: Shown; told?: { at: Point; facts: ElementFacts } };
  at: number;
}

export function toGlobal(frame: Frame, pixel: Point): Point {
  return {
    x: frame.origin.x + (pixel.x * frame.size.width) / frame.pixels.width,
    y: frame.origin.y + (pixel.y * frame.size.height) / frame.pixels.height,
  };
}

/** The other way round, as a whole pixel. */
export const toPixel = (frame: Frame, point: Point): Point => ({
  x: Math.round(((point.x - frame.origin.x) * frame.pixels.width) / frame.size.width),
  y: Math.round(((point.y - frame.origin.y) * frame.pixels.height) / frame.size.height),
});

export function inside(frame: Pick<Frame, "pixels">, pixel: Point): boolean {
  return (
    pixel.x >= 0 && pixel.y >= 0 && pixel.x < frame.pixels.width && pixel.y < frame.pixels.height
  );
}

/** Recent screenshots only: a frame older than `ttlMs` must be re-taken before clicking. */
export function createFrameRegistry(
  options: { max?: number; ttlMs?: number; now?: () => number } = {},
) {
  const max = options.max ?? 32;
  const ttlMs = options.ttlMs ?? 10 * 60_000;
  const now = options.now ?? Date.now;
  const frames = new Map<string, Frame>();
  return {
    add(frame: Omit<Frame, "at">): string {
      const id = randomBytes(12).toString("base64url");
      frames.set(id, { ...frame, at: now() });
      while (frames.size > max) frames.delete(frames.keys().next().value as string);
      return id;
    },
    get(id: string, grantKey: string): Frame | undefined {
      const frame = frames.get(id);
      if (!frame || frame.grantKey !== grantKey) return undefined;
      if (now() - frame.at > ttlMs) {
        frames.delete(id);
        return undefined;
      }
      return frame;
    },
    /** A read that was under way when a picture of the window was taken says what is on it. */
    showed(grantKey: string, pid: number, windowId: string, shown: Shown) {
      for (const frame of frames.values())
        if (
          frame.grantKey === grantKey &&
          frame.pid === pid &&
          frame.windowId === windowId &&
          frame.at >= shown.at &&
          (frame.shown?.at ?? 0) < shown.at
        )
          frame.shown = { ...shown, during: true };
    },
    /** A run's replacement grant (same run, wider or renewed) keeps the screenshots it took. */
    rekey(from: string, to: string) {
      for (const frame of frames.values()) if (frame.grantKey === from) frame.grantKey = to;
    },
    dropGrant(grantKey: string) {
      for (const [id, frame] of [...frames]) if (frame.grantKey === grantKey) frames.delete(id);
    },
    clear: () => frames.clear(),
  };
}
