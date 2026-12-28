import { apply, equal, IDENTITY, invert, isShift, multiply, rotateAbout, scaleAbout, transformBounds, translate, type Affine } from './affine';
import { clip, union, type Bounds } from './bounds';
import type { Structure } from './document';
import type { PointerInfo } from './input';
import { mapSurfaces, replaceNode, walk, type LayerNode } from './layer-tree';
import type { Surface } from './renderer';
import { shift, transform, type Selection } from './selection';
import type { Sample } from './stroke';
import type { Tool, ToolHost } from './tool';
import { element } from './ui';
import type { Point } from './view';

/** 動かす前の状態と、そこからの変形 */
interface Origin {
  sources: Surface[];
  /** sources の先頭から、枠で囲む絵の数。残りは付いていくマスク */
  framed: number;
  selection: Selection | null;
  matrix: Affine;
}

/** 押した所。つまみなら、枠の左上を 0、右下を 1 とした位置 */
type Grip = { kind: 'move' } | { kind: 'rotate' } | { kind: 'scale'; x: number; y: number };

interface Drag {
  origin: Origin;
  matrix: Affine;
  /** 動かした結果。元の画素と差し替えて見せる。並びは sources と同じ */
  targets: Surface[];
  mask: GPUTexture;
  /** 前に描いたとき、動かしたものがあった範囲。まだ全体を描いていなければ null */
  drawn: Bounds | null;
}

/** 画面での大きさ(CSS ピクセル) */
const REACH = 16;
const ROTATE_DISTANCE = 30;
/** 辺がこれより短ければ、真ん中のつまみを出さない */
const SHORT = 72;
/** 絵の範囲を調べるときの粗さ(紙の px) */
const COARSE = 4;
const SNAP = Math.PI / 12;
const CORNERS: Point[] = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
const EDGES: Point[] = [{ x: 0.5, y: 0 }, { x: 1, y: 0.5 }, { x: 0.5, y: 1 }, { x: 0, y: 0.5 }];

/** 一緒に動かす画素。グループなら中のものすべて */
export function movable(
  node: LayerNode,
  editMask: boolean,
  selection: Selection | null,
): { layers: Surface[]; masks: Surface[] } {
  if (editMask) return { layers: node.mask ? [node.mask] : [], masks: [] };
  const nodes = [...walk([node])];
  return {
    layers: nodes.flatMap((n) => (n.kind === 'layer' ? [n.surface] : [])),
    // 選択範囲で絵の一部だけを動かすときは残し、全体を動かすときは付いていく
    masks: selection ? [] : nodes.flatMap((n) => (n.mask ? [n.mask] : [])),
  };
}

/** 選択範囲の中身(選んでいなければレイヤー全体)を、動かしたり変形したりする */
export class MoveTool implements Tool {
  private press: { from: Point; grip: Grip } | null = null;
  private drag: Drag | null = null;
  private pending = false;
  /**
   * 直前に動かした結果。続けて動かすときは動かす前から計算し直すので、変形を重ねてもぼけず、
   * 下にあった絵を巻き込んだり、紙の外に出た部分を失ったりしない。
   */
  private last: (Origin & { result: Structure }) | null = null;
  /** 絵のある範囲。調べ終わるまで undefined、何も描かれていなければ null */
  private readonly extents = new WeakMap<Surface, { revision: number; bounds?: Bounds | null }>();
  private readonly frame = element('frame');
  private drawn = '';

  constructor(private readonly host: ToolHost) {}

  get busy(): boolean {
    return this.press !== null;
  }

  begin({ x, y }: Sample): void {
    this.press = { from: { x, y }, grip: this.gripAt(this.host.view.toScreen({ x, y })) };
  }

  move(samples: Sample[], { shift: held }: PointerInfo): void {
    if (!this.press) return;
    const { from, grip } = this.press;
    const to = samples[samples.length - 1];
    const step = grip.kind === 'move'
      ? translate(Math.round(to.x - from.x), Math.round(to.y - from.y))
      : null;
    if (!this.drag && (step ? equal(step, IDENTITY) : to.x === from.x && to.y === from.y)) return;
    const drag = (this.drag ??= this.start());
    drag.matrix = step ? multiply(step, drag.origin.matrix) : this.transformed(drag.origin, grip, from, to, held);
    this.pending = true;
    this.host.requestFrame();
  }

