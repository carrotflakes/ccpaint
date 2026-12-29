import type { PaintDocument } from './document';
import type { Sample } from './stroke';
import type { Tool, ToolHost } from './tool';
import { element } from './ui';
import { View, type Point, type Rect } from './view';

export interface ResizeHost extends Pick<ToolHost, 'renderer' | 'view' | 'changed' | 'requestFrame' | 'notify'> {
  document(): PaintDocument<unknown>;
  isBusy(): boolean;
  /** 紙全体と、その外側へ広げる余地が見えるようにする。panel は、開いたパネルの左右の端(CSS ピクセル) */
  showAll(panel: { left: number; right: number }): void;
}

/** 動かす辺。左か上なら -1、右か下なら 1、動かさないなら 0 */
interface Grip {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

/** 画面での大きさ(CSS ピクセル) */
const REACH = 18;
/** 元の紙の端に吸い付く近さ */
const SNAP = 6;
const GRIPS: Grip[] = ([-1, 0, 1] as const).flatMap((y) => ([-1, 0, 1] as const).map((x) => ({ x, y })))
  .filter(({ x, y }) => x !== 0 || y !== 0);

/** 紙の大きさを、枠を動かすか数値で決める。開いている間は、キャンバスの上の操作を受け持つ */
export class ResizePanel implements Tool {
  private readonly panel = element('resize-panel');
  private readonly frame = element('resize-frame');
  private readonly widthInput = element<HTMLInputElement>('resize-width');
  private readonly heightInput = element<HTMLInputElement>('resize-height');
  /** 今の紙から見た、新しい紙。閉じていれば null */
  private area: Rect | null = null;
  private drag: { grip: Grip; from: Point; area: Rect } | null = null;
  private drawn = '';
  /** 開く前の表示。やめたら戻す */
  private readonly before = new View();

  constructor(private readonly host: ResizeHost) {
    this.widthInput.max = this.heightInput.max = String(host.renderer.maxSize);
    element('resize').addEventListener('click', () => this.start());
    element('resizeCancel').addEventListener('click', () => this.cancel());
    element('resizeApply').addEventListener('click', () => this.apply());
    element('resizeToSelection').addEventListener('click', () => {
      const bounds = host.document().structure.selection?.bounds;
      if (!bounds) return;
      const { left, top, right, bottom } = bounds;
      this.set({ x: left, y: top, width: right - left, height: bottom - top });
    });
    for (const input of [this.widthInput, this.heightInput]) {
      input.addEventListener('input', () => {
        if (!this.area || !input.validity.valid) return;
        // 数値で変えたら、両側へ同じだけ伸び縮みさせる
        const { x, y, width, height } = this.area;
        const next = { width: this.widthInput.valueAsNumber || width, height: this.heightInput.valueAsNumber || height };
        this.area = { x: x + Math.round((width - next.width) / 2), y: y + Math.round((height - next.height) / 2), ...next };
        host.requestFrame();
      });
      input.addEventListener('change', () => this.show());
    }
    window.addEventListener('keydown', (e) => {
      if (!this.open || e.isComposing) return;
      if (e.key === 'Escape') this.cancel();
      else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) this.apply();
      else return;
      e.preventDefault();
    });
  }

  get open(): boolean {
    return this.area !== null;
  }

  get busy(): boolean {
    return this.drag !== null;
  }

  begin(sample: Sample): void {
    if (!this.area) return;
    this.drag = { grip: this.gripAt(this.host.view.toScreen(sample)), from: sample, area: this.area };
  }

  move(samples: Sample[]): void {
    if (!this.drag) return;
    const { grip, from, area } = this.drag;
    const to = samples[samples.length - 1];
    const { width, height } = this.host.document();
    const moving = grip.x === 0 && grip.y === 0;
    const [x, w] = this.slide(moving, grip.x, to.x - from.x, area.x, area.width, width);
    const [y, h] = this.slide(moving, grip.y, to.y - from.y, area.y, area.height, height);
    this.set({ x, y, width: w, height: h });
  }

  end(): void {
    this.drag = null;
  }

