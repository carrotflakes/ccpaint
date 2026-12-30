import { createLayer, mapSurfaces, pathTo, surfacesOf, walk, type LayerNode, type LayerNodes, type NodeId } from './layer-tree';
import type { Renderer, Surface } from './renderer';
import { place, type Selection } from './selection';
import type { Point, Rect } from './view';
import { TILE_BYTES, type Snapshot } from './tiles';

export interface Structure {
  /** 下から上の順。常に 1 枚以上 */
  readonly layers: LayerNodes;
  readonly active: NodeId;
  /** 描く先が、選んでいるレイヤーのマスクか。マスクがあるときだけ true */
  readonly editMask: boolean;
  /** 白い用紙を表示するか。隠すと透明になる */
  readonly paper: boolean;
  /** null なら紙のどこにでも描ける */
  readonly selection: Selection | null;
}

export interface PaintTarget {
  readonly surface: Surface;
  /** 透明な所を保護する */
  readonly alphaLocked: boolean;
}

/** 描き込んだ画素と、その前の中身 */
export interface PaintedPart {
  readonly surface: Surface;
  readonly snapshot: Snapshot;
}

/** 紙の大きさと位置。x と y は、開いたときの紙の左上から見た、今の紙の左上 */
interface Sheet extends Rect {
  readonly structure: Structure;
}

type Command<T> =
  | { kind: 'paint'; parts: readonly PaintedPart[]; source: T | null }
  | { kind: 'structure'; before: Structure; after: Structure }
  | { kind: 'resize'; before: Sheet; after: Sheet };

const MAX_HISTORY_BYTES = 512 * 1024 * 1024;

/** レイヤー構成と編集履歴。T は操作を描き直すための情報 */
export class PaintDocument<T> {
  private current: Structure;
  /** 今の紙。大きさを変えるたびに作り直す */
  private sheet: Rect;
  /** スライダーを動かしている間など、履歴に積む前の変更があるときの元の状態 */
  private beforePreview: Structure | null = null;
  private undoStack: Command<T>[] = [];
  private redoStack: Command<T>[] = [];
  /** 履歴のどこで保存したか */
  private savedAt: object;
  private bottom: object = {};
  /** 履歴からしか参照されないものも含む、生きている画素 */
  private readonly surfaces = new Set<Surface>();

  constructor(
    private readonly renderer: Renderer,
    width: number,
    height: number,
    /** setPaper の後に呼ばれ、最初の構成を作る */
    build: (renderer: Renderer) => Structure = (r) => {
      const layer = createLayer(r.createSurface(), 'レイヤー 1');
      return { layers: [layer], active: layer.id, editMask: false, paper: true, selection: null };
    },
  ) {
    this.sheet = { x: 0, y: 0, width, height };
    renderer.setPaper(width, height);
    this.current = build(renderer);
    for (const surface of surfacesOf(this.current.layers)) this.surfaces.add(surface);
    this.savedAt = this.bottom;
  }

  get width(): number {
    return this.sheet.width;
  }

  get height(): number {
    return this.sheet.height;
  }

  /** 開いたときの紙の左上から見た、今の紙の左上。紙の大きさを変えても、絵を画面の同じ所に見せるのに使う */
  get origin(): Point {
    return this.sheet;
  }

  get structure(): Structure {
    return this.current;
  }

  get active(): LayerNode {
    return pathTo(this.current.layers, this.current.active).at(-1)!;
  }