  /** 画面を更新する直前に呼ぶ */
  flush(): void {
    if (!this.pending || !this.drag) return;
    this.pending = false;
    const { drawn } = this.drag;
    this.drag.drawn = this.areaOf(this.drag);
    this.paint(this.drag, drawn && this.drag.drawn && union(drawn, this.drag.drawn), true);
  }

  end(): void {
    const { drag } = this;
    // 途中では粗く描いているので、全体をていねいに描き直す
    if (drag) this.paint(drag, null, false);
    this.pending = false;
    this.press = null;
    this.drag = null;
    if (drag) this.finish(drag);
  }

  /** 左右か上下に裏返す */
  flip(x: number, y: number): void {
    const drag = this.start();
    const { width, height } = this.host.document();
    const { left, top, right, bottom } = this.rect(drag.origin) ?? { left: 0, top: 0, right: width, bottom: height };
    const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
    drag.matrix = multiply(drag.origin.matrix, scaleAbout(center, x, y));
    this.drag = drag;
    this.end();
  }

  /** 枠とつまみを、今の表示に合わせて描く。shown が false なら消す */
  render(shown: boolean): void {
    const corners = shown ? this.corners() : null;
    let markup = '';
    if (corners) {
      const css = (p: Point) => ({ x: p.x / devicePixelRatio, y: p.y / devicePixelRatio });
      const outline = corners.map(css).map(({ x, y }) => `${x} ${y}`).join('L');
      const top = css(between(corners, { x: 0.5, y: 0 }));
      const handle = css(this.rotateHandle(corners));
      const dots = this.grips(corners).map((p) => css(between(corners, p)));
      markup = `<path d="M${outline}ZM${top.x} ${top.y}L${handle.x} ${handle.y}"/>`.repeat(2)
        + dots.map(({ x, y }) => `<rect x="${x - 5}" y="${y - 5}" width="10" height="10" rx="2"/>`).join('')
        + `<circle cx="${handle.x}" cy="${handle.y}" r="6"/>`;
    }
    if (markup === this.drawn) return;
    this.drawn = markup;
    this.frame.innerHTML = markup;
  }

