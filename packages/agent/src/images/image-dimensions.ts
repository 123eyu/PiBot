/**
 * Turns a requested ratio or size into each provider's own fields. Providers that ignore them are
 * still covered: the brain crops the delivered picture to the requested ratio.
 */
const RATIO = /^(\d{1,2}):(\d{1,2})$/;
const SIZE = /^(\d{2,5})x(\d{2,5})$/;

export interface ImageDimensions {
  aspectRatio?: string;
  size?: string;
}

function ratioValue(ratio: string | undefined) {
  const match = ratio && RATIO.exec(ratio);
  if (!match) return undefined;
  const w = Number(match[1]);
  const h = Number(match[2]);
  return w && h ? w / h : undefined;
}

/** Only well-formed values pass; anything else is dropped rather than sent to a paid endpoint. */
export function checkedDimensions(options: {
  aspectRatio?: unknown;
  size?: unknown;
}): ImageDimensions {
  const aspectRatio =
    typeof options.aspectRatio === "string" && ratioValue(options.aspectRatio)
      ? options.aspectRatio
      : undefined;
  const size =
    typeof options.size === "string" && SIZE.test(options.size) ? options.size : undefined;
  return { ...(aspectRatio ? { aspectRatio } : {}), ...(size ? { size } : {}) };
}

/** Exact pixels for a ratio at about `area` pixels (rounded up to multiples of 16). */
export function pixelsForRatio(ratio: string, area: number) {
  const value = ratioValue(ratio);
  if (!value) return undefined;
  const width = Math.ceil(Math.sqrt(area * value) / 16) * 16;
  const height = Math.ceil(width / value / 16) * 16;
  return `${width}x${height}`;
}

/** OpenAI gpt-image models take one of three sizes; pick the one with the same orientation. */
export function openAiSize(dimensions: ImageDimensions) {
  const exact = dimensions.size;
  if (exact === "1024x1024" || exact === "1536x1024" || exact === "1024x1536") return exact;
  const value = ratioValue(dimensions.aspectRatio) ?? (exact ? sizeValue(exact) : undefined);
  if (!value) return "auto";
  return value > 1.1 ? "1536x1024" : value < 0.9 ? "1024x1536" : "1024x1024";
}

function sizeValue(size: string) {
  const match = SIZE.exec(size);
  return match ? Number(match[1]) / Number(match[2]) : undefined;
}

// Ratios the Gemini image models accept in generationConfig.imageConfig.
const GEMINI_RATIOS = new Set([
  "1:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9",
]);

export function geminiImageConfig(dimensions: ImageDimensions) {
  return dimensions.aspectRatio && GEMINI_RATIOS.has(dimensions.aspectRatio)
    ? { imageConfig: { aspectRatio: dimensions.aspectRatio } }
    : {};
}

/**
 * Seedream 4.x/4.5 accept exact WxH between 2560×1440 and 4096×4096 pixels (4.0 down to 1280×720);
 * 3.0 takes 512–2048 per side. A ratio becomes exact pixels so it is no longer only a prompt hint.
 */
export function seedreamSize(dimensions: ImageDimensions, legacy: boolean) {
  if (dimensions.size) return dimensions.size;
  if (!dimensions.aspectRatio) return undefined;
  return pixelsForRatio(dimensions.aspectRatio, legacy ? 1024 * 1024 : 2560 * 1440);
}
