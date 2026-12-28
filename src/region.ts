/**
 * 塗りつぶしと自動選択のための、似た色でつながった領域を探す計算。GPU にも DOM にも依存しない。
 */
import type { Bounds } from './bounds';
import type { Pixels } from './renderer';
import type { Color } from './extension/api';
import { forEachRow, type Selection } from './selection';

export interface RegionOptions {
  /** 同じ色とみなす、押した所の色との差(0〜255) */
  tolerance: number;
  /** これ以下の幅の、線の途切れからは漏れない(px) */
  gap: number;
  /** 見つけた領域を、囲んでいる線の下へ広げる量(px) */
  grow: number;
  /** 透明な所を白とみなす */
  onWhite: boolean;
}

const WALL = 0;
/** 見つけた領域 */
export const INSIDE = 1;
/** 線の下へ広げた部分 */
export const GROWN = 2;
/** 色は合うが、まだどの領域か決まっていない */
const OPEN = 3;
/** 隙間より広い所。領域の芯になる */
const CORE = 4;

export interface Region {
  /** 押した所の、画素の添字 */
  seed: number;
  /** INSIDE か GROWN。それ以外は 0 */
  cells: Uint8Array<ArrayBuffer>;
  bounds: Bounds;
}

export function findRegion(pixels: Pixels, x: number, y: number, options: RegionOptions): Region {
  const { width, height } = pixels;
  const grid = createGrid(pixels, x, y, options);
  // 途切れで分けた領域も、分けずに探した領域の中に収まる。以後はその範囲だけを調べればよい
  const area = flood(grid, grid.seed, OPEN, INSIDE);
  if (options.gap > 0) splitAtGaps(grid, area, options.gap);
  grow(grid, area, options.grow);

  const cells = new Uint8Array(width * height);
  const reach = {
    left: Math.max(1, area.left - options.grow),
    top: Math.max(1, area.top - options.grow),
    right: Math.min(width + 1, area.right + options.grow),
    bottom: Math.min(height + 1, area.bottom + options.grow),
  };
  let left = width, top = height, right = 0, bottom = 0;
  for (let row = reach.top - 1; row < reach.bottom - 1; row++) {
    const from = (row + 1) * grid.stride + 1;
    for (let column = reach.left - 1; column < reach.right - 1; column++) {
      const cell = grid.cells[from + column];
      if (cell !== INSIDE && cell !== GROWN) continue;
      cells[row * width + column] = cell;
      if (column < left) left = column;
      if (column >= right) right = column + 1;
      if (row < top) top = row;
      bottom = row + 1;
    }
  }
  return { seed: y * width + x, cells, bounds: { left, top, right, bottom } };
}

/**
 * 領域を塗ったレイヤーの画素を返す。
 *
 * 線の下へ広げた部分では、元と同じ色(ふつうは透明)の所だけを塗り替え、線が描かれている所には
 * 後ろから色を差し込む。線と同じレイヤーに塗っても、線が痩せず、縁に白いすき間も残らない。
 */
export function paintRegion(
  layer: Pixels,
  { seed, cells, bounds }: Region,
  color: Color,
  tolerance: number,
  selection: Selection | null,
  /** 透明な所を保護し、濃さを変えずに色だけを塗り替える */
  locked = false,
): Pixels {
  const { width, height } = layer;
  const data = layer.data.slice();
  const [r, g, b] = color.map((v) => v * 255);
  const s = seed * 4;
  const similar = (i: number) => {
    for (let c = 0; c < 4; c++) if (Math.abs(layer.data[i + c] - layer.data[s + c]) > tolerance) return false;
    return true;
  };
  for (let y = bounds.top; y < bounds.bottom; y++) {
    for (let cell = y * width + bounds.left, end = y * width + bounds.right; cell < end; cell++) {
      if (cells[cell] === 0) continue;
      const cover = selection ? selection.mask[cell] / 255 : 1;
      if (cover === 0) continue;
      const i = cell * 4;
      const behind = !locked && cells[cell] === GROWN && !similar(i);
      const dense = data[i + 3] / 255;
      const added = behind ? cover * (1 - dense) : locked ? cover * dense : cover;
      const kept = behind ? 1 : 1 - cover;
      data[i] = Math.round(r * added + data[i] * kept);
      data[i + 1] = Math.round(g * added + data[i + 1] * kept);
      data[i + 2] = Math.round(b * added + data[i + 2] * kept);
      data[i + 3] = Math.round(255 * added + data[i + 3] * kept);
    }
  }
  return { width, height, data };
}

