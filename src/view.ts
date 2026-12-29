export interface Point {
  x: number;
  y: number;
}

export interface Rect extends Point {
  width: number;
  height: number;
}

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 32;

/**
 * 紙を画面のどこにどう映すか。座標はどちらも実ピクセル。
 *   画面 = zoom * 回転(angle) * 左右反転(flip) * 紙 + (x, y)
 */
export class View {
  zoom = 1;
  /** ラジアン。画面上で時計回りが正 */
  angle = 0;
  flip = false;
  private x = 0;
  private y = 0;

  copy(from: View): this {
    this.zoom = from.zoom;
    this.angle = from.angle;
    this.flip = from.flip;
    this.x = from.x;
    this.y = from.y;
    return this;
  }

  toScreen(p: Point): Point {
    const m = this.matrix();
    return { x: m.a * p.x + m.c * p.y + m.x, y: m.b * p.x + m.d * p.y + m.y };
  }

  toPaper(p: Point): Point {
    const { axisX, axisY, origin } = this.inverse();
    return {
      x: p.x * axisX.x + p.y * axisY.x + origin.x,
      y: p.x * axisX.y + p.y * axisY.y + origin.y,
    };
  }

  /** 画面上の向きを紙の上の向きに直す。長さは変えない */
  toPaperDirection(v: Point): Point {
    const { axisX, axisY } = this.inverse();
    return {
      x: (v.x * axisX.x + v.y * axisY.x) * this.zoom,
      y: (v.x * axisX.y + v.y * axisY.y) * this.zoom,
    };
  }

  /** 画面座標から紙の座標への変換を、x・y 軸の行き先と原点で表す */
  inverse(): { axisX: Point; axisY: Point; origin: Point } {
    const { a, b, c, d, x, y } = this.matrix();
    const det = a * d - b * c;
    const axisX = { x: d / det, y: -b / det };
    const axisY = { x: -c / det, y: a / det };
    return {
      axisX,
      axisY,
      origin: { x: -(x * axisX.x + y * axisY.x), y: -(x * axisX.y + y * axisY.y) },
    };
  }

  pan(dx: number, dy: number): void {
    this.x += dx;
    this.y += dy;
  }

  /** 紙の左上が (x, y) に変わっても、絵を画面の同じ所に映す */
  shiftOrigin({ x, y }: Point): void {
    const { a, b, c, d } = this.matrix();
    this.pan(a * x + c * y, b * x + d * y);
  }

  /** 画面上の pivot に映っている点を動かさずに、倍率と角度を変える */
  transformAt(pivot: Point, zoom: number, angle: number): void {
    const fixed = this.exactPaper(pivot);
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
    this.angle = normalizeAngle(angle);
    this.moveTo(fixed, pivot);
  }

  /** 画面上の見た目を、pivot を通る縦線で左右反転する */
  flipAt(pivot: Point): void {
    const fixed = this.exactPaper(pivot);
    this.flip = !this.flip;
    this.angle = normalizeAngle(-this.angle);
    this.moveTo(fixed, pivot);
  }

  /** 紙全体が area に収まるようにし、回転を戻す */
  fit(width: number, height: number, area: Rect): void {
    const zoom = Math.min(area.width / width, area.height / height) * 0.95;
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
    this.angle = 0;
    this.moveTo(
      { x: width / 2, y: height / 2 },
      { x: area.x + area.width / 2, y: area.y + area.height / 2 },
    );
  }

  private moveTo(paper: Point, screen: Point): void {
    const { a, b, c, d } = this.matrix();
    this.x = screen.x - (a * paper.x + c * paper.y);
    this.y = screen.y - (b * paper.x + d * paper.y);
  }

  private matrix(): { a: number; b: number; c: number; d: number; x: number; y: number } {
    const cos = Math.cos(this.angle) * this.zoom;
    const sin = Math.sin(this.angle) * this.zoom;
    const sign = this.flip ? -1 : 1;
    // 回転していなければ実ピクセルに揃え、等倍の線をにじませない
    const snap = this.angle === 0 ? Math.round : (v: number) => v;
    return { a: cos * sign, b: sin * sign, c: -sin, d: cos, x: snap(this.x), y: snap(this.y) };
  }

  /** 画素に揃える前の位置で求める。揃えた値を使うと、操作のたびにずれがたまる */
  private exactPaper(p: Point): Point {
    const { x: sx, y: sy } = this.matrix();
    return this.toPaper({ x: p.x + sx - this.x, y: p.y + sy - this.y });
  }
}

/** -π〜π に収め、水平に近ければ 0 に揃える */
function normalizeAngle(angle: number): number {
  const wrapped = angle - Math.PI * 2 * Math.round(angle / (Math.PI * 2));
  return Math.abs(wrapped) < 1e-6 ? 0 : wrapped;
}
