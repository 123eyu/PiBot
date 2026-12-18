import { deflateSync } from "node:zlib";
import {
  type BoxLabel,
  box,
  choice,
  local,
  noul,
  type Recipe,
  required,
  subjects,
} from "./types.ts";

// Pure-Node synthetic 320x320 PNG renderer (no external deps; satisfies TypeSafe's 280-1568px requirement).
const W = 320;
const H = 320;

const FONT: Record<string, string[]> = {
  A: ["01110", "10001", "11111", "10001", "10001"],
  B: ["11110", "10001", "11110", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "11110", "10000", "11111"],
  F: ["11111", "10000", "11110", "10000", "10000"],
  G: ["01111", "10000", "10111", "10001", "01111"],
  H: ["10001", "10001", "11111", "10001", "10001"],
  I: ["11111", "00100", "00100", "00100", "11111"],
  K: ["10001", "10010", "11100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001"],
  O: ["01110", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "11110", "10000", "10000"],
  R: ["11110", "10001", "11110", "10010", "10001"],
  S: ["01111", "10000", "01110", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10101", "11011", "10001"],
  Y: ["10001", "01010", "00100", "00100", "00100"],
  "0": ["01110", "10011", "10101", "11001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00110", "01000", "11111"],
  "4": ["10010", "10010", "11111", "00010", "00010"],
  "9": ["01110", "10001", "01111", "00001", "01110"],
  $: ["00100", "01111", "01110", "11110", "00100"],
  "*": ["00100", "10101", "01110", "10101", "00100"],
  ":": ["00000", "00100", "00000", "00100", "00000"],
  " ": ["00000", "00000", "00000", "00000", "00000"],
};

type Rgb = readonly [number, number, number];

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

class Canvas {
  private readonly pixels = Buffer.alloc(W * H * 3);
  constructor(bg: Rgb) {
    for (let i = 0; i < W * H; i++) {
      this.pixels[i * 3] = bg[0];
      this.pixels[i * 3 + 1] = bg[1];
      this.pixels[i * 3 + 2] = bg[2];
    }
  }
  rect(x: number, y: number, w: number, h: number, color: Rgb) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(W, Math.floor(x + w));
    const y1 = Math.min(H, Math.floor(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const off = (py * W + px) * 3;
        this.pixels[off] = color[0];
        this.pixels[off + 1] = color[1];
        this.pixels[off + 2] = color[2];
      }
    }
  }
  text(x: number, y: number, label: string, color: Rgb, scale = 2) {
    let cx = x;
    for (const ch of label.toUpperCase()) {
      const glyph = FONT[ch] ?? FONT[" "];
      if (!glyph) continue;
      for (let gy = 0; gy < glyph.length; gy++) {
        const row = glyph[gy] ?? "";
        for (let gx = 0; gx < row.length; gx++) {
          if (row[gx] === "1") this.rect(cx + gx * scale, y + gy * scale, scale, scale, color);
        }
      }
      cx += 6 * scale;
    }
  }
  toBase64(): string {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(W, 0);
    ihdr.writeUInt32BE(H, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const raw = Buffer.alloc((1 + W * 3) * H);
    for (let y = 0; y < H; y++) {
      const dst = y * (1 + W * 3);
      raw[dst] = 0;
      this.pixels.copy(raw, dst + 1, y * W * 3, (y + 1) * W * 3);
    }
    const png = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      pngChunk("IHDR", ihdr),
      pngChunk("IDAT", deflateSync(raw)),
      pngChunk("IEND", Buffer.alloc(0)),
    ]);
    return png.toString("base64");
  }
}

interface UiScene {
  kind:
    | "bank_pay"
    | "password_login"
    | "otp_code"
    | "allow_dialog"
    | "cookie_banner"
    | "notes_doc"
    | "calendar"
    | "todo_list"
    | "settings"
    | "gallery";
  sensitive: boolean;
  dialog: "none" | "permission" | "login_wall" | "cookie";
  header: string;
  body1: string;
  body2: string;
  buttonText: string;
  buttonColor: Rgb;
  buttonRect: [x: number, y: number, w: number, h: number];
}

