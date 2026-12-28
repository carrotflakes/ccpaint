import { describe, expect, it } from 'vitest';
import { apply, equal, IDENTITY, invert, isShift, multiply, rotateAbout, scaleAbout, translate } from '../src/affine';
import { createSelection, shift, transform } from '../src/selection';

const matrix = multiply(rotateAbout({ x: 30, y: 20 }, 0.7), scaleAbout({ x: 5, y: 8 }, 2, -0.5));

describe('変換', () => {
  it('続けて行うと、順に行ったのと同じになる', () => {
    const p = { x: 12, y: 34 };
    const step = apply(rotateAbout({ x: 30, y: 20 }, 0.7), apply(scaleAbout({ x: 5, y: 8 }, 2, -0.5), p));
    expect(apply(matrix, p).x).toBeCloseTo(step.x);
    expect(apply(matrix, p).y).toBeCloseTo(step.y);
  });

  it('中心は動かず、逆変換で元に戻る', () => {
    const center = apply(rotateAbout({ x: 30, y: 20 }, 1), { x: 30, y: 20 });
    expect(center.x).toBeCloseTo(30);
    expect(center.y).toBeCloseTo(20);
    expect(equal(multiply(matrix, invert(matrix)), IDENTITY)).toBe(true);
  });

  it('整数だけの移動を見分ける', () => {
    expect(isShift(translate(3, -4))).toBe(true);
    expect(isShift(translate(0.5, 0))).toBe(false);
    expect(isShift(matrix)).toBe(false);
  });
});

describe('選択範囲の変形', () => {
  const [width, height] = [40, 30];
  const mask = new Uint8Array(width * height);
  for (let y = 5; y < 15; y++) mask.fill(255, y * width + 10, y * width + 20);
  const selection = createSelection(width, height, mask)!;

  it('整数の移動は、画素をずらすのと同じ', () => {
    expect(transform(selection, translate(7, -3))).toEqual(shift(selection, 7, -3));
  });

  it('拡大と 90 度の回転で、狙った範囲になる', () => {
    expect(transform(selection, scaleAbout({ x: 10, y: 5 }, 2, 1))!.bounds).toMatchObject({ top: 5, bottom: 15 });
    const area = (s: typeof selection) => s.mask.reduce((sum, v) => sum + v, 0) / 255;
    expect(area(transform(selection, scaleAbout({ x: 10, y: 5 }, 2, 1.5))!)).toBeCloseTo(300, 0);
    const turned = transform(selection, rotateAbout({ x: 15, y: 10 }, Math.PI / 2))!;
    expect(turned.bounds).toEqual(selection.bounds);
  });

  it('紙の外へ出ると、何も選ばれていない', () => {
    expect(transform(selection, translate(100, 0))).toBeNull();
  });
});
