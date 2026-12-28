import { pathTo, placeOf, type LayerNodes, type NodeId } from './layer-tree';

/** 動かしたレイヤーを入れる所。index は、動かす前の並びで数える */
export interface Drop {
  /** null なら一番外側の並び */
  parent: NodeId | null;
  index: number;
}

/** レイヤーをドラッグしている間、入れる所を探して一覧に印を付ける */
export class DropFinder {
  constructor(
    private readonly list: HTMLElement,
    private readonly nodes: () => LayerNodes,
    private readonly isFolded: (id: NodeId) => boolean,
  ) {}

  /** 自分の中には入れられないので、そのときは null */
  find(y: number, dragged: NodeId): Drop | null {
    this.clear();
    const rows = [...this.list.children] as HTMLElement[];
    const last = rows[rows.length - 1];
    if (y > last.getBoundingClientRect().bottom) {
      last.classList.add('drop-below');
      return { parent: null, index: 0 };
    }
    const row = rows.find((r) => y <= r.getBoundingClientRect().bottom)!;
    const { top, height } = row.getBoundingClientRect();
    const at = (y - top) / height;
    const nodes = this.nodes();
    const path = pathTo(nodes, Number(row.dataset.id));
    if (path.slice(0, -1).some((n) => n.id === dragged)) return null;
    const node = path[path.length - 1];
    const { parent, index } = placeOf(nodes, node.id);
    const beside = (above: boolean): Drop => {
      row.classList.add(above ? 'drop-above' : 'drop-below');
      return { parent: parent?.id ?? null, index: above ? index + 1 : index };
    };
    if (node.kind !== 'group' || node.id === dragged) return beside(at < 0.5);
    if (at < 0.3) return beside(true);
    if (at > 0.7 && this.isFolded(node.id)) return beside(false);
    row.classList.add('drop-inside');
    return { parent: node.id, index: node.children.length };
  }

  clear(): void {
    for (const row of this.list.children) row.classList.remove('drop-above', 'drop-below', 'drop-inside');
  }
}
