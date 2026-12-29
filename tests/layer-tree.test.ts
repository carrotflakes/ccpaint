import { describe, expect, it } from 'vitest';
import {
  chainsOf, changeSiblings, copyNode, createLayer, isLocked, mapSurfaces, newId, pathTo, placeOf, replaceNode, surfacesOf, walk,
  type Adjustment, type Group, type LayerNode,
} from '../src/layer-tree';
import type { Surface } from '../src/renderer';

const surface = (name: string) => ({ name }) as unknown as Surface;
const layer = (name: string, more = {}) => createLayer(surface(name), name, more);
const group = (name: string, children: LayerNode[], more = {}): Group =>
  ({ ...layer(name), kind: 'group', mode: 'through', children, ...more } as unknown as Group);
const names = (nodes: Iterable<LayerNode>) => [...nodes].map((n) => n.name);

const a = layer('a');
const b = layer('b', { mask: surface('mask') });
const c = layer('c');
const inner = group('inner', [b]);
const outer = group('outer', [a, inner]);
const nodes = [outer, c];

describe('レイヤーの木', () => {
  it('中身を先に、下から順にたどる', () => {
    expect(names(walk(nodes))).toEqual(['a', 'b', 'inner', 'outer', 'c']);
    expect([...surfacesOf(nodes)]).toEqual([a.surface, b.surface, b.mask, c.surface]);
  });

  it('編集ロックは、グループの中のものにも効く', () => {
    const nested = [group('outer', [a, group('inner', [b], { locked: true })]), c];
    expect(isLocked(nested, b.id)).toBe(true);
    expect(isLocked(nested, a.id)).toBe(false);
    expect(isLocked(nested, nested[0].id)).toBe(false);
    expect(isLocked(nested, nested[0].id, true)).toBe(true);
  });

  it('本人までの道と、並びの中の位置が分かる', () => {
    expect(names(pathTo(nodes, b.id))).toEqual(['outer', 'inner', 'b']);
    expect(pathTo(nodes, newId())).toEqual([]);
    expect(placeOf(nodes, inner.id)).toEqual({ siblings: outer.children, index: 1, parent: outer });
    expect(placeOf(nodes, c.id)).toEqual({ siblings: nodes, index: 1, parent: null });
  });

  it('深い所だけを作り直し、ほかはそのまま使う', () => {
    const removed = replaceNode(nodes, b.id);
    expect(names(walk(removed))).toEqual(['a', 'inner', 'outer', 'c']);
    expect(removed[1]).toBe(c);
    expect(names(walk(nodes))).toEqual(['a', 'b', 'inner', 'outer', 'c']);
    const added = changeSiblings(nodes, inner.id, (all) => [layer('new'), ...all]);
    expect(names(walk(added))).toEqual(['a', 'new', 'b', 'inner', 'outer', 'c']);
  });

  it('写しは id も画素も別になり、差し替えは id を保つ', () => {
    const swap = (s: Surface) => surface(`${(s as unknown as { name: string }).name}2`);
    const copy = copyNode(outer, swap);
    expect(names(walk([copy]))).toEqual(names(walk([outer])));
    const ids = new Set([...walk([outer])].map((n) => n.id));
    expect([...walk([copy])].some((n) => ids.has(n.id))).toBe(false);
    expect([...surfacesOf([copy])]).toEqual([surface('a2'), surface('b2'), surface('mask2')]);
    expect(mapSurfaces(outer, swap).id).toBe(outer.id);
  });
});

describe('クリッピングのまとまり', () => {
  const shape = (all: LayerNode[]) => chainsOf(all).map(({ base, clips }) => [base.name, ...names(clips)]);
  const clip = { clip: true };

  it('クリップしたレイヤーは、下にある最初の土台に付く', () => {
    expect(shape([a, layer('x', clip), layer('y', clip), c])).toEqual([['a', 'x', 'y'], ['c']]);
  });

  it('土台がなければ、1 枚ずつ普通のレイヤーになる', () => {
    expect(shape([layer('x', clip), layer('y', clip), a])).toEqual([['x'], ['y'], ['a']]);
    const adjust = { ...layer('調整'), kind: 'adjust' } as unknown as Adjustment;
    expect(shape([a, adjust, layer('x', clip), layer('y', clip)])).toEqual([['a'], ['調整'], ['x'], ['y']]);
  });
});
