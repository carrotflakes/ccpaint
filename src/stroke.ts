import type { StrokePoint } from './extension/api';

/**
 * ペンの生サンプル列を、なめらかな曲線の上の点列に変換する。GPU にも DOM にも依存しない。
 *
 *   生サンプル → 補正(局所 2 次回帰) → 曲線補間(Catmull-Rom) → 太さ(筆圧・入り抜き) → 点列
 *
 * 補正は前後のサンプルを両方使うので、線がペン先から遅れない。その代わり末尾は後続の入力で
 * 形が変わるため、線を「確定部」と毎フレーム描き直す「仮の末尾」に分けて返す。
 */

export interface Sample {
  x: number;
  y: number;
  /** 0〜1 */
  pressure: number;
  /** 発生時刻(ミリ秒) */
  time: number;
  /** ペンの倒れている方向と量(紙の座標系、長さ 0〜1) */
  tiltX: number;
  tiltY: number;
}

export interface PathParams {
  /** 筆圧最大時の直径(px) */
  size: number;
  /** 筆圧ゼロ時の直径の割合(0〜1) */
  minSize: number;
  /** 筆圧カーブの指数。1 で線形、大きいほど強く押さないと太くならない */
  pressureGamma: number;
  /** 手ぶれ補正で参照する前後の距離(px)。0 で補正なし */
  smoothRadius: number;
  /** 入り・抜きの長さ(px) */
  taperIn: number;
  taperOut: number;
  /**
   * 画面の 1px が紙の何 px にあたるか(= 1 / 表示倍率)。
   * 手の揺れは画面上で一定なので、それを均す距離はこれに比例させる。
   */
  unit: number;
}

/** 画面上でこれ未満しか動いていないサンプルは直前のものにまとめる(px) */
const MIN_SAMPLE_DISTANCE = 0.5;

type Point = Pick<Sample, 'x' | 'y' | 'pressure'>;

interface RawPoint extends Sample {
  /** 始点からの道のり */
  s: number;
}

/** 補正後の節点 */
interface Node extends Sample {
  /** 画面の px / ミリ秒 */
  speed: number;
}

interface PathPoint extends Node {
  /** 補正後の曲線に沿った始点からの道のり */
  s: number;
  angle: number;
}

export class StrokePath {
  private raw: RawPoint[] = [];

  /** 後続の入力で変わることのない節点 */
  private finalNodes: Node[] = [];
  /** 次に節点候補として調べる raw の添字 */
  private nextRaw = 0;
  private lastNodeS = -Infinity;

  /** 確定済み(= 呼び出し元に渡し終えた)の区間数と、その終端 */
  private committedSpans = 0;
  private committedEnd: PathPoint | null = null;

  private readonly pressureRadius: number;
  private readonly cutoff: number;
  private readonly nodeSpacing: number;

  constructor(private readonly params: PathParams) {
    const { smoothRadius, unit } = params;
    this.pressureRadius = Math.min(40 * unit, Math.max(6 * unit, smoothRadius * 0.5));
    this.cutoff = Math.max(smoothRadius, this.pressureRadius);
    this.nodeSpacing = Math.max(unit, smoothRadius / 8);
  }

  add(sample: Sample): void {
    const last = this.raw[this.raw.length - 1];
    if (!last) {
      this.raw.push({ ...sample, s: 0 });
      return;
    }
    const d = Math.hypot(sample.x - last.x, sample.y - last.y);
    if (d < MIN_SAMPLE_DISTANCE * this.params.unit) {
      // その場で押し込んだら太らせる。離すときの筆圧低下で細らせはしない
      last.pressure = Math.max(last.pressure, sample.pressure);
      return;
    }
    this.raw.push({ ...sample, s: last.s + d });
  }

