import {
  AVATAR_COLORS,
  type AvatarEyes,
  type AvatarShape,
  avatarPaths,
  avatarShapes,
} from "@pibot/ui/avatar-paths";

// A Bot's avatar drawn with DOM APIs only, for the sandboxed preloads of script-less pages
// (the live island and the agent overlay). Colours are theme tokens.

const SVG = "http://www.w3.org/2000/svg";
const EYES = new Set(["marks", "dot", "oval", "pixel", "sleepy"]);
const COLORS = new Set<string>(AVATAR_COLORS);

export type FaceAvatar = { shape: string; color: string; eyes: string; image: string | null };

export function face(avatar: FaceAvatar) {
  const wrap = document.createElement("span");
  wrap.className = "face";
  if (avatar.image) {
    const image = document.createElement("img");
    image.src = avatar.image;
    image.alt = "";
    wrap.append(image);
    return wrap;
  }
  const shape = (Object.hasOwn(avatarShapes, avatar.shape) ? avatar.shape : "blob") as AvatarShape;
  const eyes = (EYES.has(avatar.eyes) ? avatar.eyes : "marks") as AvatarEyes;
  const color = COLORS.has(avatar.color) ? avatar.color : "violet";
  const paths = avatarPaths(shape, eyes, "working");
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "-8 -8 116 116");
  svg.setAttribute("aria-hidden", "true");
  const body = document.createElementNS(SVG, "path");
  body.setAttribute("d", paths.d);
  body.setAttribute("fill", `var(--avatar-${color})`);
  body.setAttribute("stroke", `var(--avatar-${color})`);
  body.setAttribute("stroke-width", "6");
  body.setAttribute("stroke-linejoin", "round");
  const eye = color === "gray" ? "var(--avatar-eye-gray)" : "var(--avatar-eye)";
  const fill = document.createElementNS(SVG, "path");
  fill.setAttribute("d", paths.fillD);
  fill.setAttribute("fill", eye);
  const stroke = document.createElementNS(SVG, "path");
  stroke.setAttribute("d", paths.strokeD);
  stroke.setAttribute("fill", "none");
  stroke.setAttribute("stroke", eye);
  stroke.setAttribute("stroke-width", String(paths.strokeW));
  stroke.setAttribute("stroke-linecap", "round");
  stroke.setAttribute("stroke-linejoin", "round");
  svg.append(body, fill, stroke);
  wrap.append(svg);
  return wrap;
}
