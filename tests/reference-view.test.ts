import { describe, expect, it } from 'vitest';
import { ReferenceView } from '../src/reference-view';

const open = () => {
  const view = new ReferenceView();
  view.setBox(200, 200);
  view.setImage(400, 200);
  return view;
};

describe('資料の表示', () => {
  it('全体を、真ん中に収める', () => {
    const { zoom, x, y } = open();
    expect([zoom, x, y]).toEqual([0.5, 0, 50]);
  });

  it('カーソルの所を動かさずに拡大し、画像の外は拾わない', () => {
    const view = open();
    expect(view.pixelAt({ x: 100, y: 10 })).toBeNull();
    const before = view.pixelAt({ x: 50, y: 100 });
    view.zoomAt({ x: 50, y: 100 }, 2);
    expect(view.pixelAt({ x: 50, y: 100 })).toEqual(before);
  });

  it('いくら動かしても、見失わない', () => {
    const view = open();
    view.zoomAt({ x: 100, y: 100 }, 2);
    view.pan(9999, -9999);
    expect([view.x, view.y]).toEqual([0, -200]);
  });

  it('窓の大きさを変えると、全体を映しているときだけ合わせ直す', () => {
    const view = open();
    view.setBox(400, 400);
    expect(view.zoom).toBe(1);
    view.zoomAt({ x: 0, y: 0 }, 3);
    view.setBox(300, 300);
    expect(view.zoom).toBe(3);
  });

  it('小さな画像も、全体の表示から縮めたり広げたりできる', () => {
    const view = new ReferenceView();
    view.setBox(200, 200);
    view.setImage(50, 50);
    expect(view.zoom).toBe(4);
    view.zoomAt({ x: 100, y: 100 }, 0.1);
    expect(view.zoom).toBe(1);
  });
});
