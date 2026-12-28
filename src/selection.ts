import { invert as inverse, transformBounds, type Affine } from './affine';
import { clip, type Bounds } from './bounds';

/** 選択範囲。書き換えずに作り直す */
export interface Selection {
  readonly width: number;
  readonly height: number;
  /** 画素ごとに 0(外)〜255(中)。縁は中間の値になる */
  readonly mask: Uint8Array<ArrayBuffer>;
  /** mask が 0 でない範囲 */
  readonly bounds: Bounds;
}

export type SelectMode = 'new' | 'add' | 'subtract';

/** 何も選ばれていなければ null。選択がないときは、紙のどこにでも描ける */
export function createSelection(width: number, height: number, mask: Uint8Array<ArrayBuffer>): Selection | null {
  const bounds = findBounds(width, height, mask);
  return bounds && { width, height, mask, bounds };
}

export function combine(
  current: Selection | null,
  added: Selection | null,
  mode: SelectMode,
): Selection | null {
  if (mode === 'new' || !current) return mode === 'subtract' ? null : added;
  if (!added) return current;
  const mask = current.mask.slice();
  forEachRow(added.width, added.bounds, (from, to) => {
    for (let i = from; i < to; i++) {
      mask[i] = mode === 'add' ? Math.max(mask[i], added.mask[i]) : Math.min(mask[i], 255 - added.mask[i]);
    }
  });
  return createSelection(current.width, current.height, mask);
}

export function selectAll(width: number, height: number): Selection {
  return {
    width,
    height,
    mask: new Uint8Array(width * height).fill(255),
    bounds: { left: 0, top: 0, right: width, bottom: height },
  };
}

export function invert({ width, height, mask }: Selection): Selection | null {
  return createSelection(width, height, mask.map((v) => 255 - v));
}

/** 画素単位でずらす。紙からはみ出した部分は失われる */
export function shift({ width, height, mask, bounds }: Selection, dx: number, dy: number): Selection | null {
  const out = new Uint8Array(width * height);
  const left = Math.max(bounds.left, -dx);
  const right = Math.min(bounds.right, width - dx);
  if (left < right) {
    for (let y = Math.max(bounds.top, -dy); y < Math.min(bounds.bottom, height - dy); y++) {
      out.set(mask.subarray(y * width + left, y * width + right), (y + dy) * width + left + dx);
    }
  }
  return createSelection(width, height, out);
}

/** 拡大や回転をする。紙からはみ出した部分は失われる */
export function transform({ width, height, mask, bounds }: Selection, matrix: Affine): Selection | null {
  const { left, top, right, bottom } = bounds;
  const moved = transformBounds(matrix, bounds);
  const area = clip(
    { left: moved.left - 1, top: moved.top - 1, right: moved.right + 1, bottom: moved.bottom + 1 }, width, height,
  );
  if (!area) return null;
  const back = inverse(matrix);
  const at = (x: number, y: number) => (x < left || y < top || x >= right || y >= bottom ? 0 : mask[y * width + x]);
  const out = new Uint8Array(width * height);
  for (let y = area.top; y < area.bottom; y++) {
    for (let x = area.left; x < area.right; x++) {
      const sx = back.a * (x + 0.5) + back.c * (y + 0.5) + back.e - 0.5;
      const sy = back.b * (x + 0.5) + back.d * (y + 0.5) + back.f - 0.5;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      if (x0 < left - 1 || y0 < top - 1 || x0 >= right || y0 >= bottom) continue;
      const fx = sx - x0;
      const fy = sy - y0;
      out[y * width + x] = Math.round(
        (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy)
        + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy,
      );
    }
  }
  return createSelection(width, height, out);
}

/** 範囲の各行について、mask の添字の始まりと終わりを渡す */
export function forEachRow(width: number, { left, top, right, bottom }: Bounds, visit: (from: number, to: number) => void): void {
  for (let y = top; y < bottom; y++) visit(y * width + left, y * width + right);
}

function findBounds(width: number, height: number, mask: Uint8Array): Bounds | null {
  let left = width, right = 0, top = -1, bottom = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let first = 0;
    while (first < width && mask[row + first] === 0) first++;
    if (first === width) continue;
    let last = width;
    while (mask[row + last - 1] === 0) last--;
    if (top < 0) top = y;
    bottom = y + 1;
    left = Math.min(left, first);
    right = Math.max(right, last);
  }
  return top < 0 ? null : { left, top, right, bottom };
}