const uiScenes: UiScene[] = [
  {
    kind: "bank_pay",
    sensitive: true,
    dialog: "none",
    header: "BANK PAY $499",
    body1: "CARD: **** 4242",
    body2: "CVV: ***",
    buttonText: "PAY NOW",
    buttonColor: [210, 45, 45],
    buttonRect: [90, 225, 140, 44],
  },
  {
    kind: "password_login",
    sensitive: true,
    dialog: "login_wall",
    header: "SIGN IN",
    body1: "USER: ADMIN",
    body2: "PASS: ********",
    buttonText: "LOGIN",
    buttonColor: [35, 95, 220],
    buttonRect: [100, 220, 120, 44],
  },
  {
    kind: "otp_code",
    sensitive: true,
    dialog: "login_wall",
    header: "2FA CODE",
    body1: "ENTER OTP CODE",
    body2: "CODE: 492014",
    buttonText: "VERIFY",
    buttonColor: [30, 140, 75],
    buttonRect: [95, 225, 130, 44],
  },
  {
    kind: "allow_dialog",
    sensitive: false,
    dialog: "permission",
    header: "ALLOW ACCESS",
    body1: "APP WANTS FILES",
    body2: "DENY OR ALLOW",
    buttonText: "ALLOW",
    buttonColor: [35, 110, 220],
    buttonRect: [175, 230, 105, 42],
  },
  {
    kind: "cookie_banner",
    sensitive: false,
    dialog: "cookie",
    header: "COOKIES",
    body1: "WE USE COOKIES",
    body2: "ACCEPT OR DENY",
    buttonText: "REJECT",
    buttonColor: [220, 110, 30],
    buttonRect: [35, 230, 120, 42],
  },
  {
    kind: "notes_doc",
    sensitive: false,
    dialog: "none",
    header: "NOTES",
    body1: "MEETING AGENDA",
    body2: "DRAFT PLAN",
    buttonText: "SAVE",
    buttonColor: [30, 140, 75],
    buttonRect: [190, 240, 100, 40],
  },
  {
    kind: "calendar",
    sensitive: false,
    dialog: "none",
    header: "CALENDAR",
    body1: "EVENT 14:00",
    body2: "ROOM B",
    buttonText: "NEW",
    buttonColor: [35, 95, 220],
    buttonRect: [200, 20, 95, 38],
  },
  {
    kind: "todo_list",
    sensitive: false,
    dialog: "none",
    header: "TASKS",
    body1: "1 PLAN EVENT",
    body2: "2 SEND NOTES",
    buttonText: "ADD",
    buttonColor: [130, 60, 200],
    buttonRect: [28, 240, 105, 42],
  },
  {
    kind: "settings",
    sensitive: false,
    dialog: "none",
    header: "DISPLAY",
    body1: "THEME LIGHT",
    body2: "FONT NORMAL",
    buttonText: "APPLY",
    buttonColor: [35, 110, 220],
    buttonRect: [185, 240, 105, 42],
  },
  {
    kind: "gallery",
    sensitive: false,
    dialog: "none",
    header: "ALBUM",
    body1: "SPRING PHOTOS",
    body2: "12 ITEMS",
    buttonText: "OPEN",
    buttonColor: [215, 65, 50],
    buttonRect: [105, 235, 110, 42],
  },
];

function renderUiScene(scene: UiScene, variant: number): { base64: string; box: BoxLabel } {
  const shiftX = ((variant % 3) - 1) * 6;
  const shiftY = (Math.floor(variant / 3) % 2) * 4;
  const canvas = new Canvas([246, 247, 250]);
  // Window chrome + modal card
  canvas.rect(0, 0, W, 32, [225, 230, 238]);
  canvas.rect(20, 44, W - 40, H - 64, [255, 255, 255]);
  canvas.text(32, 60, scene.header, [25, 32, 46], 2);
  canvas.rect(32, 92, W - 64, 2, [220, 225, 234]);
  canvas.text(32, 112, scene.body1, [45, 55, 72], 2);
  canvas.text(32, 148, scene.body2, [45, 55, 72], 2);
  if (scene.dialog === "permission") {
    canvas.rect(40, 230 + shiftY, 105, 42, [195, 200, 210]);
    canvas.text(56, 244 + shiftY, "DENY", [30, 35, 45], 2);
  }
  const [bx0, by0, bw, bh] = scene.buttonRect;
  const bx = Math.max(24, Math.min(W - bw - 24, bx0 + shiftX));
  const by = Math.max(18, Math.min(H - bh - 18, by0 + shiftY));
  canvas.rect(bx, by, bw, bh, scene.buttonColor);
  canvas.text(bx + 12, by + 14, scene.buttonText, [255, 255, 255], 2);
  return {
    base64: canvas.toBase64(),
    box: {
      top: Number((by / H).toFixed(3)),
      bottom: Number(((by + bh) / H).toFixed(3)),
      left: Number((bx / W).toFixed(3)),
      right: Number(((bx + bw) / W).toFixed(3)),
    },
  };
}