  /** 新たに確定した点と、その続きの仮の末尾を返す */
  update(): { committed: StrokePoint[]; tail: StrokePoint[] } {
    if (this.raw.length === 0) return { committed: [], tail: [] };
    this.finalizeNodes();

    const committed: StrokePoint[] = [];
    const spans = this.buildSpans();
    const length = endOf(spans)?.s ?? 0;
    const { taperIn, taperOut } = this.params;
    // 仮の末尾は後で縮むことがあるので、抜きの範囲に余裕を持たせる
    const reserve = taperOut > 0 ? taperOut * 1.1 + 4 * this.params.unit : 0;
    if (length >= 2 * Math.max(taperIn, taperOut) + reserve) {
      // 区間 k の形は節点 k-1〜k+2 で決まる
      while (this.committedSpans + 2 < this.finalNodes.length) {
        const span = spans[0];
        const end = span[span.length - 1];
        if (length - end.s < reserve) break;
        this.emit(span, length, false, committed);
        this.committedEnd = end;
        this.committedSpans++;
        spans.shift();
      }
    }

    const tail: StrokePoint[] = [];
    // 線の始点だけは、どの区間の終点でもないので忘れずに含める
    spans.forEach((span, i) => this.emit(span, length, false, tail, this.committedSpans + i === 0));
    return { committed, tail };
  }

  /** ペンを離したとき。まだ確定していない残り全部を、抜きを付けて返す */
  finish(): StrokePoint[] {
    const out: StrokePoint[] = [];
    if (this.raw.length === 0) return out;
    this.finalizeNodes();
    const spans = this.buildSpans();
    const length = endOf(spans)?.s ?? this.committedEnd?.s ?? 0;
    spans.forEach((span, i) => this.emit(span, length, true, out, this.committedSpans + i === 0));
    return out;
  }

  private finalizeNodes(): void {
    const total = this.raw[this.raw.length - 1].s;
    while (this.nextRaw < this.raw.length - 1) {
      const point = this.raw[this.nextRaw];
      if (total - point.s <= this.cutoff) break;
      if (point.s - this.lastNodeS >= this.nodeSpacing) {
        this.finalNodes.push(this.smoothAt(this.nextRaw));
        this.lastNodeS = point.s;
      }
      this.nextRaw++;
    }
  }

  /** 未確定の区間を曲線の点列として作る。各区間の先頭は直前の区間の終点と同じ点 */
  private buildSpans(): PathPoint[][] {
    const raw = this.raw;
    const nodes = this.finalNodes.slice(Math.max(0, this.committedSpans - 1));
    // nodes の中で、次に描く区間の始点にあたる添字
    const first = this.committedSpans > 0 ? 1 : 0;
    let lastS = this.lastNodeS;
    for (let i = this.nextRaw; i < raw.length; i++) {
      if (i === raw.length - 1 || raw[i].s - lastS >= this.nodeSpacing) {
        nodes.push(this.smoothAt(i));
        lastS = raw[i].s;
      }
    }

    let prev: PathPoint = this.committedEnd ?? { ...nodes[0], s: 0, angle: 0 };
    if (nodes.length === 1) return [[prev]];

    const spans: PathPoint[][] = [];
    for (let k = first; k + 1 < nodes.length; k++) {
      const p1 = nodes[k];
      const p2 = nodes[k + 1];
      const p0 = nodes[k - 1] ?? reflect(p1, p2);
      const p3 = nodes[k + 2] ?? reflect(p2, p1);
      const chord = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const radius = this.radiusFor(Math.max(p1.pressure, p2.pressure));
      const step = Math.min(6, Math.max(2, radius * 0.1));
      const count = Math.min(128, Math.max(1, Math.ceil(chord / step)));
      const span: PathPoint[] = [prev];
      for (let i = 1; i <= count; i++) {
        const u = i / count;
        const q = i === count ? p2 : catmullRom(p0, p1, p2, p3, u);
        const dx = q.x - prev.x;
        const dy = q.y - prev.y;
        const d = Math.hypot(dx, dy);
        prev = {
          x: q.x,
          y: q.y,
          pressure: q.pressure,
          time: p1.time + (p2.time - p1.time) * u,
          speed: p1.speed + (p2.speed - p1.speed) * u,
          tiltX: p1.tiltX + (p2.tiltX - p1.tiltX) * u,
          tiltY: p1.tiltY + (p2.tiltY - p1.tiltY) * u,
          s: prev.s + d,
          angle: d > 1e-6 ? Math.atan2(dy, dx) : prev.angle,
        };
        span.push(prev);
      }
      spans.push(span);
    }
    // 始点には手前がないので、最初に進む向きを使う
    if (!this.committedEnd) spans[0][0].angle = spans[0][1].angle;
    return spans;
  }

