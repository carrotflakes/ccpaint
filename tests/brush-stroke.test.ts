import { describe, expect, it } from 'vitest';
import { defineBrush, hsv, slider, toHsv, type Brush } from '../src/extension/api';
import { FLOATS_PER_MARK } from '../src/extension/marks';
import { paramValues } from '../src/settings';
import { drawAtOnce, drawLive, setup, WAVE, worstDifference } from './helpers';

describe('BrushStroke', () => {
  it('spacing を指定すると、道のりに沿って等間隔に step が呼ばれる', () => {
    const distances: number[] = [];
    drawAtOnce(defineBrush({ name: 't', spacing: 7, step: ({ point }) => void distances.push(point.distance) }), WAVE);
    expect(distances.length).toBeGreaterThan(100);
    distances.forEach((d, i) => expect(d).toBeCloseTo(i * 7, 6));
  });

  it('状態と乱数を使うブラシでも、描きながらでも一度にでも同じ結果になる', () => {
    const brush = defineBrush({
      name: 't',
      spacing: ({ point }) => 1 + point.size,
      state: ({ random }) => ({ walk: [random()], count: 0 }),
      step({ state, random, point, stamp }) {
        state.count++;
        state.walk[0] += random() - 0.5;
        stamp({ x: point.x, y: point.y + state.walk[0], size: 5 + random(), data: [state.count] });
      },
    }) as unknown as Brush;
    const { early, marks } = drawLive(brush, WAVE);
    const expected = drawAtOnce(brush, WAVE);
    expect(early).toBeGreaterThan(expected.length / 2);
    expect(marks).toHaveLength(expected.length);
    expect(worstDifference(marks, expected)).toBeLessThan(1e-3);
  });

  it('乱数は種で決まる', () => {
    const brush = defineBrush({ name: 't', step: ({ random, point, stamp }) => stamp({ ...point, size: random() }) });
    const draw = (seed: number) => drawAtOnce(brush as Brush, WAVE, setup(brush as Brush, { seed }));
    expect(draw(1)).toEqual(draw(1));
    expect(draw(1)).not.toEqual(draw(2));
  });

  it('色・濃さ・追加の値を渡せる', () => {
    const brush = defineBrush({
      name: 't',
      step: ({ point, stamp }) => stamp({ ...point, size: 8, angle: Math.PI / 2, aspect: 0.5, opacity: 0.25, color: [0, 1, 0], data: [7, 8] }),
    });
    const mark = drawAtOnce(brush as Brush, WAVE.slice(0, 1));
    expect(mark).toHaveLength(FLOATS_PER_MARK);
    expect(mark[2]).toBe(4);
    expect(mark.slice(8, 11)).toEqual([0, 1, 0]);
    expect(mark[13]).toBeCloseTo(1);
    expect(mark.slice(14)).toEqual([0.5, 1, 7, 8, 0, 0, 0.25, 0.25]);
  });

  it('間違ったコードは、理由の分かる例外になる', () => {
    const run = (step: Brush['step'], more: Partial<Brush> = {}) => () => drawAtOnce({ name: 't', step, ...more }, WAVE);
    expect(run(({ stamp, point }) => stamp({ ...point, size: NaN }))).toThrow(/stamp.*size/);
    expect(run(({ line, point }) => line(point, { ...point, x: Infinity }))).toThrow(/line.*x/);
    expect(run(({ stamp, point }) => { for (;;) stamp({ ...point }); })).toThrow('2000');
    expect(run(() => {}, { spacing: () => NaN })).toThrow('spacing');
  });

  it('間隔が 0 でも止まらない', () => {
    let count = 0;
    drawAtOnce(defineBrush({ name: 't', spacing: 0, step: () => void count++ }), WAVE.slice(0, 20));
    expect(count).toBeGreaterThan(100);
    expect(count).toBeLessThan(1000);
  });
});

describe('拡張の設定項目', () => {
  it('保存した値が今の定義に合わなければ、範囲に収めるか初期値に戻す', () => {
    const params = { a: slider('A', 0, 10, 3), b: slider('B', 0, 1, 0.5) };
    expect(params.a.step).toBe(1);
    expect(params.b.step).toBe(0.01);
    expect(paramValues(params, { a: 99, b: true, gone: 1 })).toEqual({ a: 10, b: 0.5 });
  });

  it('hsv と toHsv が互いに逆になる', () => {
    expect(hsv(0, 1, 1)).toEqual([1, 0, 0]);
    expect(hsv(1 / 3, 1, 1).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 1, 0]);
    for (const [h, s, v] of [[0.1, 0.5, 0.8], [0.45, 1, 0.3], [0.7, 0.2, 1], [0.95, 0.9, 0.6]]) {
      const back = toHsv(hsv(h, s, v));
      expect(back[0]).toBeCloseTo(h);
      expect(back[1]).toBeCloseTo(s);
      expect(back[2]).toBeCloseTo(v);
    }
  });
});
