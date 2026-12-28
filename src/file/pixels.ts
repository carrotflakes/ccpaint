import type { Pixels } from '../renderer';

/** アルファ乗算済みの画素を PNG 用に戻す。paper なら白い紙の上に重ねる */
export function toStraight({ data }: Pixels, paper: boolean): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (paper) {
      out[i] = data[i] + 255 - a;
      out[i + 1] = data[i + 1] + 255 - a;
      out[i + 2] = data[i + 2] + 255 - a;
      out[i + 3] = 255;
    } else if (a > 0) {
      out[i] = Math.min(255, Math.round((data[i] * 255) / a));
      out[i + 1] = Math.min(255, Math.round((data[i + 1] * 255) / a));
      out[i + 2] = Math.min(255, Math.round((data[i + 2] * 255) / a));
      out[i + 3] = a;
    }
  }
  return out;
}

/** 何か描かれている範囲だけを切り出す。空なら 1×1 の透明 */
export function trim(pixels: Pixels): { x: number; y: number; pixels: Pixels } {
  const { width, height, data } = pixels;
  const words = new Uint32Array(data.buffer);
  let left = width, right = -1, top = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let first = 0;
    while (first < width && words[row + first] === 0) first++;
    if (first === width) continue;
    let last = width - 1;
    while (words[row + last] === 0) last--;
    if (top < 0) top = y;
    bottom = y;
    left = Math.min(left, first);
    right = Math.max(right, last);
  }
  if (top < 0) return { x: 0, y: 0, pixels: { width: 1, height: 1, data: new Uint8Array(4) } };

  const w = right - left + 1;
  const h = bottom - top + 1;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((top + y) * width + left) * 4;
    out.set(data.subarray(from, from + w * 4), y * w * 4);
  }
  return { x: left, y: top, pixels: { width: w, height: h, data: out } };
}