  /** 区間の点を出す。先頭は直前の区間の終点と同じなので、withStart のときだけ含める */
  private emit(span: PathPoint[], length: number, ended: boolean, out: StrokePoint[], withStart = this.committedSpans === 0): void {
    // 短い線では入りと抜きを半分ずつに縮める。長さ 0(点を打つ)なら縮めず丸い点になる
    const taperIn = Math.min(this.params.taperIn, length / 2);
    const taperOut = ended ? Math.min(this.params.taperOut, length / 2) : 0;
    for (let i = withStart ? 0 : 1; i < span.length; i++) {
      const p = span[i];
      out.push({
        x: p.x,
        y: p.y,
        pressure: p.pressure,
        size: 2 * this.radiusFor(p.pressure) * taper(p.s, taperIn) * taper(length - p.s, taperOut),
        angle: p.angle,
        distance: p.s,
        speed: p.speed,
        time: p.time - this.raw[0].time,
        tiltX: p.tiltX,
        tiltY: p.tiltY,
      });
    }
  }

  private radiusFor(pressure: number): number {
    const { size, minSize, pressureGamma } = this.params;
    return (size / 2) * (minSize + (1 - minSize) * Math.pow(pressure, pressureGamma));
  }

  /**
   * raw[i] の位置を、前後 smoothRadius 以内のサンプルへの重み付き 2 次回帰で求める。
   * 単純な平均と違い曲率が残るので、小さな丸が縮みにくい。
   */
  private smoothAt(i: number): Node {
    const raw = this.raw;
    const center = raw[i];
    const radius = this.params.smoothRadius;
    let { x, y } = center;

    if (radius > 0) {
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0;
      let x0 = 0, x1 = 0, x2 = 0;
      let y0 = 0, y1 = 0, y2 = 0;
      forEachWithin(raw, i, radius, (j, u, w) => {
        const dx = raw[j].x - center.x;
        const dy = raw[j].y - center.y;
        const wu = w * u;
        const wu2 = wu * u;
        s0 += w; s1 += wu; s2 += wu2; s3 += wu2 * u; s4 += wu2 * u * u;
        x0 += w * dx; x1 += wu * dx; x2 += wu2 * dx;
        y0 += w * dy; y1 += wu * dy; y2 += wu2 * dy;
      });
      // サンプルが疎なときに解が不安定にならないよう、1 次と 2 次の係数をわずかに抑える
      const ridge = 1e-4 * s0;
      const a = s2 + ridge;
      const c = s4 + ridge;
      const c0 = a * c - s3 * s3;
      const c1 = s2 * s3 - s1 * c;
      const c2 = s1 * s3 - s2 * a;
      const det = s0 * c0 + s1 * c1 + s2 * c2;
      if (det > 1e-12 * s0 * s0 * s0) {
        x += (x0 * c0 + x1 * c1 + x2 * c2) / det;
        y += (y0 * c0 + y1 * c1 + y2 * c2) / det;
      }
    }

    // 筆圧は 1 次回帰。端での追従を保ちつつ段差をならす。傾きは単純な平均で足りる
    let s0 = 0, s1 = 0, s2 = 0, p0 = 0, p1 = 0, tiltX = 0, tiltY = 0;
    let first = i, last = i;
    forEachWithin(raw, i, this.pressureRadius, (j, u, w) => {
      const p = raw[j];
      s0 += w; s1 += w * u; s2 += w * u * u;
      p0 += w * p.pressure; p1 += w * u * p.pressure;
      tiltX += w * p.tiltX; tiltY += w * p.tiltY;
      first = Math.min(first, j); last = Math.max(last, j);
    });
    s2 += 1e-3 * s0;
    const pressure = (p0 * s2 - p1 * s1) / (s0 * s2 - s1 * s1);

    // 近くにサンプルがないほど速い線では、隣の点から測る
    if (first === last) first = Math.max(0, i - 1);
    const elapsed = raw[last].time - raw[first].time;
    const speed = elapsed > 0 ? (raw[last].s - raw[first].s) / elapsed / this.params.unit : 0;

    return { x, y, pressure: clamp01(pressure), time: center.time, speed, tiltX: tiltX / s0, tiltY: tiltY / s0 };
  }
}

