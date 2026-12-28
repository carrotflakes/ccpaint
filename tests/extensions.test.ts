// extensions/ にある拡張すべてに共通する決まりを確かめる。新しいファイルも自動で対象になる。
import { describe, expect, it } from 'vitest';
import type { Brush, Filter } from '../src/extension/api';
import { drawAtOnce, drawLive, WAVE, worstDifference } from './helpers';

const load = <T>(modules: Record<string, { default: T }>) =>
  Object.entries(modules).map(([path, module]) => [path.split('/').at(-1)!, module.default] as const);

const brushes = load<Brush>(import.meta.glob('../extensions/brushes/*.ts', { eager: true }));
const filters = load<Filter>(import.meta.glob('../extensions/filters/*.ts', { eager: true }));

describe.each(brushes)('ブラシ %s', (_, brush) => {
  it('線を描ける', () => {
    expect(brush.name).toBeTruthy();
    expect(drawAtOnce(brush, WAVE).length).toBeGreaterThan(0);
  });

  it('点を打っても、マウスの単純な線でも壊れない', () => {
    drawAtOnce(brush, WAVE.slice(0, 1));
    drawAtOnce(brush, WAVE.map((s) => ({ ...s, pressure: 0.5, tiltX: 0, tiltY: 0 })));
  });

  // 失敗するときは、step の外の変数を書き換えているか、Math.random や時計を使っていることが多い
  it('描いている途中の見た目と、描き終えた線が一致する', () => {
    const live = drawLive(brush, WAVE).marks;
    const expected = drawAtOnce(brush, WAVE);
    expect(live).toHaveLength(expected.length);
    expect(worstDifference(live, expected)).toBeLessThan(1e-2);
  });
});

describe.each(filters)('フィルタ %s', (_, filter) => {
  it('必要な項目が揃っている', () => {
    expect(filter.name).toBeTruthy();
    expect(filter.shader).toContain('fn render(');
  });
});
