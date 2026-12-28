import { describe, expect, it } from 'vitest';
import { findRegion, GROWN, INSIDE, paintRegion, type RegionOptions } from '../src/region';
import type { Pixels } from '../src/renderer';
import { createSelection } from '../src/selection';

/** 文字で描いた絵。'#' は黒、'+' は半透明の黒、'r' は赤、'.' は透明 */
function picture(...rows: string[]): Pixels {
  const colors: Record<string, number[]> = {
    '#': [0, 0, 0, 255], '+': [0, 0, 0, 128], r: [255, 0, 0, 255], '.': [0, 0, 0, 0],
  };
  return {
    width: rows[0].length,
    height: rows.length,
    data: new Uint8Array(rows.flatMap((row) => [...row].flatMap((c) => colors[c]))),
  };
}

/** 大きな紙に、線分を太さ size の黒で描く */
function drawing(width: number, height: number, lines: [x0: number, y0: number, x1: number, y1: number][], size = 2): Pixels {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const distance = Math.min(...lines.map(([x0, y0, x1, y1]) => {
        const [dx, dy] = [x1 - x0, y1 - y0];
        const t = Math.min(1, Math.max(0, ((x + 0.5 - x0) * dx + (y + 0.5 - y0) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(x + 0.5 - x0 - dx * t, y + 0.5 - y0 - dy * t);
      }));
      data[(y * width + x) * 4 + 3] = 255 * Math.min(1, Math.max(0, size / 2 - distance + 0.5));
    }
  }
  return { width, height, data };
}

const OPTIONS: RegionOptions = { tolerance: 25, gap: 0, grow: 0, onWhite: true };
const show = (pixels: Pixels, x: number, y: number, options: Partial<RegionOptions> = {}) => {
  const { cells } = findRegion(pixels, x, y, { ...OPTIONS, ...options });
  return Array.from({ length: pixels.height }, (_, row) =>
    [...cells.subarray(row * pixels.width, (row + 1) * pixels.width)].map((c) => '.ox'[c]).join(''));
};
const area = (pixels: Pixels, x: number, y: number, options: Partial<RegionOptions> = {}) =>
  findRegion(pixels, x, y, { ...OPTIONS, ...options }).cells.reduce((sum, c) => sum + (c ? 1 : 0), 0);

describe('領域を探す', () => {
  it('線で止まり、斜めの線の角もすり抜けない', () => {
    const p = picture(
      '..#....',
      '.#.....',
      '#...#..',
      '...#...',
    );
    expect(show(p, 0, 0)).toEqual(['oo.....', 'o......', '.......', '.......']);
  });

  it('白い用紙の上では、透明と白を同じ色とみなす', () => {
    const p = picture('.+..');
    p.data.set([255, 255, 255, 255], 0);
    expect(show(p, 0, 0)).toEqual(['o...']);
    p.data.set([255, 255, 255, 255], 4);
    expect(show(p, 0, 0, { onWhite: true })).toEqual(['oooo']);
    expect(show(p, 0, 0, { onWhite: false })).toEqual(['oo..']);
  });

  it('線の下へ、いちばん濃い所まで広げる', () => {
    expect(show(picture('...+#+...'), 0, 0, { grow: 8 })).toEqual(['oooxx....']);
    expect(show(picture('...+#####+...'), 0, 0, { grow: 3 })).toEqual(['oooxxx.......']);
  });

  /** 100×100 の四角。右の辺の中央が、幅 gap だけ途切れている */
  const box = (gap: number) => drawing(200, 160, [
    [30, 30, 130, 30], [30, 130, 130, 130], [30, 30, 30, 130],
    [130, 30, 130, 80 - gap / 2 - 1], [130, 80 + gap / 2 + 1, 130, 130],
  ]);

  it('途切れを閉じる幅までなら漏れず、角の奥まで届く', () => {
    const closed = area(box(-4), 80, 80);
    expect(closed).toBeGreaterThan(98 * 98 - 60);
    for (const gap of [3, 5, 8]) {
      expect(area(box(gap), 80, 80, { gap: 0 }), `幅 ${gap} を閉じない`).toBeGreaterThan(20000);
      // 途切れの真ん中までのわずかな差しかない
      expect(Math.abs(area(box(gap), 80, 80, { gap: 8 }) - closed), `幅 ${gap} を閉じる`).toBeLessThan(30);
    }
    expect(area(box(12), 80, 80, { gap: 8 }), '設定より広い途切れ').toBeGreaterThan(20000);
    // 外側から押しても、中には入らない
    expect(area(box(8), 190, 10, { gap: 8 }) + closed).toBeLessThan(200 * 160 + 30);
  });

  it('線のすぐ脇を押しても、角を押しても同じ領域になる', () => {
    const center = area(box(6), 80, 80, { gap: 8 });
    for (const [x, y] of [[32, 80], [32, 32], [127, 126], [126, 80]]) {
      expect(area(box(6), x, y, { gap: 8 }), `${x},${y}`).toBe(center);
    }
  });

  it('閉じる幅より細い所も塗れて、途切れから漏れない', () => {
    // 幅 6 の細長い帯。右の端に 2px の途切れ
    const strip = drawing(200, 60, [
      [20, 20, 160, 20], [20, 28, 160, 28], [20, 20, 20, 28], [160, 20, 160, 22], [160, 26, 160, 28],
    ]);
    const found = area(strip, 60, 24, { gap: 12 });
    expect(found).toBeGreaterThan(136 * 5);
    expect(found).toBeLessThan(142 * 7);
  });
});

describe('領域を塗る', () => {
  const paint = (pixels: Pixels, x: number, options: Partial<RegionOptions> = {}, selection: Parameters<typeof paintRegion>[4] = null) => {
    const region = findRegion(pixels, x, 0, { ...OPTIONS, ...options });
    const { data } = paintRegion(pixels, region, [0, 0, 1], 25, selection);
    return Array.from({ length: pixels.width }, (_, i) => [...data.subarray(i * 4, i * 4 + 4)]);
  };
  const [blue, black, clear] = [[0, 0, 255, 255], [0, 0, 0, 255], [0, 0, 0, 0]];

  it('線と同じレイヤーでは、線を残して後ろに色を差し込む', () => {
    expect(paint(picture('..+#+.'), 0, { grow: 5 })).toEqual([blue, blue, [0, 0, 127, 255], black, [0, 0, 0, 128], clear]);
  });

  it('塗り直すと、線の下に広げた分も新しい色に変わる', () => {
    // 参照するのは線画、塗るのは前に赤く塗ったレイヤー
    const region = findRegion(picture('..+#+.'), 0, 0, { ...OPTIONS, grow: 5 });
    const { data } = paintRegion(picture('rrrr..'), region, [0, 0, 1], 25, null);
    expect([...data]).toEqual([blue, blue, blue, blue, clear, clear].flat());
    expect([...region.cells]).toEqual([INSIDE, INSIDE, GROWN, GROWN, 0, 0]);
  });

  it('選択範囲の外は変えず、縁では半分だけ塗る', () => {
    const selection = createSelection(4, 1, new Uint8Array([255, 128, 0, 0]));
    expect(paint(picture('....'), 0, {}, selection)).toEqual([blue, [0, 0, 128, 128], clear, clear]);
  });
});
