import { View, type Point } from './view';

type Mode = 'pan' | 'zoom' | 'rotate';

export interface NavigationHost {
  canvas: HTMLCanvasElement;
  view: View;
  /** 描いている最中は表示を動かさない */
  isBusy(): boolean;
  changed(): void;
  /** 指で軽くたたいたときにすること。本数ごと */
  taps: Readonly<Record<number, (() => void) | undefined>>;
}

const SNAP = (3 * Math.PI) / 180;
/** 2 本指の操作で、拡大や移動のついでに回ってしまわないための遊び */
const TOUCH_ROTATION_SLACK = (8 * Math.PI) / 180;
/** 指を付けてから全部離すまでがこれより短く、ほとんど動いていなければ、たたいたとみなす */
const TAP_TIME = 350; // ms
const TAP_DISTANCE = 12; // CSS ピクセル

/**
 * 表示の移動・拡大・回転。listenPointer より先に登録し、操作に使ったイベントは渡さない。
 * どの操作も始めた時点の表示を基準に計算し、誤差をためない。
 */
export class Navigation {
  private readonly keys = new Set<string>();
  private drag: { pointerId: number; mode: Mode; from: Point; start: View } | null = null;
  private readonly touches = new Map<number, Point>();
  private pinch: { a: number; b: number; from: [Point, Point]; start: View; turned: boolean } | null = null;
  /** たたいたかもしれない指。最初の 1 本が付いたときから数える */
  private tap: { time: number; from: Map<number, Point>; start: View } | null = null;
  /**
   * 最後にペンが画面に付いていた時刻。
   * 時刻はすべて、処理した時ではなく操作した時で比べる。混んでいて処理が遅れても、判定が変わらない
   */
  private lastPen = -Infinity;

