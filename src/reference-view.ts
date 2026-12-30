import type { Point } from './view';

const MOST_ZOOM = 16;

/** 資料の画像を、窓のどこにどう映すか。長さは窓の実ピクセル。画像が窓の外へ出て見失わないようにする */
export class ReferenceView {
  zoom = 1;
  x = 0;
  y = 0;
  /** 窓の大きさが変わっても、全体が映るようにし続けるか */
  private fitted = true;
  private image = { width: 1, height: 1 };
  private box = { width: 1, height: 1 };

  setImage(width: number, height: number): void {
    this.image = { width, height };
    this.fit();
  }

  setBox(width: number, height: number): void {
    // 真ん中に映っている所を、真ん中に保つ
    this.x += (width - this.box.width) / 2;
    this.y += (height - this.box.height) / 2;
    this.box = { width, height };
    if (this.fitted) this.fit();
    else this.keep();
  }

  fit(): void {
    this.zoom = this.least;
    this.fitted = true;
    this.keep();
  }

  pan(dx: number, dy: number): void {
    this.x += dx;
    this.y += dy;
    this.keep();
  }

  /** pivot に映っている所を動かさずに、倍率を変える */
  zoomAt(pivot: Point, zoom: number): void {
    const least = Math.min(1, this.least);
    const next = Math.min(MOST_ZOOM, Math.max(least, zoom));
    this.x = pivot.x - ((pivot.x - this.x) / this.zoom) * next;
    this.y = pivot.y - ((pivot.y - this.y) / this.zoom) * next;
    this.zoom = next;
    this.fitted = false;
    this.keep();
  }

  /** 窓の座標に映っている画素。画像の外なら null */
  pixelAt(p: Point): Point | null {
    const x = Math.floor((p.x - this.x) / this.zoom);
    const y = Math.floor((p.y - this.y) / this.zoom);
    return x >= 0 && y >= 0 && x < this.image.width && y < this.image.height ? { x, y } : null;
  }

  /** 全体が収まる倍率 */
  private get least(): number {
    return Math.min(this.box.width / this.image.width, this.box.height / this.image.height);
  }

  /** 窓より小さい向きは真ん中に置き、大きい向きは端に余白ができないようにする */
  private keep(): void {
    const place = (at: number, box: number, size: number) =>
      (size <= box ? (box - size) / 2 : Math.min(0, Math.max(box - size, at)));
    this.x = place(this.x, this.box.width, this.image.width * this.zoom);
    this.y = place(this.y, this.box.height, this.image.height * this.zoom);
  }
}
