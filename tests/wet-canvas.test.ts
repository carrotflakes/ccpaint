import { describe, expect, it } from 'vitest';
import type { Brush } from '../src/extension/api';
import { WetCanvas } from '../src/extension/wet-canvas';
import mix from '../extensions/brushes/mix';
import { drawAtOnce, setup, WAVE } from './helpers';

/** 100×100px を 5px のマスに縮めた、何も塗られていない紙 */
const blank = () => new WetCanvas({ width: 20, height: 20, data: new Uint8Array(20 * 20 * 4) }, 5);
const dab = (canvas: WetCanvas, x: number, color: [number, number, number], opacity = 1) =>
  canvas.paint(x, 50, 40, opacity, x, 50, 40, opacity, color);

describe('ブラシの下の色', () => {
  it('塗った色を、薄さも含めて拾う', () => {
    const canvas = blank();
    expect(canvas.sample(50, 50, 20).alpha).toBe(0);
    dab(canvas, 50, [1, 0.5, 0], 0.5);
    const { color, alpha } = canvas.sample(50, 50, 20);
    expect(alpha).toBeCloseTo(0.5);
    color.forEach((v, i) => expect(v).toBeCloseTo([1, 0.5, 0][i]));
    dab(canvas, 50, [0, 0, 1]);
    expect(canvas.sample(50, 50, 20).color[2]).toBeCloseTo(1);
  });

  it('塗り残しがあっても、色は塗られた所だけの平均になる', () => {
    const canvas = blank();
    dab(canvas, 30, [0, 1, 0]);
    const { color, alpha } = canvas.sample(50, 50, 40);
    expect(alpha).toBeGreaterThan(0.2);
    expect(alpha).toBeLessThan(0.8);
    expect(color[1]).toBeCloseTo(1);
  });

  it('仮に塗った分は、なかったことにできる', () => {
    const canvas = blank();
    dab(canvas, 50, [1, 0, 0], 0.7);
    const before = canvas.sample(55, 50, 30);
    canvas.begin();
    for (let x = 0; x < 100; x += 3) dab(canvas, x, [0, 0, 1], 0.4);
    expect(canvas.sample(55, 50, 30)).not.toEqual(before);
    canvas.rollback();
    expect(canvas.sample(55, 50, 30)).toEqual(before);
  });

  it('紙の外でも、極端に小さくても壊れない', () => {
    const canvas = blank();
    dab(canvas, -500, [1, 0, 0]);
    expect(canvas.sample(-500, 50, 40).alpha).toBe(0);
    dab(canvas, 50, [1, 0, 0]);
    expect(canvas.sample(50, 50, 0).alpha).toBeGreaterThan(0.9);
  });

  it('sampling: true がないブラシでは、理由の分かる例外になる', () => {
    const brush: Brush = { name: 't', step: ({ sample, point }) => void sample(point) };
    expect(() => drawAtOnce(brush, WAVE)).toThrow('sampling: true');
  });
});

describe('混色ブラシ', () => {
  /** 印の [x, 赤, 青, 濃さ]。紙は左半分だけ赤い。描画色は青 */
  const draw = (params: Record<string, number>) => {
    const brush = mix as unknown as Brush;
    const config = setup(brush);
    const marks = drawAtOnce(brush, WAVE, { ...config, color: [0, 0, 1], params: { ...config.params, ...params } });
    return Array.from({ length: marks.length / 22 }, (_, i) => {
      const at = (j: number) => marks[i * 22 + j];
      return { x: at(0), red: at(8), blue: at(10), opacity: at(20) };
    });
  };

  it('塗られた所では混ざり、何もない所では絵の具の色に戻っていく', () => {
    const marks = draw({ paint: 35, stretch: 30 });
    const red = marks.filter((m) => m.x > 200 && m.x < 400);
    expect(Math.min(...red.map((m) => m.red))).toBeGreaterThan(0.4);
    expect(Math.min(...red.map((m) => m.blue))).toBeGreaterThan(0.3);
    expect(marks.at(-1)!.blue).toBeGreaterThan(0.95);
  });

  it('絵の具が 0 なら拾った色だけを引きずり、やがてかすれる', () => {
    const marks = draw({ paint: 0, stretch: 50 });
    expect(Math.max(...marks.map((m) => m.blue))).toBeLessThan(1e-3);
    const near = marks.find((m) => m.x > 520)!;
    expect(near.red).toBeGreaterThan(0.99);
    expect(near.opacity).toBeGreaterThan(0.05);
    expect(marks.at(-1)!.opacity).toBeLessThan(near.opacity * 0.2);
  });

  it('絵の具が 100 なら混ざらない', () => {
    expect(Math.max(...draw({ paint: 100 }).map((m) => m.red))).toBeLessThan(1e-3);
  });
});