/** 計算に使う格子。周りに 1 画素の線を足してあるので、隣を見るときに端かどうかを調べなくてよい */
interface Grid {
  stride: number;
  /** 押した所の添字 */
  seed: number;
  cells: Uint8Array;
  /** 画素ごとの、押した所の色との差。いちばん違う成分で測る */
  difference: Uint8Array;
  /** 上下左右、続けて斜めの隣までの添字の差 */
  neighbors: readonly number[];
}

function createGrid({ data, width, height }: Pixels, x: number, y: number, { tolerance, onWhite }: RegionOptions): Grid {
  const stride = width + 2;
  const cells = new Uint8Array(stride * (height + 2));
  const difference = new Uint8Array(cells.length);
  const words = new Uint32Array(data.buffer, data.byteOffset, width * height);
  const start = y * width + x;
  const same = words[start];
  const white = (i: number) => (onWhite ? 255 - data[i * 4 + 3] : 0);
  const r = data[start * 4] + white(start);
  const g = data[start * 4 + 1] + white(start);
  const b = data[start * 4 + 2] + white(start);
  const a = data[start * 4 + 3];
  for (let row = 0, i = 0; row < height; row++) {
    for (let p = (row + 1) * stride + 1, end = p + width; p < end; p++, i++) {
      if (words[i] === same) {
        cells[p] = OPEN;
        continue;
      }
      const j = i * 4;
      const w = white(i);
      const worst = Math.max(
        Math.abs(data[j] + w - r),
        Math.abs(data[j + 1] + w - g),
        Math.abs(data[j + 2] + w - b),
        onWhite ? 0 : Math.abs(data[j + 3] - a),
      );
      difference[p] = worst;
      if (worst <= tolerance) cells[p] = OPEN;
    }
  }
  return {
    stride,
    seed: (y + 1) * stride + x + 1,
    cells,
    difference,
    neighbors: [-1, 1, -stride, stride, -stride - 1, -stride + 1, stride - 1, stride + 1],
  };
}

/** start とつながっている from の画素を to に変え、その範囲(格子の座標)を返す */
function flood({ cells, stride }: Grid, start: number, from: number, to: number): Bounds {
  // Infinity から始めると座標が小数として扱われ、これを使う繰り返しが何倍も遅くなる
  const area = { left: stride, top: cells.length, right: 0, bottom: 0 };
  const stack = [start];
  while (stack.length > 0) {
    let left = stack.pop()!;
    if (cells[left] !== from) continue;
    let right = left;
    while (cells[left - 1] === from) left--;
    while (cells[right + 1] === from) right++;
    cells.fill(to, left, right + 1);
    const row = Math.floor(left / stride);
    area.left = Math.min(area.left, left - row * stride);
    area.right = Math.max(area.right, right - row * stride + 1);
    area.top = Math.min(area.top, row);
    area.bottom = Math.max(area.bottom, row + 1);
    for (let side = -stride; side <= stride; side += 2 * stride) {
      for (let j = left + side, end = right + side; j <= end; j++) {
        // ひと続きの所は、先頭だけを調べれば足りる
        if (cells[j] === from && (j === left + side || cells[j - 1] !== from)) stack.push(j);
      }
    }
  }
  return area;
}

/**
 * 線の途切れから漏れないように領域を決める。
 *
 * 途切れより広い所だけを芯とし、押した所の芯と、ほかの芯から同時に陣地を広げる。途切れでは
 * 両側からの陣地がぶつかって止まり、角の奥のような細い所は、つながっている芯のものになる。
 */
function splitAtGaps(grid: Grid, area: Bounds, gap: number): void {
  const { cells, stride, seed } = grid;
  const distance = distanceToWall(grid, area);
  // 幅 gap の途切れの中央は、両側の線から (gap + 1) / 2 離れている
  const wanted = Math.ceil((UNIT * (gap + 1)) / 2);
  const center = climb(grid, distance, seed, wanted);
  // 途切れより細い所を押したら、その細さに合わせて芯を細くする
  const level = distance[center] > wanted ? wanted : Math.floor(distance[center] * 0.8);
  forEachRow(stride, area, (from, to) => {
    for (let i = from; i < to; i++) if (cells[i] === INSIDE) cells[i] = distance[i] > level ? CORE : OPEN;
  });
  flood(grid, center, CORE, INSIDE);

  let frontier: number[] = [];
  forEachRow(stride, area, (from, to) => {
    for (let i = from; i < to; i++) {
      if ((cells[i] === INSIDE || cells[i] === CORE)
        && (cells[i - 1] === OPEN || cells[i + 1] === OPEN || cells[i - stride] === OPEN || cells[i + stride] === OPEN)) {
        frontier.push(i);
      }
    }
  });
  while (frontier.length > 0) frontier = spread(grid, frontier, 4, (_, to) => cells[to] === OPEN);
}

