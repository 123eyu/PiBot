import { crc32, deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
// Channels per pixel for 8-bit, non-interlaced colour types; others are left untouched.
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** Within 1% counts as the requested ratio, so a 1600×900 picture is never cropped for 16:9. */
const TOLERANCE = 0.01;

function chunk(type: string, data: Buffer) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Providers often ignore a requested ratio (Seedream returned 1600×1600 for 16:9), so the program
 * centre-crops the PNG to the ratio the request asked for. Returns undefined when the picture
 * already fits, or when it is a PNG variant this decoder does not handle (left as delivered).
 */
export function cropPngToRatio(bytes: Uint8Array, ratio: string): Buffer | undefined {
  const [rw, rh] = ratio.split(":").map(Number);
  if (!rw || !rh) return undefined;
  const input = Buffer.from(bytes);
  if (input.length < 33 || !input.subarray(0, 8).equals(SIGNATURE)) return undefined;
  let offset = 8;
  let ihdr: Buffer | undefined;
  const idat: Buffer[] = [];
  const keep: Buffer[] = [];
  while (offset + 12 <= input.length) {
    const length = input.readUInt32BE(offset);
    const type = input.toString("ascii", offset + 4, offset + 8);
    const data = input.subarray(offset + 8, offset + 8 + length);
    if (offset + 12 + length > input.length) return undefined;
    if (type === "IHDR") ihdr = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "PLTE" || type === "tRNS")
      keep.push(input.subarray(offset, offset + 12 + length));
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  if (!ihdr || !idat.length) return undefined;
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const depth = ihdr[8] as number;
  const colour = ihdr[9] as number;
  const interlace = ihdr[12];
  const channels = CHANNELS[colour];
  if (!channels || depth !== 8 || interlace !== 0 || !width || !height) return undefined;
  const target = rw / rh;
  if (Math.abs(width / height - target) / target <= TOLERANCE) return undefined;
  const wide = width / height > target;
  const outWidth = wide ? Math.max(1, Math.round(height * target)) : width;
  const outHeight = wide ? height : Math.max(1, Math.round(width / target));
  const left = Math.floor((width - outWidth) / 2);
  const top = Math.floor((height - outHeight) / 2);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) return undefined;
  const out = Buffer.alloc((outWidth * channels + 1) * outHeight);
  let previous = Buffer.alloc(stride);
  let row = Buffer.alloc(stride);
  for (let y = 0; y < height && y < top + outHeight; y++) {
    const base = y * (stride + 1);
    const filter = raw[base];
    if (filter === undefined || filter > 4) return undefined;
    for (let x = 0; x < stride; x++) {
      const value = raw[base + 1 + x] as number;
      const a = x >= channels ? (row[x - channels] as number) : 0;
      const b = previous[x] as number;
      const c = x >= channels ? (previous[x - channels] as number) : 0;
      row[x] =
        (filter === 0
          ? value
          : filter === 1
            ? value + a
            : filter === 2
              ? value + b
              : filter === 3
                ? value + ((a + b) >> 1)
                : filter === 4
                  ? value + paeth(a, b, c)
                  : Number.NaN) & 0xff;
    }
    if (y >= top) {
      const at = (y - top) * (outWidth * channels + 1);
      out[at] = 0;
      row.copy(out, at + 1, left * channels, (left + outWidth) * channels);
    }
    [previous, row] = [row, previous];
  }
  const header = Buffer.from(ihdr);
  header.writeUInt32BE(outWidth, 0);
  header.writeUInt32BE(outHeight, 4);
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    ...keep,
    chunk("IDAT", deflateSync(out)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
