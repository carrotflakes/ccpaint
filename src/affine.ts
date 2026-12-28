import type { Bounds } from './bounds';
import type { Point } from './view';

/** 平行移動・拡大・回転・反転を合わせた変換。(x, y) → (a x + c y + e, b x + d y + f) */
export interface Affine {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

export const IDENTITY: Affine = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export function translate(x: number, y: number): Affine {
  return { ...IDENTITY, e: x, f: y };
}

/** 先に second、続けて first を行う変換 */
export function multiply(first: Affine, second: Affine): Affine {
  const origin = apply(first, { x: second.e, y: second.f });
  return {
    a: first.a * second.a + first.c * second.b,
    b: first.b * second.a + first.d * second.b,
    c: first.a * second.c + first.c * second.d,
    d: first.b * second.c + first.d * second.d,
    e: origin.x,
    f: origin.y,
  };
}

export function scaleAbout(center: Point, x: number, y: number): Affine {
  return { a: x, b: 0, c: 0, d: y, e: center.x * (1 - x), f: center.y * (1 - y) };
}

export function rotateAbout(center: Point, angle: number): Affine {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    a: cos, b: sin, c: -sin, d: cos,
    e: center.x - cos * center.x + sin * center.y,
    f: center.y - sin * center.x - cos * center.y,
  };
}

export function invert({ a, b, c, d, e, f }: Affine): Affine {
  const det = a * d - b * c;
  return {
    a: d / det, b: -b / det, c: -c / det, d: a / det,
    e: (c * f - d * e) / det,
    f: (b * e - a * f) / det,
  };
}

export function apply({ a, b, c, d, e, f }: Affine, { x, y }: Point): Point {
  return { x: a * x + c * y + e, y: b * x + d * y + f };
}

/** 変形した長方形を囲む、まっすぐな範囲 */
export function transformBounds(matrix: Affine, { left, top, right, bottom }: Bounds): Bounds {
  const corners = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
    .map((p) => apply(matrix, p));
  const [xs, ys] = [corners.map((p) => p.x), corners.map((p) => p.y)];
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

export function equal(one: Affine, other: Affine): boolean {
  return (Object.keys(one) as (keyof Affine)[]).every((key) => Math.abs(one[key] - other[key]) < 1e-9);
}

/** 画素をそのまま写せる、整数だけの平行移動か */
export function isShift({ a, b, c, d, e, f }: Affine): boolean {
  return a === 1 && b === 0 && c === 0 && d === 1 && Number.isInteger(e) && Number.isInteger(f);
}