  /** 画面の座標にあるものに合ったカーソル */
  cursorAt(screen: Point): string {
    const grip = this.press?.grip ?? this.gripAt(screen);
    if (grip.kind === 'move') return 'move';
    if (grip.kind === 'rotate') return 'grab';
    const corners = this.corners();
    if (!corners) return 'move';
    const from = between(corners, { x: 1 - grip.x, y: 1 - grip.y });
    const to = between(corners, grip);
    const eighth = Math.round((Math.atan2(to.y - from.y, to.x - from.x) / Math.PI) * 4 + 8) % 4;
    return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][eighth];
  }

  private transformed(origin: Origin, grip: Grip, from: Point, to: Point, held: boolean): Affine {
    const { matrix } = origin;
    const rect = this.rect(origin)!;
    const at = (p: Point) => ({
      x: rect.left + (rect.right - rect.left) * p.x,
      y: rect.top + (rect.bottom - rect.top) * p.y,
    });
    if (grip.kind === 'rotate') {
      const center = apply(matrix, at({ x: 0.5, y: 0.5 }));
      const angle = (p: Point) => Math.atan2(p.y - center.y, p.x - center.x);
      let turn = angle(to) - angle(from);
      if (held) {
        // 動かした量ではなく、結果の傾きを切りのよい角度にする
        const now = Math.atan2(matrix.b, matrix.a);
        turn = Math.round((now + turn) / SNAP) * SNAP - now;
      }
      return multiply(rotateAbout(center, turn), matrix);
    }
    if (grip.kind !== 'scale') return matrix;
    // 変形する前の座標で考えると、回した後でも枠の辺に沿って伸び縮みする
    const back = invert(matrix);
    const [start, now] = [apply(back, from), apply(back, to)];
    const anchor = at({ x: 1 - grip.x, y: 1 - grip.y });
    const handle = at(grip);
    const span = { x: handle.x - anchor.x, y: handle.y - anchor.y };
    const reach = { x: span.x + now.x - start.x, y: span.y + now.y - start.y };
    const ratio = (length: number, whole: number) => {
      const scale = whole === 0 ? 1 : length / whole;
      const least = 1 / Math.max(1, Math.abs(whole)); // 1px より細くすると、元に戻せなくなる
      return Math.abs(scale) < least ? least * (scale < 0 ? -1 : 1) : scale;
    };
    const corner = grip.x !== 0.5 && grip.y !== 0.5;
    if (corner && !held) {
      const whole = Math.hypot(span.x, span.y);
      const scale = ratio((reach.x * span.x + reach.y * span.y) / whole, whole);
      return multiply(matrix, scaleAbout(anchor, scale, scale));
    }
    return multiply(matrix, scaleAbout(
      anchor, grip.x === 0.5 ? 1 : ratio(reach.x, span.x), grip.y === 0.5 ? 1 : ratio(reach.y, span.y),
    ));
  }

  private paint({ origin, targets, mask, matrix }: Drag, area: Bounds | null, rough: boolean): void {
    const { renderer } = this.host;
    origin.sources.forEach((source, i) => {
      // マスクは枠の外まで広がっている
      renderer.moveSelected(source, targets[i], mask, matrix, { area: i < origin.framed ? area : null, rough });
    });
    renderer.selectionTransform = matrix;
  }

  /** 動かしたものが今ある範囲。分からなければ null */
  private areaOf({ origin, matrix }: Drag): Bounds | null {
    const rect = this.rect(origin);
    if (!rect) return null;
    const { left, top, right, bottom } = transformBounds(matrix, rect);
    const { width, height } = this.host.document();
    // 紙の外に出ている間も、前にあった所を消せるように、空の代わりに隅の 1 画素を返す
    return clip({ left: left - 2, top: top - 2, right: right + 2, bottom: bottom + 2 }, width, height)
      ?? { left: 0, top: 0, right: 1, bottom: 1 };
  }

  private finish({ origin, targets, mask, matrix }: Drag): void {
    const { renderer } = this.host;
    const document = this.host.document();
    renderer.selectionTransform = IDENTITY;
    mask.destroy();
    if (equal(matrix, origin.matrix)) {
      document.cancelPreview();
      for (const target of targets) renderer.destroySurface(target);
    } else {
      const { selection } = origin;
      const moved = selection && (isShift(matrix) ? shift(selection, matrix.e, matrix.f) : transform(selection, matrix));
      document.apply({ ...document.structure, selection: moved });
      this.last = { ...origin, matrix, result: document.structure };
    }
    this.host.changed();
  }

  /** 今動かすとしたら、何をどこから動かすか */
  private origin(): Origin {
    const document = this.host.document();
    const { structure, active } = document;
    const { last } = this;
    if (last?.result === structure && last.sources.every((s) => document.has(s))) return last;
    const { layers, masks } = movable(active, structure.editMask, structure.selection);
    return { sources: [...layers, ...masks], framed: layers.length, selection: structure.selection, matrix: IDENTITY };
  }

  private start(): Drag {
    const { renderer } = this.host;
    const document = this.host.document();
    const { structure, active } = document;
    const { sources, framed, selection, matrix } = this.origin();
    const { layers, masks } = movable(active, structure.editMask, selection);
    const current = [...layers, ...masks];
    const targets = current.map(() => renderer.createSurface());
    const moved = mapSurfaces(active, (s) => targets[current.indexOf(s)] ?? s);
    document.preview({ ...structure, layers: replaceNode(structure.layers, structure.active, moved), selection });
    return {
      origin: { sources, framed, selection, matrix }, matrix, targets, mask: renderer.createMask(selection), drawn: null,
    };
  }

  // --- 枠 ---

  /** 変形する前の、枠の長方形 */
  private rect({ sources, framed, selection }: Origin): Bounds | null {
    if (selection) return selection.bounds;
    let all: Bounds | null = null;
    for (const surface of sources.slice(0, framed)) {
      const bounds = this.extentOf(surface);
      if (bounds === undefined) return null;
      if (!bounds) continue;
      all = all ? {
        left: Math.min(all.left, bounds.left), top: Math.min(all.top, bounds.top),
        right: Math.max(all.right, bounds.right), bottom: Math.max(all.bottom, bounds.bottom),
      } : bounds;
    }
    return all;
  }

  /** 縮めた絵で調べる。まだなら調べ始め、終わったら画面を更新する */
  private extentOf(surface: Surface): Bounds | null | undefined {
    const known = this.extents.get(surface);
    if (known?.revision === surface.revision) return known.bounds;
    const extent: { revision: number; bounds?: Bounds | null } = { revision: surface.revision };
    this.extents.set(surface, extent);
    this.host.renderer.readShrunk(surface, COARSE).then(({ width, height, data }) => {
      let left = width, top = height, right = 0, bottom = 0;
      for (let y = 0, i = 3; y < height; y++) {
        for (let x = 0; x < width; x++, i += 4) {
          if (data[i] === 0) continue;
          left = Math.min(left, x);
          right = Math.max(right, x + 1);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y + 1);
        }
      }
      const paper = this.host.document();
      extent.bounds = left >= right ? null : {
        left: left * COARSE,
        top: top * COARSE,
        right: Math.min(paper.width, right * COARSE),
        bottom: Math.min(paper.height, bottom * COARSE),
      };
      this.host.requestFrame();
    }, () => this.extents.delete(surface)); // 絵が閉じられた。枠が出ないだけで、動かすことはできる
    return undefined;
  }

  /** 枠の 4 つの角。画面のピクセル座標 */
  private corners(): Point[] | null {
    const origin = this.drag ? { ...this.drag.origin, matrix: this.drag.matrix } : this.origin();
    const rect = this.rect(origin);
    if (!rect) return null;
    const { left, top, right, bottom } = rect;
    return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
      .map((p) => this.host.view.toScreen(apply(origin.matrix, p)));
  }

  private grips(corners: Point[]): Point[] {
    const long = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) >= SHORT * devicePixelRatio;
    return [
      ...EDGES.filter(({ y }) => (y === 0.5 ? long(corners[0], corners[3]) : long(corners[0], corners[1]))),
      ...CORNERS,
    ];
  }

  /** 上の辺の真ん中から、枠の外側へ離した所 */
  private rotateHandle(corners: Point[]): Point {
    const top = between(corners, { x: 0.5, y: 0 });
    const bottom = between(corners, { x: 0.5, y: 1 });
    const length = Math.hypot(top.x - bottom.x, top.y - bottom.y) || 1;
    const away = (ROTATE_DISTANCE * devicePixelRatio) / length;
    return { x: top.x + (top.x - bottom.x) * away, y: top.y + (top.y - bottom.y) * away };
  }

  private gripAt(screen: Point): Grip {
    const corners = this.corners();
    if (!corners) return { kind: 'move' };
    const distance = (p: Point) => Math.hypot(p.x - screen.x, p.y - screen.y) / devicePixelRatio;
    if (distance(this.rotateHandle(corners)) < REACH) return { kind: 'rotate' };
    const near = this.grips(corners)
      .map((p) => ({ p, far: distance(between(corners, p)) }))
      .filter(({ far }) => far < REACH)
      .sort((a, b) => a.far - b.far)[0];
    return near ? { kind: 'scale', ...near.p } : { kind: 'move' };
  }
}

/** 枠の中の位置を、4 つの角から求める */
function between([a, b, , d]: Point[], { x, y }: Point): Point {
  return { x: a.x + (b.x - a.x) * x + (d.x - a.x) * y, y: a.y + (b.y - a.y) * x + (d.y - a.y) * y };
}
