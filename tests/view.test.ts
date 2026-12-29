import { describe, expect, it } from 'vitest';
import { View, type Point } from '../src/view';

function close(a: Point, b: Point): void {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
}

describe('View', () => {
  it('画面と紙の変換が互いに逆になる', () => {
    const view = new View();
    view.pan(120, -40);
    view.transformAt({ x: 300, y: 200 }, 2.5, 0.7);
    view.flipAt({ x: 500, y: 100 });
    close(view.toPaper(view.toScreen({ x: 33, y: 77 })), { x: 33, y: 77 });
  });

  it('拡大・回転・反転で、中心に映っている点が動かない', () => {
    const view = new View();
    view.transformAt({ x: 10, y: 20 }, 0.8, 0.3);
    const pivot = { x: 640, y: 360 };
    const fixed = view.toPaper(pivot);
    view.transformAt(pivot, 3.1, -1.2);
    close(view.toScreen(fixed), pivot);
    view.flipAt(pivot);
    close(view.toScreen(fixed), pivot);
  });

  it('回転していても、反転は画面上の左右だけを入れ替える', () => {
    const view = new View();
    view.transformAt({ x: 0, y: 0 }, 1.5, 0.6);
    const before = view.toScreen({ x: 50, y: 90 });
    view.flipAt({ x: 400, y: 0 });
    close(view.toScreen({ x: 50, y: 90 }), { x: 800 - before.x, y: before.y });
  });

  it('何度も拡大縮小しても、ずれがたまらない', () => {
    const view = new View();
    view.fit(801, 603, { x: 0, y: 0, width: 1000, height: 701 });
    const pivot = { x: 500, y: 350.5 };
    for (let i = 0; i < 200; i++) view.transformAt(pivot, view.zoom * (i % 2 ? 1 / 1.1 : 1.1), 0);
    const drift = view.toScreen({ x: 400.5, y: 301.5 });
    expect(Math.abs(drift.x - pivot.x)).toBeLessThan(1);
    expect(Math.abs(drift.y - pivot.y)).toBeLessThan(1);
  });

  it('紙の左上が変わっても、絵を同じ所に映す', () => {
    const view = new View();
    view.transformAt({ x: 100, y: 50 }, 1.7, 0.6);
    view.flipAt({ x: 300, y: 200 });
    const before = view.toScreen({ x: 130, y: 90 });
    view.shiftOrigin({ x: -40, y: 25 });
    const after = view.toScreen({ x: 170, y: 65 });
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it('全体表示で紙が範囲の中央に収まる', () => {
    const view = new View();
    view.transformAt({ x: 5, y: 5 }, 4, 1);
    view.fit(2000, 1000, { x: 200, y: 0, width: 1000, height: 800 });
    const a = view.toScreen({ x: 0, y: 0 });
    const b = view.toScreen({ x: 2000, y: 1000 });
    expect(view.zoom).toBeCloseTo(0.475);
    // 実ピクセルに揃えるので 1px 未満のずれは許す
    expect(Math.abs((a.x + b.x) / 2 - 700)).toBeLessThan(1);
    expect(Math.abs((a.y + b.y) / 2 - 400)).toBeLessThan(1);
  });
});