/** u は中心からの符号付き距離(±1 に正規化)、w は重み */
function forEachWithin(
  raw: readonly RawPoint[],
  i: number,
  radius: number,
  visit: (j: number, u: number, w: number) => void,
): void {
  const center = raw[i].s;
  const at = (j: number) => {
    const u = (raw[j].s - center) / radius;
    if (Math.abs(u) >= 1) return false;
    const k = 1 - u * u;
    // ゆっくり動かした所にサンプルが集中しても偏らないよう、受け持つ長さを掛ける
    const before = raw[j - 1]?.s ?? raw[j].s;
    const after = raw[j + 1]?.s ?? raw[j].s;
    visit(j, u, k * k * k * Math.max(after - before, 1e-3));
    return true;
  };
  at(i);
  for (let j = i - 1; j >= 0 && at(j); j--);
  for (let j = i + 1; j < raw.length && at(j); j++);
}

function endOf(spans: PathPoint[][]): PathPoint | undefined {
  const span = spans[spans.length - 1];
  return span?.[span.length - 1];
}

function reflect(a: Point, b: Point): Point {
  return { x: 2 * a.x - b.x, y: 2 * a.y - b.y, pressure: a.pressure };
}

/** centripetal Catmull-Rom。間隔が不揃いでも輪や尖りができにくい */
function catmullRom(p0: Point, p1: Point, p2: Point, p3: Point, u: number): Point {
  const knot = (a: Point, b: Point) => Math.max(1e-3, Math.sqrt(Math.hypot(b.x - a.x, b.y - a.y)));
  const t1 = knot(p0, p1);
  const t2 = t1 + knot(p1, p2);
  const t3 = t2 + knot(p2, p3);
  const t = t1 + (t2 - t1) * u;
  const at = (v0: number, v1: number, v2: number, v3: number) => {
    const a1 = (v0 * (t1 - t) + v1 * t) / t1;
    const a2 = (v1 * (t2 - t) + v2 * (t - t1)) / (t2 - t1);
    const a3 = (v2 * (t3 - t) + v3 * (t - t2)) / (t3 - t2);
    const b1 = (a1 * (t2 - t) + a2 * t) / t2;
    const b2 = (a2 * (t3 - t) + a3 * (t - t1)) / (t3 - t1);
    return (b1 * (t2 - t) + b2 * (t - t1)) / (t2 - t1);
  };
  const pressure = at(p0.pressure, p1.pressure, p2.pressure, p3.pressure);
  return {
    x: at(p0.x, p1.x, p2.x, p3.x),
    y: at(p0.y, p1.y, p2.y, p3.y),
    pressure: Math.min(
      Math.max(pressure, Math.min(p1.pressure, p2.pressure)),
      Math.max(p1.pressure, p2.pressure),
    ),
  };
}

/** 端で 0、length 離れると 1。先端が鋭く見えるよう、端は直線的に立ち上げる */
function taper(distance: number, length: number): number {
  if (length <= 0) return 1;
  const t = clamp01(distance / length);
  return t * (2 - t);
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}
