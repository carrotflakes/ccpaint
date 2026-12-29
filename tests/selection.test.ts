import { describe, expect, it } from 'vitest';
import { combine, createSelection, invert, place, selectAll, shift } from '../src/selection';

const row = (...values: number[]) => createSelection(values.length, 1, new Uint8Array(values));
const values = (selection: ReturnType<typeof row>) => selection && [...selection.mask];

describe('選択範囲', () => {
  it('足す・削る・選び直す', () => {
    const a = row(255, 255, 100, 0, 0);
    const b = row(0, 200, 200, 200, 0);
    expect(values(combine(a, b, 'new'))).toEqual([0, 200, 200, 200, 0]);
    expect(values(combine(a, b, 'add'))).toEqual([255, 255, 200, 200, 0]);
    expect(values(combine(a, b, 'subtract'))).toEqual([255, 55, 55, 0, 0]);
    expect(a!.mask[2]).toBe(100); // 元は変わらない
  });

  it('何も残らなければ、選択なしになる', () => {
    expect(combine(row(0, 255), row(255, 255), 'subtract')).toBeNull();
    expect(combine(null, row(255, 255), 'subtract')).toBeNull();
    expect(invert(selectAll(3, 2))).toBeNull();
    expect(createSelection(2, 1, new Uint8Array(2))).toBeNull();
  });

  it('範囲を正しく囲む', () => {
    const selection = createSelection(4, 3, new Uint8Array([0, 0, 0, 0, 0, 1, 255, 0, 0, 0, 9, 0]));
    expect(selection?.bounds).toEqual({ left: 1, top: 1, right: 3, bottom: 3 });
  });

  it('ずらすと、はみ出した分だけ消える', () => {
    const selection = createSelection(3, 2, new Uint8Array([1, 2, 3, 4, 5, 6]))!;
    expect(values(shift(selection, 1, 0))).toEqual([0, 1, 2, 0, 4, 5]);
    expect(values(shift(selection, -1, 1))).toEqual([0, 0, 0, 2, 3, 0]);
    expect(shift(selection, 3, 0)).toBeNull();
    expect(shift(selection, 0, -9)).toBeNull();
  });

  it('紙の大きさを変えると、絵と同じだけずれる', () => {
    const selection = createSelection(3, 2, new Uint8Array([1, 2, 3, 4, 5, 6]))!;
    expect(values(place(selection, { x: -1, y: -1 }, 5, 3))).toEqual([0, 0, 0, 0, 0, 0, 1, 2, 3, 0, 0, 4, 5, 6, 0]);
    expect(values(place(selection, { x: 1, y: 1 }, 2, 1))).toEqual([5, 6]);
    expect(place(selection, { x: 3, y: 0 }, 2, 2)).toBeNull();
    // 選んだ所だけを切り取ったら、選択は要らなくなる
    expect(place(selectAll(4, 4), { x: 1, y: 1 }, 2, 2)).toBeNull();
  });
});
