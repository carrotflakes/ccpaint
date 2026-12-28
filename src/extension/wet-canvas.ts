import type { Pixels } from '../renderer';
import type { Color, Sampled } from './api';

/** 太さのおよそ何分の 1 を 1 マスにするか。平均した色を拾うだけなので粗くてよい */
const CELLS_PER_SIZE = 10;

export function wetScale(size: number): number {
  return Math.min(16, Math.max(2, Math.round(size / CELLS_PER_SIZE)));
}

/**
 * ブラシの下の色を調べるための、粗く縮めたレイヤー。
 *
 * GPU から毎回読み出すと間に合わないので、描き始めに縮小した画素を受け取り、その後の線は
 * ここにも同じように塗っていく。1 本の線で往復しても、自分が塗った色を拾える。
 */
export class WetCanvas {
  /** RGBA、アルファ乗算済み、0〜1 */
  private readonly cells: Float32Array;
  private readonly width: number;
  private readonly height: number;
  /** 仮に塗っている間の、[添字, 元の 4 成分] の並び */
  private journal: number[] | null = null;

  constructor({ width, height, data }: Pixels, private readonly scale: number, private readonly erase = false) {
    this.width = width;
    this.height = height;
    // Float32Array.from に関数を渡すと、描き始めが引っかかるほど遅い
    this.cells = new Float32Array(data.length);
    for (let i = 0; i < data.length; i++) this.cells[i] = data[i] / 255;
  }

  /** ここから rollback までに塗ったものは、なかったことにできる */
  begin(): void {
    this.journal = [];
  }

  rollback(): void {
    const { journal, cells } = this;
    if (!journal) return;
    for (let j = journal.length - 5; j >= 0; j -= 5) {
      for (let c = 0; c < 4; c++) cells[journal[j] + c] = journal[j + 1 + c];
    }
    this.journal = null;
  }

  /** 円の中の平均の色と濃さ */
  sample(x: number, y: number, size: number): Sampled {
    const { cells } = this;
    let r = 0, g = 0, b = 0, a = 0, total = 0;
    // 1 マスより小さい円でも、近くのマスをなめらかに混ぜて拾う
    this.visit(x, y, x, y, Math.max(size / 2 / this.scale, 0.75), (i, weight) => {
      r += cells[i] * weight;
      g += cells[i + 1] * weight;
      b += cells[i + 2] * weight;
      a += cells[i + 3] * weight;
      total += weight;
    });
    if (a <= 1e-6) return { color: [0, 0, 0], alpha: 0 };
    return { color: [r / a, g / a, b / a], alpha: a / total };
  }

  /** 線分かスタンプを塗る。形は円で近似する */
  paint(
    ax: number, ay: number, sizeA: number, opacityA: number,
    bx: number, by: number, sizeB: number, opacityB: number,
    color: Color,
  ): void {
    const { cells, journal } = this;
    const radius = Math.max(sizeA, sizeB) / 2 / this.scale;
    // 1 マスに満たない太さは、その分だけ薄く塗る
    const opacity = Math.min(1, Math.max(0, (opacityA + opacityB) / 2)) * Math.min(1, radius * 2);
    if (opacity === 0) return;
    this.visit(ax, ay, bx, by, Math.max(radius, 0.5), (i, weight) => {
      const cover = weight * opacity;
      journal?.push(i, cells[i], cells[i + 1], cells[i + 2], cells[i + 3]);
      for (let c = 0; c < 4; c++) {
        const ink = this.erase ? 0 : c < 3 ? color[c] : 1;
        cells[i + c] += (ink - cells[i + c]) * cover;
      }
    });
  }

  /** a から b への線分から radius マス以内の、マスの添字と重み */
  private visit(ax: number, ay: number, bx: number, by: number, radius: number, action: (i: number, weight: number) => void): void {
    // マスの中心が整数になる座標に直す
    const x0 = ax / this.scale - 0.5;
    const y0 = ay / this.scale - 0.5;
    const dx = (bx - ax) / this.scale;
    const dy = (by - ay) / this.scale;
    const length2 = dx * dx + dy * dy;
    const reach = radius + 0.5;
    const bottom = Math.min(this.height - 1, Math.floor(Math.max(y0, y0 + dy) + reach));
    const right = Math.min(this.width - 1, Math.floor(Math.max(x0, x0 + dx) + reach));
    const left = Math.max(0, Math.ceil(Math.min(x0, x0 + dx) - reach));
    for (let y = Math.max(0, Math.ceil(Math.min(y0, y0 + dy) - reach)); y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const t = length2 > 0 ? Math.min(1, Math.max(0, ((x - x0) * dx + (y - y0) * dy) / length2)) : 0;
        const weight = Math.min(1, reach - Math.hypot(x - x0 - dx * t, y - y0 - dy * t));
        if (weight > 0) action((y * this.width + x) * 4, weight);
      }
    }
  }
}
