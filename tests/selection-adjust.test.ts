import { describe, expect, it } from 'vitest';
import { createSelection, selectAll } from '../src/selection';
import { adjuster } from '../src/selection-adjust';

const SIZE = 41;
/** 中央の、半径 r の円。縁はなめらか */
const disc = (r: number, soft = 1) => createSelection(SIZE, SIZE, Uint8Array.from({ length: SIZE * SIZE }, (_, i) => {
  const far = Math.hypot((i % SIZE) - 20, Math.floor(i / SIZE) - 20);
  return Math.round(255 * Math.min(1, Math.max(0, (r - far) / soft + 0.5)));
}))!;
const amount = (s: ReturnType<typeof disc> | null) => (s?.mask.reduce((sum, v) => sum + v, 0) ?? 0) / 255;

describe('選択範囲の調整', () => {
  it('広げても狭めても、円は円のまま', () => {
    const adjust = adjuster(disc(8), 20, 20);
    for (const grow of [-5, -1, 1, 6]) {
      const wanted = disc(8 + grow);
      const worst = adjust(grow, 0)!.mask.reduce((max, v, i) => Math.max(max, Math.abs(v - wanted.mask[i])), 0);
      expect(worst).toBeLessThan(110); // 縁の画素だけが、半画素も違わない
      expect(Math.abs(amount(adjust(grow, 0)) - amount(wanted))).toBeLessThan(amount(wanted) * 0.04 + 2);
    }
  });

  it('四角は、px 単位でちょうど動く', () => {
    const row = createSelection(9, 1, new Uint8Array([0, 0, 0, 255, 255, 255, 0, 0, 0]))!;
    const adjust = adjuster(row, 5, 5);
    expect([...adjust(2, 0)!.mask]).toEqual([0, 255, 255, 255, 255, 255, 255, 255, 0]);
    expect([...adjust(-1, 0)!.mask]).toEqual([0, 0, 0, 0, 255, 0, 0, 0, 0]);
    expect(adjust(-2, 0)).toBeNull();
    expect(adjust(0, 0)).toBe(row);
  });

  it('ぼかすと、境目の両側へその幅だけ広がる', () => {
    const half = createSelection(40, 1, Uint8Array.from({ length: 40 }, (_, x) => (x < 20 ? 255 : 0)))!;
    const { mask } = adjuster(half, 0, 10)(0, 6)!;
    expect(mask[13]).toBe(255);
    expect(mask[14]).toBeLessThan(255);
    expect(mask[25]).toBeGreaterThan(0);
    expect(mask[26]).toBe(0);
    expect(mask[19] + mask[20]).toBe(255);
    expect([...mask]).toEqual([...mask].sort((a, b) => b - a));
  });

  it('紙の端に付いた所は、狭めてもぼかしても端に付いたまま', () => {
    const adjust = adjuster(selectAll(30, 20), 10, 10);
    expect(adjust(-5, 5)!.mask.every((v) => v === 255)).toBe(true);
  });

  it('ぼけた範囲は、裾の先ではなく、半分だけ選ばれている所から広がる', () => {
    const grown = adjuster(disc(10, 12), 10, 0)(3, 0)!;
    expect(Math.abs(amount(grown) - amount(disc(13)))).toBeLessThan(60); // 半画素ほどの違い。裾の先からなら 400 を超える
  });
});
