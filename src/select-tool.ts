import { clip } from './bounds';
import type { PointerInfo } from './input';
import { combine, createSelection, forEachRow, type Selection, type SelectMode } from './selection';
import type { Sample } from './stroke';
import type { Tool, ToolHost } from './tool';
import { element } from './ui';
import type { Point } from './view';

export interface SelectHost extends ToolHost {
  /** 押したときの修飾キーも含めて決める */
  selectMode(info: PointerInfo): SelectMode;
}

/** これより小さな動きは、押しただけとみなす(画面の px) */
const CLICK = 4;

/** 囲んだ形を選択する */
export class SelectTool implements Tool {
  private readonly outline = element('outline');
  /** 紙の座標。長方形なら始点と今の位置の 2 つ */
  private points: Point[] = [];
  private mode: SelectMode = 'new';

  constructor(private readonly host: SelectHost, private readonly shape: 'lasso' | 'rect') {}

  get busy(): boolean {
    return this.points.length > 0;
  }

  begin({ x, y }: Sample, info: PointerInfo): void {
    this.points = [{ x, y }];
    this.mode = this.host.selectMode(info);
  }

  move(samples: Sample[]): void {
    if (!this.busy) return;
    if (this.shape === 'lasso') this.points.push(...samples.map(({ x, y }) => ({ x, y })));
    else this.points = [this.points[0], samples[samples.length - 1]];
    const screen = this.polygon().map((p) => this.host.view.toScreen(p));
    const path = screen.map(({ x, y }) => `${x / devicePixelRatio} ${y / devicePixelRatio}`).join('L');
    for (const line of this.outline.children) line.setAttribute('d', `M${path}Z`);
  }

  end(): void {
    if (!this.busy) return;
    const polygon = this.polygon();
    const clicked = this.isClick();
    this.points = [];
    for (const line of this.outline.children) line.removeAttribute('d');

    const document = this.host.document();
    const { structure, width, height } = document;
    if (clicked && this.mode !== 'new') return;
    // 押しただけなら選択をやめる
    const drawn = clicked ? null : rasterize(polygon, width, height);
    const selection = combine(structure.selection, drawn, this.mode);
    if (selection !== structure.selection) document.apply({ ...structure, selection });
    this.host.changed();
  }

  private polygon(): Point[] {
    if (this.shape === 'lasso' || this.points.length < 2) return this.points;
    // 回転して表示していても、画面に対してまっすぐな長方形にする
    const { view } = this.host;
    const [a, b] = this.points.map((p) => view.toScreen(p));
    const corners = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }].map((p) => view.toPaper(p));
    const upright = Math.abs(Math.sin(view.angle * 2)) < 1e-6;
    return upright ? corners.map(({ x, y }) => ({ x: Math.round(x), y: Math.round(y) })) : corners;
  }

  private isClick(): boolean {
    const screen = this.points.map((p) => this.host.view.toScreen(p));
    const range = (values: number[]) => Math.max(...values) - Math.min(...values);
    return Math.max(range(screen.map((p) => p.x)), range(screen.map((p) => p.y))) < CLICK * devicePixelRatio;
  }
}

/** 多角形の中を選択にする。縁はなめらかになる */
function rasterize(points: readonly Point[], width: number, height: number): Selection | null {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  const bounds = clip({ left, top, right, bottom }, width, height);
  if (!bounds) return null;
  const w = bounds.right - bounds.left;
  const h = bounds.bottom - bounds.top;
  const context = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
  context.translate(-bounds.left, -bounds.top);
  context.beginPath();
  for (const { x, y } of points) context.lineTo(x, y);
  context.fill();
  const { data } = context.getImageData(0, 0, w, h);
  const mask = new Uint8Array(width * height);
  let pixel = 3;
  forEachRow(width, bounds, (from, to) => {
    for (let i = from; i < to; i++, pixel += 4) mask[i] = data[pixel];
  });
  return createSelection(width, height, mask);
}