  constructor(private readonly host: NavigationHost, private readonly setCursor: (cursor: string | null) => void) {
    const { canvas } = host;
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerup', (e) => {
      this.onUp(e);
      this.finishTap(e.timeStamp);
    });
    canvas.addEventListener('pointercancel', (e) => {
      if (e.pointerType === 'touch') this.tap = null;
      this.onUp(e);
    });
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.updateCursor();
    });
  }

  private point(e: MouseEvent): Point {
    const { canvas } = this.host;
    const rect = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (canvas.width / rect.width),
      y: (e.clientY - rect.top) * (canvas.height / rect.height),
    };
  }

  /** 修飾キーから決まる操作。スペースを押していなければ null */
  private get mode(): Mode | null {
    if (!this.keys.has('Space')) return null;
    if (this.keys.has('Shift')) return 'rotate';
    if (this.keys.has('Control')) return 'zoom';
    return 'pan';
  }

  private onDown(e: PointerEvent): void {
    if (e.pointerType === 'touch') {
      this.touchDown(e);
      return;
    }
    if (e.pointerType === 'pen') {
      this.lastPen = e.timeStamp;
      this.pinch = null; // 描いている間に手がずれた分だけ、描き終えたときに表示が跳ばないようにする
    }
    if (this.host.isBusy() || this.drag) return;
    const mode = e.button === 1 ? 'pan' : e.button === 0 ? this.mode : null;
    if (!mode) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.host.canvas.setPointerCapture(e.pointerId);
    this.drag = { pointerId: e.pointerId, mode, from: this.point(e), start: new View().copy(this.host.view) };
    this.updateCursor();
  }

  private onMove(e: PointerEvent): void {
    if (e.pointerType === 'touch') {
      this.touchMove(e);
      return;
    }
    if (e.pointerType === 'pen' && e.buttons !== 0) this.lastPen = e.timeStamp;
    if (this.drag?.pointerId !== e.pointerId) return;
    e.stopImmediatePropagation();
    const { mode, from, start } = this.drag;
    const { view, canvas } = this.host;
    const to = this.point(e);
    view.copy(start);
    if (mode === 'pan') {
      view.pan(to.x - from.x, to.y - from.y);
    } else if (mode === 'zoom') {
      view.transformAt(from, start.zoom * Math.exp((to.x - from.x) / (200 * devicePixelRatio)), start.angle);
    } else {
      const center = { x: canvas.width / 2, y: canvas.height / 2 };
      const turn = Math.atan2(to.y - center.y, to.x - center.x) - Math.atan2(from.y - center.y, from.x - center.x);
      view.transformAt(center, start.zoom, snapAngle(start.angle + turn));
    }
    this.host.changed();
  }

  private onUp(e: PointerEvent): void {
    if (e.pointerType === 'pen') this.lastPen = e.timeStamp;
    this.touches.delete(e.pointerId);
    if (this.pinch && (e.pointerId === this.pinch.a || e.pointerId === this.pinch.b)) this.pinch = null;
    if (this.drag?.pointerId !== e.pointerId) return;
    e.stopImmediatePropagation();
    this.drag = null;
    this.updateCursor();
  }

  private touchDown(e: PointerEvent): void {
    if (this.host.isBusy()) return;
    if (this.touches.size === 0) {
      this.tap = { time: e.timeStamp, from: new Map(), start: new View().copy(this.host.view) };
    }
    this.tap?.from.set(e.pointerId, this.point(e));
    this.touches.set(e.pointerId, this.point(e));
    if (this.touches.size !== 2) {
      this.pinch = null; // 3 点以上は手のひらの可能性が高い
      return;
    }
    const [[a, pa], [b, pb]] = this.touches;
    this.pinch = { a, b, from: [pa, pb], start: new View().copy(this.host.view), turned: false };
  }

  private touchMove(e: PointerEvent): void {
    const point = this.point(e);
    const from = this.tap?.from.get(e.pointerId);
    if (from && Math.hypot(point.x - from.x, point.y - from.y) > TAP_DISTANCE * devicePixelRatio) this.tap = null;
    if (!this.touches.has(e.pointerId)) return;
    this.touches.set(e.pointerId, point);
    if (!this.pinch || this.host.isBusy()) return;
    const { a, b, from: [a0, b0], start } = this.pinch;
    const a1 = this.touches.get(a)!;
    const b1 = this.touches.get(b)!;
    const scale = Math.hypot(b1.x - a1.x, b1.y - a1.y) / Math.max(1, Math.hypot(b0.x - a0.x, b0.y - a0.y));
    let turn = Math.atan2(b1.y - a1.y, b1.x - a1.x) - Math.atan2(b0.y - a0.y, b0.x - a0.x);
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    if (Math.abs(turn) > TOUCH_ROTATION_SLACK) this.pinch.turned = true;

    const middle0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
    const { view } = this.host;
    view.copy(start);
    view.transformAt(
      middle0,
      start.zoom * scale,
      this.pinch.turned ? snapAngle(start.angle + turn) : start.angle,
    );
    view.pan((a1.x + b1.x) / 2 - middle0.x, (a1.y + b1.y) / 2 - middle0.y);
    this.host.changed();
  }

  /** 全部の指が離れたときに、何本でたたいたのかを調べる */
  private finishTap(now: number): void {
    if (!this.tap || this.touches.size > 0) return;
    const { time, from, start } = this.tap;
    this.tap = null;
    const action = this.host.taps[from.size];
    if (!action || now - time > TAP_TIME || this.lastPen > time) return;
    // たたいた拍子にわずかに動いた表示を戻す
    this.host.view.copy(start);
    this.host.changed();
    action();
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault(); // Ctrl+ホイールでページ自体が拡大するのも防ぐ
    if (this.host.isBusy() || this.drag) return;
    const pixels = e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 33 : 1);
    // タッチパッドのピンチは ctrlKey 付きの細かい値で届く
    const speed = e.ctrlKey && Math.abs(pixels) < 50 ? 0.01 : 0.002;
    const { view } = this.host;
    view.transformAt(this.point(e), view.zoom * Math.exp(-pixels * speed), view.angle);
    this.host.changed();
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;
    const key = e.code === 'Space' ? 'Space' : e.key;
    if (!['Space', 'Shift', 'Control'].includes(key)) return;
    if (key === 'Space') e.preventDefault(); // ボタンが押されるのを防ぐ
    if (down) this.keys.add(key);
    else this.keys.delete(key);
    this.updateCursor();
  }

  private updateCursor(): void {
    const mode = this.drag?.mode ?? this.mode;
    this.setCursor(mode && {
      pan: this.drag ? 'grabbing' : 'grab',
      zoom: 'ew-resize',
      rotate: 'crosshair',
    }[mode]);
  }
}

/** 水平・垂直の近くではぴったり揃える */
function snapAngle(angle: number): number {
  const quarter = Math.round(angle / (Math.PI / 2)) * (Math.PI / 2);
  return Math.abs(angle - quarter) < SNAP ? quarter : angle;
}