  /** 描く先の画素。グループや調整レイヤーを選んでいれば null */
  get target(): PaintTarget | null {
    const { active } = this;
    if (this.current.editMask && active.mask) return { surface: active.mask, alphaLocked: false };
    return active.kind === 'layer' ? active : null;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** 履歴から戻れる画素か。戻れなくなったものは解放されている */
  has(surface: Surface): boolean {
    return this.surfaces.has(surface);
  }

  /** 直前の操作の情報。描き直せない操作なら null */
  get lastSource(): T | null {
    const last = this.undoStack.at(-1);
    return last?.kind === 'paint' ? last.source : null;
  }

  /** 今の編集位置。保存した時点のものを markSaved に渡す */
  get position(): object {
    return this.undoStack.at(-1) ?? this.bottom;
  }

  get modified(): boolean {
    return this.position !== this.savedAt;
  }

  markSaved(position: object): void {
    this.savedAt = position;
  }

  /** 描く先を切り替える。履歴には積まない */
  select(active: NodeId, editMask = false): void {
    this.current = { ...this.current, active, editMask };
  }

  /** 履歴に積まずに見た目だけ変える。続けて apply を呼ぶと、始める前の状態に戻せる */
  preview(next: Structure): void {
    this.beforePreview ??= this.current;
    this.show(next);
  }

  /** preview で変えた見た目を元に戻す */
  cancelPreview(): void {
    if (!this.beforePreview) return;
    this.show(this.beforePreview);
    this.beforePreview = null;
  }

  /** レイヤー構成を変えて履歴に積む */
  apply(next: Structure): void {
    const before = this.beforePreview ?? this.current;
    this.show(next);
    for (const surface of surfacesOf(next.layers)) this.surfaces.add(surface);
    this.push({ kind: 'structure', before, after: next });
  }

  /** 今の紙から見た area を、新しい紙にする。はみ出した絵は失われるが、履歴で戻せる */
  resize({ x, y, width, height }: Rect): void {
    const { renderer } = this;
    const { layers, selection, ...rest } = this.beforePreview ?? this.current;
    const before: Sheet = { ...this.sheet, structure: { layers, selection, ...rest } };
    this.setSheet({ x: this.sheet.x + x, y: this.sheet.y + y, width, height });
    const origin = { x, y };
    // マスクは、紙の端での見せ方を外へ延ばす。広げた所が急に隠れたり現れたりしない
    const masks = new Set([...walk(layers)].map((n) => n.mask));
    const structure: Structure = {
      ...rest,
      layers: layers.map((node) => mapSurfaces(node, (s) => renderer.placeSurface(s, origin, masks.has(s)))),
      selection: selection && place(selection, origin, width, height),
    };
    this.show(structure);
    for (const surface of surfacesOf(structure.layers)) this.surfaces.add(surface);
    this.push({ kind: 'resize', before, after: { ...this.sheet, structure } });
  }

  /** 描き込んだ後に、その前の画素を渡して履歴に積む */
  painted(surface: Surface, snapshot: Snapshot, source: T | null): void {
    this.paintedAll([{ surface, snapshot }], source);
  }

  /** 複数のレイヤーへの描き込みを、まとめて 1 回の操作にする */
  paintedAll(parts: readonly PaintedPart[], source: T | null): void {
    this.push({ kind: 'paint', parts, source });
  }

  undo(): void {
    const command = this.undoStack.pop();
    if (!command) return;
    this.redoStack.push(command);
    this.run(command, 'before');
  }

  redo(): void {
    const command = this.redoStack.pop();
    if (!command) return;
    this.undoStack.push(command);
    this.run(command, 'after');
  }

  /** 別の絵に切り替える前に呼ぶ */
  destroy(): void {
    for (const command of [...this.undoStack, ...this.redoStack]) this.releaseCommand(command);
    for (const surface of this.surfaces) this.renderer.destroySurface(surface);
    this.surfaces.clear();
  }

  private run(command: Command<T>, side: 'before' | 'after'): void {
    this.beforePreview = null;
    if (command.kind === 'paint') {
      for (const { surface, snapshot } of command.parts) this.renderer.swap(surface, snapshot);
    } else if (command.kind === 'resize') {
      const { structure, ...sheet } = command[side];
      this.setSheet(sheet);
      this.show(structure);
    } else {
      this.show(command[side]);
    }
  }

  private setSheet(sheet: Rect): void {
    this.sheet = sheet;
    this.renderer.setPaper(sheet.width, sheet.height);
  }

  private show(next: Structure): void {
    this.current = next;
    this.renderer.setSelection(next.selection);
    this.renderer.invalidate();
  }

  private push(command: Command<T>): void {
    this.beforePreview = null;
    for (const undone of this.redoStack) this.releaseCommand(undone);
    this.redoStack = [];
    this.undoStack.push(command);
    this.collect();
    while (this.historyBytes() > MAX_HISTORY_BYTES && this.undoStack.length > 1) {
      this.releaseCommand(this.undoStack.shift()!);
      // 最初まで戻しても、もう元の状態とは限らない
      this.bottom = {};
      this.collect();
    }
  }

  private releaseCommand(command: Command<T>): void {
    if (command.kind === 'paint') for (const { snapshot } of command.parts) this.renderer.release(snapshot);
  }

  private historyBytes(): number {
    const tiles = this.undoStack.reduce(
      (sum, c) => sum + (c.kind === 'paint' ? c.parts.reduce((n, p) => n + p.snapshot.tiles.size, 0) * TILE_BYTES : 0),
      0,
    );
    const shown = new Set(surfacesOf(this.current.layers));
    const hidden = [...this.surfaces].reduce(
      (sum, s) => sum + (shown.has(s) ? 0 : s.texture.width * s.texture.height * 4),
      0,
    );
    const selections = new Set(this.undoStack.map((c) =>
      (c.kind === 'structure' ? c.after : c.kind === 'resize' ? c.after.structure : null)?.selection));
    return tiles + hidden + [...selections].reduce((sum, s) => sum + (s?.mask.length ?? 0), 0);
  }

  /** 今の構成からも履歴からも戻れなくなったレイヤーを解放する */
  private collect(): void {
    const reachable = new Set(surfacesOf(this.current.layers));
    for (const command of [...this.undoStack, ...this.redoStack]) {
      if (command.kind === 'paint') {
        for (const { surface } of command.parts) reachable.add(surface);
      } else {
        const { before, after } = command.kind === 'resize'
          ? { before: command.before.structure, after: command.after.structure }
          : command;
        for (const surface of surfacesOf([...before.layers, ...after.layers])) reachable.add(surface);
      }
    }
    for (const surface of this.surfaces) {
      if (reachable.has(surface)) continue;
      this.surfaces.delete(surface);
      this.renderer.destroySurface(surface);
    }
  }
}
