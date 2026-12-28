import { StrokePath, type PathParams, type Sample } from '../stroke';
import type { Brush, BrushContext, Color, LineEnd, MarkOptions, Params, Sampled, Stamp, StrokePoint, Values } from './api';
import { MarkWriter, type Marks } from './marks';
import type { WetCanvas } from './wet-canvas';

/** 1 回の step でこれを超えて描いたら、暴走とみなして止める */
const MAX_MARKS_PER_STEP = 2000;
/** 間隔が狭すぎてスタンプが際限なく増えるのを防ぐ(px) */
const MIN_SPACING = 0.25;

export interface BrushSetup {
  path: PathParams;
  size: number;
  color: Color;
  params: Values<Params>;
  /** 同じ値なら、乱数も同じ並びになる */
  seed: number;
  /** sampling: true のブラシにだけ必要 */
  canvas?: WetCanvas;
}

/**
 * 入力をブラシに通して、描くべき印の列にする。
 *
 * 線の末尾は後続の入力で形が変わるので、毎フレーム仮に描いて捨てる。そのとき拡張の状態が
 * 進んでしまわないよう、確定部まで進めた Runner の複製に末尾を描かせる。
 */
export class BrushStroke {
  private readonly path: StrokePath;
  private readonly runner: Runner;
  private readonly committed = new MarkWriter();
  private readonly tail = new MarkWriter();

  constructor(brush: Brush, private readonly setup: BrushSetup) {
    this.path = new StrokePath(setup.path);
    this.runner = new Runner(brush, setup);
  }

  add(sample: Sample): void {
    this.path.add(sample);
  }

  /** 新たに確定した印と、次の update で描き直す仮の末尾 */
  update(): { committed: Marks; tail: Marks } {
    const { committed, tail } = this.path.update();
    this.runner.feed(committed, this.committed.reset());
    const { canvas } = this.setup;
    canvas?.begin();
    this.runner.fork().feed(tail, this.tail.reset());
    canvas?.rollback();
    return { committed: this.committed, tail: this.tail };
  }

  /** ペンを離したとき。まだ確定していない残り全部 */
  finish(): Marks {
    this.runner.feed(this.path.finish(), this.committed.reset());
    return this.committed;
  }
}

/** 線の上を順に進みながら、拡張の step を呼ぶ */
class Runner {
  private state: unknown = undefined;
  private seed: number;
  private index = 0;
  /** 直前に step を呼んだ点 */
  private prev: StrokePoint | null = null;
  /** 直前に受け取った点。間隔を指定するブラシでは、ここから先を補間する */
  private last: StrokePoint | null = null;
  /** 次に step を呼ぶ道のり */
  private next = 0;

  private out!: MarkWriter;
  private point!: StrokePoint;
  private limit = 0;
  private readonly context: BrushContext<Params>;

  constructor(private readonly brush: Brush, private readonly setup: BrushSetup, from?: Runner) {
    this.seed = from ? from.seed : setup.seed;
    this.context = {
      size: setup.size,
      color: setup.color,
      params: setup.params,
      random: () => this.random(),
    };
    if (from) {
      this.state = structuredClone(from.state);
      this.index = from.index;
      this.prev = from.prev;
      this.last = from.last;
      this.next = from.next;
    } else {
      this.state = brush.state?.(this.context);
    }
  }

  fork(): Runner {
    return new Runner(this.brush, this.setup, this);
  }

  feed(points: readonly StrokePoint[], out: MarkWriter): void {
    this.out = out;
    for (const point of points) {
      if (this.brush.spacing === undefined) {
        this.step(point);
        continue;
      }
      const from = this.last ?? point;
      while (this.next <= point.distance) {
        const length = point.distance - from.distance;
        this.step(length > 0 ? between(from, point, (this.next - from.distance) / length) : point);
        this.next += this.spacing(this.point);
      }
      this.last = point;
    }
  }

  private spacing(point: StrokePoint): number {
    const { spacing } = this.brush;
    const { size, params } = this.setup;
    const value = typeof spacing === 'function' ? spacing({ point, size, params }) : spacing!;
    if (!Number.isFinite(value)) throw new Error(`spacing が数値になっていません(${value})`);
    return Math.max(MIN_SPACING, value);
  }

  private step(point: StrokePoint): void {
    this.point = point;
    this.limit = this.out.count + MAX_MARKS_PER_STEP;
    this.brush.step({
      ...this.context,
      point,
      prev: this.prev,
      index: this.index,
      state: this.state,
      line: this.line,
      stamp: this.stamp,
      sample: this.sample,
    });
    this.prev = point;
    this.index++;
  }

  private readonly line = (from: LineEnd, to: LineEnd, options?: MarkOptions): void => {
    this.checkLimit();
    this.out.line(from, to, options, this.setup.color, this.random());
    this.setup.canvas?.paint(
      from.x, from.y, from.size, from.opacity ?? 1,
      to.x, to.y, to.size, to.opacity ?? 1,
      options?.color ?? this.setup.color,
    );
  };

  private readonly stamp = (stamp: Stamp): void => {
    this.checkLimit();
    this.out.stamp(stamp, this.point.distance, this.setup.color, this.random());
    const { x, y, size, opacity = 1, color = this.setup.color } = stamp;
    this.setup.canvas?.paint(x, y, size, opacity, x, y, size, opacity, color);
  };

  private readonly sample = ({ x, y, size }: { x: number; y: number; size: number }): Sampled => {
    const { canvas } = this.setup;
    if (!canvas) throw new Error('sample() を使うには、ブラシの定義に sampling: true が必要です');
    if (!Number.isFinite(x + y + size)) throw new Error('sample に数値でない値(NaN か無限大)が渡されました');
    return canvas.sample(x, y, size);
  };

  private checkLimit(): void {
    if (this.out.count >= this.limit) {
      throw new Error(`1 回の step で描けるのは ${MAX_MARKS_PER_STEP} 個までです`);
    }
  }

  /** mulberry32。状態が数値 1 つなので、複製して仮の末尾を描ける */
  private random(): number {
    this.seed = (this.seed + 0x6d2b79f5) | 0;
    let t = Math.imul(this.seed ^ (this.seed >>> 15), 1 | this.seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

function between(a: StrokePoint, b: StrokePoint, t: number): StrokePoint {
  const at = (x: number, y: number) => x + (y - x) * t;
  return {
    x: at(a.x, b.x),
    y: at(a.y, b.y),
    pressure: at(a.pressure, b.pressure),
    size: at(a.size, b.size),
    angle: b.angle, // a から b へは直線なので、向きは b のもの
    distance: at(a.distance, b.distance),
    speed: at(a.speed, b.speed),
    time: at(a.time, b.time),
    tiltX: at(a.tiltX, b.tiltX),
    tiltY: at(a.tiltY, b.tiltY),
  };
}