  /** 枠を、今の表示に合わせて描く */
  render(): void {
    this.host.renderer.newPaper = this.area;
    let markup = '';
    if (this.area) {
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => this.at({ x, y } as Grip));
      const line = `M${corners.map(({ x, y }) => `${x} ${y}`).join('L')}Z`;
      const dots = GRIPS.map((grip) => this.at(grip));
      markup = `<path d="${line}"/>`.repeat(2)
        + dots.map(({ x, y }) => `<rect x="${x - 6}" y="${y - 6}" width="12" height="12" rx="2"/>`).join('');
    }
    if (markup === this.drawn) return;
    this.drawn = markup;
    this.frame.innerHTML = markup;
  }

  /** 画面の座標にあるものに合ったカーソル */
  cursorAt(screen: Point): string {
    const grip = this.drag?.grip ?? this.gripAt(screen);
    if (grip.x === 0 && grip.y === 0) return 'move';
    const { angle, flip } = this.host.view;
    const turned = Math.atan2(grip.y, flip ? -grip.x : grip.x) + angle;
    return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][Math.round((turned / Math.PI) * 4 + 8) % 4];
  }

  private start(): void {
    if (this.open || this.host.isBusy()) return;
    const { width, height, structure } = this.host.document();
    element<HTMLButtonElement>('resizeToSelection').disabled = structure.selection === null;
    this.panel.hidden = false;
    this.before.copy(this.host.view);
    this.host.showAll(this.panel.getBoundingClientRect());
    this.set({ x: 0, y: 0, width, height });
    this.host.changed();
  }

  private set(area: Rect): void {
    this.area = area;
    this.show();
    this.host.requestFrame();
  }

  private show(): void {
    if (!this.area) return;
    this.widthInput.value = String(this.area.width);
    this.heightInput.value = String(this.area.height);
  }

  private apply(): void {
    const { area, host } = this;
    if (!area || this.busy) return;
    if (![this.widthInput, this.heightInput].every((input) => input.reportValidity())) return;
    const document = host.document();
    this.close();
    if (area.x === 0 && area.y === 0 && area.width === document.width && area.height === document.height) {
      return;
    }
    document.resize(area);
    host.changed();
  }

  private cancel(): void {
    this.host.view.copy(this.before);
    this.close();
  }

  private close(): void {
    this.area = null;
    this.drag = null;
    this.panel.hidden = true;
    this.host.changed();
  }

  /** 1 つの軸について、枠の始まりと長さを決める。moving なら枠ごと動かす。side は動かす辺で、paper は元の紙の長さ */
  private slide(moving: boolean, side: number, delta: number, start: number, length: number, paper: number): [number, number] {
    const near = SNAP * devicePixelRatio / this.host.view.zoom;
    const snap = (value: number) => ([0, paper].find((edge) => Math.abs(edge - value) < near) ?? Math.round(value));
    const { maxSize } = this.host.renderer;
    if (moving) {
      const moved = snap(start + delta);
      // 始まりの辺が吸い付かなければ、終わりの辺を試す
      return [moved === 0 || moved === paper ? moved : snap(start + delta + length) - length, length];
    }
    if (side === 0) return [start, length];
    if (side > 0) return [start, Math.min(maxSize, Math.max(1, snap(start + length + delta) - start))];
    const stop = start + length;
    const next = Math.min(maxSize, Math.max(1, stop - snap(start + delta)));
    return [stop - next, next];
  }

  /** つまみの、画面での位置(CSS ピクセル) */
  private at({ x, y }: Grip): Point {
    const { x: left, y: top, width, height } = this.area!;
    const p = this.host.view.toScreen({ x: left + (width * (x + 1)) / 2, y: top + (height * (y + 1)) / 2 });
    return { x: p.x / devicePixelRatio, y: p.y / devicePixelRatio };
  }

  private gripAt(screen: Point): Grip {
    const found = GRIPS
      .map((grip) => {
        const { x, y } = this.at(grip);
        return { grip, far: Math.hypot(x - screen.x / devicePixelRatio, y - screen.y / devicePixelRatio) };
      })
      .filter(({ far }) => far < REACH)
      .sort((a, b) => a.far - b.far)[0];
    return found?.grip ?? { x: 0, y: 0 };
  }
}
