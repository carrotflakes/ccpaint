import type { Color, LineEnd, MarkOptions, Stamp } from './api';

/**
 * 1 つの印(線分かスタンプ)の並び。shaders/mark.wgsl の Instance と揃える。
 *   a: x, y, 半径, 道のり / b: 同じ / 色 rgb, 乱数 / cos, sin, 扁平率, 種類 / data 4 つ / 濃さ 2 つ
 */
export const FLOATS_PER_MARK = 22;

export interface Marks {
  /** 先頭から count × FLOATS_PER_MARK 個だけが有効。次に書き込むまでの間だけ使える */
  data: Float32Array<ArrayBuffer>;
  count: number;
}

/** 印を GPU に送る形で溜める。拡張が渡した値はここで確かめる */
export class MarkWriter implements Marks {
  data = new Float32Array(FLOATS_PER_MARK * 256);
  count = 0;

  reset(): this {
    this.count = 0;
    return this;
  }

  line(from: LineEnd, to: LineEnd, options: MarkOptions | undefined, base: Color, random: number): void {
    this.push(
      from.x, from.y, from.size / 2, from.distance ?? 0,
      to.x, to.y, to.size / 2, to.distance ?? 0,
      options, base, random,
      1, 0, 1, 0,
      from.opacity ?? 1, to.opacity ?? 1,
    );
  }

  stamp(stamp: Stamp, distance: number, base: Color, random: number): void {
    const { x, y, size, angle = 0, aspect = 1, opacity = 1 } = stamp;
    this.push(
      x, y, size / 2, distance,
      x, y, size / 2, distance,
      stamp, base, random,
      Math.cos(angle), Math.sin(angle), Math.min(1, Math.max(0.01, aspect)), 1,
      opacity, opacity,
    );
  }

  private push(
    ax: number, ay: number, ar: number, as: number,
    bx: number, by: number, br: number, bs: number,
    options: MarkOptions | undefined, base: Color, random: number,
    cos: number, sin: number, aspect: number, kind: number,
    opacityA: number, opacityB: number,
  ): void {
    const start = this.count * FLOATS_PER_MARK;
    if (start + FLOATS_PER_MARK > this.data.length) {
      const larger = new Float32Array(this.data.length * 2);
      larger.set(this.data);
      this.data = larger;
    }
    const color = options?.color ?? base;
    const extra = options?.data;
    const { data } = this;
    let i = start;
    data[i++] = ax; data[i++] = ay; data[i++] = Math.max(0, ar); data[i++] = as;
    data[i++] = bx; data[i++] = by; data[i++] = Math.max(0, br); data[i++] = bs;
    data[i++] = color[0]; data[i++] = color[1]; data[i++] = color[2]; data[i++] = random;
    data[i++] = cos; data[i++] = sin; data[i++] = aspect; data[i++] = kind;
    data[i++] = extra?.[0] ?? 0; data[i++] = extra?.[1] ?? 0;
    data[i++] = extra?.[2] ?? 0; data[i++] = extra?.[3] ?? 0;
    data[i++] = opacityA; data[i++] = opacityB;
    for (let j = start; j < i; j++) {
      if (!Number.isFinite(data[j])) {
        throw new Error(`${kind ? 'stamp' : 'line'} に数値でない値(NaN か無限大)が渡されました: ${FIELDS[j - start]}`);
      }
    }
    this.count++;
  }
}

const FIELDS = [
  'x', 'y', 'size', 'distance', 'x', 'y', 'size', 'distance',
  'color', 'color', 'color', 'random', 'angle', 'angle', 'aspect', '種類',
  'data', 'data', 'data', 'data', 'opacity', 'opacity',
];