/** 隣の画素までの距離。斜めは 4 とすると、整数のまま √2 倍に近くなる */
const UNIT = 3;

/** INSIDE の画素ごとの、いちばん近い線までの距離(UNIT 倍)。紙の外も線とみなす */
function distanceToWall({ cells, stride }: Grid, area: Bounds): Uint16Array {
  const out = new Uint16Array(cells.length);
  forEachRow(stride, area, (from, to) => {
    for (let i = from; i < to; i++) {
      if (cells[i] !== INSIDE) continue;
      out[i] = Math.min(
        Math.min(out[i - 1], out[i - stride]) + UNIT,
        Math.min(out[i - stride - 1], out[i - stride + 1]) + 4,
      );
    }
  });
  for (let row = area.bottom - 1; row >= area.top; row--) {
    for (let i = row * stride + area.right - 1; i >= row * stride + area.left; i--) {
      if (cells[i] !== INSIDE) continue;
      out[i] = Math.min(
        out[i],
        Math.min(out[i + 1], out[i + stride]) + UNIT,
        Math.min(out[i + stride + 1], out[i + stride - 1]) + 4,
      );
    }
  }
  return out;
}

/** start から広いほうへたどり、enough より広い所か、くびれを通らずに行ける最も広い所を返す */
function climb({ neighbors }: Grid, distance: Uint16Array, start: number, enough: number): number {
  const seen = new Set([start]);
  /** 広さごとの、これから調べる画素 */
  const waiting: number[][] = [];
  const push = (i: number) => (waiting[Math.min(distance[i], enough + 1)] ??= []).push(i);
  push(start);
  let best = start;
  while (waiting.length > 0) {
    const i = waiting[waiting.length - 1]?.pop();
    if (i === undefined) {
      waiting.pop();
      continue;
    }
    if (distance[i] > enough) return i;
    if (distance[i] < distance[best] * 0.7) break;
    if (distance[i] > distance[best]) best = i;
    for (const side of neighbors) {
      if (distance[i + side] === 0 || seen.has(i + side)) continue;
      seen.add(i + side);
      push(i + side);
    }
  }
  return best;
}

/** 囲んでいる線の、いちばん濃い所まで広げる。向こう側へは越えない */
function grow(grid: Grid, area: Bounds, steps: number): void {
  const { cells, stride, difference } = grid;
  if (steps === 0) return;
  let frontier: number[] = [];
  forEachRow(stride, area, (from, to) => {
    for (let i = from; i < to; i++) {
      if (cells[i] === INSIDE
        && (cells[i - 1] === WALL || cells[i + 1] === WALL || cells[i - stride] === WALL || cells[i + stride] === WALL)) {
        frontier.push(i);
      }
    }
  });
  // 紙の外に足した線は、差が 0 なので選ばれない
  const uphill = (from: number, to: number) =>
    // わずかなむらでは止まらないよう、少しだけ薄くなるのは許す
    cells[to] === WALL && difference[to] > 0 && difference[to] + 8 >= difference[from];
  for (let step = 1; step <= steps; step++) {
    // 斜めにも進む回を交互に挟むと、広がりが円に近くなる
    frontier = spread(grid, frontier, step % 2 === 0 ? 8 : 4, uphill, GROWN);
  }
}

/** frontier の隣(4 か 8 方向)のうち、accept が認める所を塗って返す。value を省くと隣と同じ値にする */
function spread(
  { cells, neighbors }: Grid,
  frontier: readonly number[],
  directions: 4 | 8,
  accept: (from: number, to: number) => boolean,
  value?: number,
): number[] {
  const next: number[] = [];
  for (const from of frontier) {
    for (let k = 0; k < directions; k++) {
      const to = from + neighbors[k];
      if (!accept(from, to)) continue;
      cells[to] = value ?? cells[from];
      next.push(to);
    }
  }
  return next;
}