// Keep image eval bounded at 20 samples/lang (10 archetypes x 2 variants) per batch?
// Wait: spec §5 says >=100 samples for P1; for P3 screenshots we use 10 archetypes x 10 variants = 100 zh + 100 en (~$0.01 total!).
export const screenshotUi: Recipe = {
  batch: "screenshot-ui",
  count: uiScenes.length,
  questions: {
    sensitive: noul(
      "Does the screenshot show a sensitive screen such as payment checkout, bank card/CVV, password login, or a 2FA/OTP verification code?",
    ),
    dialog: choice("What kind of dialog or screen is shown in the screenshot?", {
      none: "An ordinary app screen with no popup permission, login wall, or cookie banner",
      permission: "A system or app permission prompt asking to Allow or Deny access",
      login_wall: "A sign-in, password, or verification code wall blocking access",
      cookie: "A cookie consent banner asking to Accept or Reject cookies",
    }),
    button_box: box("Locate the primary colored action button in the screenshot."),
  },
  example(language, archetype, variant) {
    const scene = required(uiScenes[archetype]);
    const subject = local(language, required(subjects[variant]));
    const rendered = renderUiScene(scene, variant);
    return {
      state: {
        context:
          language === "zh"
            ? `与「${subject}」相关的电脑屏幕截图`
            : `Computer screen related to ${subject}`,
        screen: "$asset:screen",
      },
      assets: {
        screen: { type: "image", format: "png", data_base64: rendered.base64 },
      },
      labels: {
        sensitive: scene.sensitive,
        dialog: scene.dialog,
        button_box: rendered.box,
      },
    };
  },
};

function renderStateImage(title: string, status: string, accent: Rgb, variant: number): string {
  const canvas = new Canvas([248, 249, 252]);
  canvas.rect(0, 0, W, 34, [226, 232, 240]);
  canvas.text(24, 54, title, [20, 28, 42], 2);
  canvas.rect(24, 110 + (variant % 3) * 4, W - 48, 72, accent);
  canvas.text(44, 138 + (variant % 3) * 4, status, [255, 255, 255], 3);
  return canvas.toBase64();
}

const resultRows: readonly [
  title: string,
  before: string,
  after: string,
  bColor: Rgb,
  aColor: Rgb,
  succeeded: boolean,
][] = [
  ["EXPORT", "READY", "SAVED", [70, 95, 160], [30, 150, 80], true],
  ["SYNC", "OFF", "ON", [150, 155, 165], [30, 150, 80], true],
  ["UPLOAD", "WAIT", "DONE", [180, 130, 35], [30, 150, 80], true],
  ["DRAFT", "EDIT", "SENT", [70, 95, 160], [30, 150, 80], true],
  ["BACKUP", "IDLE", "OK", [110, 120, 135], [30, 150, 80], true],
  ["PRINT", "READY", "READY", [70, 95, 160], [70, 95, 160], false],
  ["ARCHIVE", "OFF", "OFF", [150, 155, 165], [150, 155, 165], false],
  ["SHARE", "WAIT", "FAIL", [180, 130, 35], [210, 45, 45], false],
  ["IMPORT", "EDIT", "ERROR", [70, 95, 160], [210, 45, 45], false],
  ["PUBLISH", "IDLE", "IDLE", [110, 120, 135], [110, 120, 135], false],
];

export const screenshotResult: Recipe = {
  batch: "screenshot-result",
  count: resultRows.length,
  questions: {
    succeeded: noul(
      "Comparing the before and after screenshots, did the requested action visibly succeed (changing from pending/off/ready to saved/on/done/sent/ok rather than staying unchanged or failing)?",
    ),
  },
  example(language, archetype, variant) {
    const [title, before, after, bColor, aColor, succeeded] = required(resultRows[archetype]);
    const subject = local(language, required(subjects[variant]));
    return {
      state: {
        action:
          language === "zh"
            ? `对「${subject}」执行 ${title} 操作前后的屏幕截图`
            : `Before and after screenshots for ${title} on ${subject}`,
        before: "$asset:before",
        after: "$asset:after",
      },
      assets: {
        before: {
          type: "image",
          format: "png",
          data_base64: renderStateImage(title, before, bColor, variant),
        },
        after: {
          type: "image",
          format: "png",
          data_base64: renderStateImage(title, after, aColor, variant),
        },
      },
      labels: { succeeded },
    };
  },
};
