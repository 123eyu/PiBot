import { nativeImage } from "electron";

const glyphs: Readonly<Record<string, readonly string[]>> = {
  "0": ["111", "101", "101", "101", "111"],
  "1": ["010", "110", "010", "010", "111"],
  "2": ["111", "001", "111", "100", "111"],
  "3": ["111", "001", "111", "001", "111"],
  "4": ["101", "101", "111", "001", "001"],
  "5": ["111", "100", "111", "001", "111"],
  "6": ["111", "100", "111", "101", "111"],
  "7": ["111", "001", "010", "010", "010"],
  "8": ["111", "101", "111", "101", "111"],
  "9": ["111", "101", "111", "001", "111"],
  "+": ["000", "010", "111", "010", "000"],
};

export function taskbarCount(count: number) {
  if (count === 0) return null;
  const dimension = 16;
  const pixels = Buffer.alloc(dimension * dimension * 4);
  for (let y = 0; y < dimension; y++) {
    for (let x = 0; x < dimension; x++) {
      if ((x - 7.5) ** 2 + (y - 7.5) ** 2 <= 64)
        pixels.writeUInt32LE(0xff22355a, (y * dimension + x) * 4);
    }
  }
  const label = count > 99 ? "99+" : String(count);
  const scale = label.length === 1 ? 2 : 1;
  const left = Math.floor((dimension - (label.length * 4 - 1) * scale) / 2);
  const top = Math.floor((dimension - 5 * scale) / 2);
  for (const [index, symbol] of [...label].entries()) {
    glyphs[symbol]?.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (row[x] !== "1") continue;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const px = left + (index * 4 + x) * scale + dx;
            const py = top + y * scale + dy;
            pixels.writeUInt32LE(0xffffffff, (py * dimension + px) * 4);
          }
        }
      }
    });
  }
  return nativeImage.createFromBitmap(pixels, { width: dimension, height: dimension });
}
