import type { BlendMode } from './blend';
import type { Surface } from './renderer';
import type { ParamValues } from './settings';

/** 内容を作り直しても変わらない、レイヤーの見分け */
export type NodeId = number;

interface NodeBase {
  readonly id: NodeId;
  readonly name: string;
  /** 0〜1 */
  readonly opacity: number;
  readonly visible: boolean;
  /** 同じ並びの中で、下にある最初のクリップしていないものの上だけに見せる */
  readonly clip: boolean;
  /** アルファの分だけ見せる。色は使わない。null なら全体を見せる */
  readonly mask: Surface | null;
  /** 編集ロック。絵とマスクを変えさせない。グループなら中のものもすべて守る */
  readonly locked: boolean;
}

/** 描けるレイヤー */
export interface Layer extends NodeBase {
  readonly kind: 'layer';
  readonly surface: Surface;
  readonly mode: BlendMode;
  /** 透明な所を保護する。描いても、濃さは変わらず色だけが変わる */
  readonly alphaLocked: boolean;
}

export interface Group extends NodeBase {
  readonly kind: 'group';
  /** 下から上の順 */
  readonly children: readonly LayerNode[];
  /** 通過なら、中のレイヤーがグループの外の絵にも直接重なる */
  readonly mode: BlendMode | 'through';
}

/** 下の絵の色を変えて見せるだけで、画素を持たない */
export interface Adjustment extends NodeBase {
  readonly kind: 'adjust';
  readonly mode: BlendMode;
  /** フィルタの名前 */
  readonly filter: string;
  readonly params: ParamValues;
}

/** 書き換えずに作り直す。id が同じものは同じレイヤー */
export type LayerNode = Layer | Group | Adjustment;
/** 下から上の順 */
export type LayerNodes = readonly LayerNode[];

let lastId = 0;
export function newId(): NodeId {
  return ++lastId;
}

export function createLayer(surface: Surface, name: string, more: Partial<Layer> = {}): Layer {
  return {
    kind: 'layer', id: newId(), name, surface,
    opacity: 1, visible: true, mode: 'normal', clip: false, mask: null, locked: false, alphaLocked: false, ...more,
  };
}

/** 中のものも含めて、下から順にたどる。グループは中身より後に来る */
export function* walk(nodes: LayerNodes): Generator<LayerNode> {
  for (const node of nodes) {
    if (node.kind === 'group') yield* walk(node.children);
    yield node;
  }
}

/** そのレイヤーが使っている画素 */
export function* surfacesOf(nodes: LayerNodes): Generator<Surface> {
  for (const node of walk(nodes)) {
    if (node.kind === 'layer') yield node.surface;
    if (node.mask) yield node.mask;
  }
}

/** 外側のグループから順に並べ、最後が本人。なければ空 */
export function pathTo(nodes: LayerNodes, id: NodeId): LayerNode[] {
  for (const node of nodes) {
    if (node.id === id) return [node];
    if (node.kind !== 'group') continue;
    const path = pathTo(node.children, id);
    if (path.length > 0) return [node, ...path];
  }
  return [];
}

/** 編集ロックで守られているか。whole なら、中にロックしたものがあるグループも含む */
export function isLocked(nodes: LayerNodes, id: NodeId, whole = false): boolean {
  const path = pathTo(nodes, id);
  return path.some((n) => n.locked) || (whole && [...walk(path.slice(-1))].some((n) => n.locked));
}

/** 本人のいる並びと、その中での位置 */
export function placeOf(nodes: LayerNodes, id: NodeId): { siblings: LayerNodes; index: number; parent: Group | null } {
  const parent = pathTo(nodes, id).at(-2) as Group | undefined;
  const siblings = parent?.children ?? nodes;
  return { siblings, index: siblings.findIndex((n) => n.id === id), parent: parent ?? null };
}

/** parent の中身を作り直す。null なら一番外側の並び */
export function changeSiblings(
  nodes: LayerNodes,
  parent: NodeId | null,
  change: (siblings: LayerNodes) => LayerNodes,
): LayerNodes {
  if (parent === null) return change(nodes);
  return nodes.map((node) => {
    if (node.kind !== 'group') return node;
    return { ...node, children: node.id === parent ? change(node.children) : changeSiblings(node.children, parent, change) };
  });
}

/** 本人を、0 個以上のレイヤーに置き換える */
export function replaceNode(nodes: LayerNodes, id: NodeId, ...next: LayerNode[]): LayerNodes {
  const { parent } = placeOf(nodes, id);
  return changeSiblings(nodes, parent?.id ?? null, (all) => all.flatMap((node) => (node.id === id ? next : [node])));
}

/** 中のものも含めて、画素を差し替える */
export function mapSurfaces(node: LayerNode, change: (surface: Surface) => Surface): LayerNode {
  const mask = node.mask && change(node.mask);
  if (node.kind === 'group') return { ...node, mask, children: node.children.map((n) => mapSurfaces(n, change)) };
  if (node.kind === 'layer') return { ...node, mask, surface: change(node.surface) };
  return { ...node, mask };
}

/** 中のものも含めて、別のレイヤーとして写す */
export function copyNode(node: LayerNode, copy: (surface: Surface) => Surface): LayerNode {
  const renew = (n: LayerNode): LayerNode =>
    n.kind === 'group' ? { ...n, id: newId(), children: n.children.map(renew) } : { ...n, id: newId() };
  return renew(mapSurfaces(node, copy));
}

/** クリッピングの土台と、その上に続くクリップしたレイヤー */
export interface Chain {
  base: LayerNode;
  clips: LayerNode[];
}

/** 並びを土台ごとに分ける。土台のないクリップは、普通のレイヤーとして扱う */
export function chainsOf(nodes: LayerNodes): Chain[] {
  const chains: Chain[] = [];
  let bottom: Chain | null = null;
  for (const node of nodes) {
    // 調整レイヤーには形がないので、土台にならない
    if (node.clip && bottom && bottom.base.kind !== 'adjust') {
      bottom.clips.push(node);
    } else {
      const chain: Chain = { base: node, clips: [] };
      chains.push(chain);
      if (!node.clip) bottom = chain;
    }
  }
  return chains;
}
