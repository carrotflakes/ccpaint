import { toHex } from './color';
import { decodeImage } from './file/image';
import { openStore } from './file/store';
import { ReferenceView } from './reference-view';
import type { Settings } from './settings';
import { element } from './ui';
import type { Point } from './view';

interface Reference {
  id: string;
  addedAt: number;
  name: string;
  image: Blob;
}

export interface ReferenceHost {
  settings: Settings;
  save(): void;
  /** パネルに隠れていない横方向の範囲(CSS ピクセル) */
  freeArea(): { left: number; right: number };
  /** 画像のファイルを選ばせる */
  pick(): Promise<File[]>;
  /** 押した所の色を拾うか */
  picks(alt: boolean): boolean;
  picked(color: string): void;
  notify(message: string, important?: boolean): void;
}

const MARGIN = 12;
const LEAST = { width: 200, height: 160 };
const ZOOM_STEP = Math.SQRT2;
/** ペンを使った直後の指は、画面に置いた手とみなす(ms) */
const PALM_GUARD = 500;

const store = openStore('ccpaint-references', 'images');

/** 資料の画像を、絵とは別の小窓に出す。画像はブラウザの中に残し、次に開いたときも見せる */
export class ReferencePanel {
  private readonly panel = element('reference');
  private readonly canvas = element<HTMLCanvasElement>('reference-canvas');
  private readonly view = new ReferenceView();
  private images: Reference[] = [];
  private index = 0;
  private shown: { id: string; bitmap: ImageBitmap } | null = null;
  private frame = 0;
  private lastPen = -Infinity;
  /** 画像の上で押している指やペン */
  private readonly touches = new Map<number, Point>();
  private picking = false;
  private loaded: Promise<void> | null = null;

  constructor(private readonly host: ReferenceHost) {
    element('referenceToggle').addEventListener('click', () => this.toggle());
    element('referenceClose').addEventListener('click', () => this.toggle());
    element('referenceAdd').addEventListener('click', () => void this.guard('資料の読み込み', async () => this.add(await host.pick())));
    element('referencePrevious').addEventListener('click', () => this.step(-1));
    element('referenceNext').addEventListener('click', () => this.step(1));
    element('referenceRemove').addEventListener('click', () => void this.guard('資料を外すの', () => this.remove()));
    element('referenceFit').addEventListener('click', () => {
      this.view.fit();
      this.draw();
    });
    element('referenceZoomIn').addEventListener('click', () => this.zoom(ZOOM_STEP));
    element('referenceZoomOut').addEventListener('click', () => this.zoom(1 / ZOOM_STEP));
    this.bindImage();
    this.bindFrame(element('reference-bar'), (start, dx, dy) => ({ ...start, x: start.x + dx, y: start.y + dy }));
    this.bindFrame(element('reference-corner'), (start, dx, dy) => ({
      ...start, width: Math.max(LEAST.width, start.width + dx), height: Math.max(LEAST.height, start.height + dy),
    }));
    window.addEventListener('resize', () => this.place());
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'pen') this.lastPen = e.timeStamp;
    }, true);
    new ResizeObserver(([entry]) => {
      const { inlineSize, blockSize } = entry.devicePixelContentBoxSize[0];
      if (inlineSize === 0 || blockSize === 0) return; // 閉じている
      this.canvas.width = inlineSize;
      this.canvas.height = blockSize;
      this.view.setBox(inlineSize, blockSize);
      this.paint(); // 大きさを変えると中身が消えるので、すぐに描く
    }).observe(this.canvas, { box: 'device-pixel-content-box' });
    this.sync();
  }

  toggle(): void {
    const { reference } = this.host.settings;
    this.host.settings.reference = { ...reference, open: !reference.open };
    this.host.save();
    this.sync();
  }

  /** ドラッグや貼り付けの行き先が、この窓か */
  accepts(target: EventTarget | null): boolean {
    return target instanceof Node && this.panel.contains(target);
  }

  /** 貼り付けるときに、この窓の上にカーソルがあるか */
  get hovered(): boolean {
    return this.panel.matches(':hover');
  }

  receive(files: readonly File[]): void {
    void this.guard('資料の読み込み', () => this.add(files));
  }

  /** 開いているかを画面に合わせ、パネルに隠れない所に置く。パネルの左右を入れ替えた後にも呼ぶ */
  sync(): void {
    const { open } = this.host.settings.reference;
    this.panel.hidden = !open;
    element('referenceToggle').textContent = open ? '資料の窓を閉じる' : '資料の窓を開く';
    if (!open) return;
    this.place();
    this.loaded ??= this.guard('資料の読み込み', async () => {
      const saved = await store<Reference[]>('readonly', (images) => images.getAll());
      this.images = saved.sort((a, b) => a.addedAt - b.addedAt);
      await this.show(0);
    });
    void this.loaded;
  }

  private place(): void {
    const { reference } = this.host.settings;
    if (!reference.open) return;
    const { x, y, width, height } = this.within(reference);
    Object.assign(this.panel.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
  }

  /** 画面の大きさが変わっても、窓が隠れたり操作できなくなったりしないようにする */
  private within({ x, y, width, height }: Settings['reference']) {
    const { left, right } = this.host.freeArea();
    const fit = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value));
    const w = fit(width, LEAST.width, right - left - MARGIN * 2);
    const h = fit(height, LEAST.height, innerHeight - MARGIN * 2);
    return { x: fit(x, left + MARGIN, right - MARGIN - w), y: fit(y, MARGIN, innerHeight - MARGIN - h), width: w, height: h };
  }

  /** つかんで動かすと、窓の場所か大きさが変わるようにする */
  private bindFrame(
    handle: HTMLElement,
    change: (start: Settings['reference'], dx: number, dy: number) => Settings['reference'],
  ): void {
    let drag: { id: number; x: number; y: number; start: Settings['reference'] } | null = null;
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || drag || (e.target as Element).closest('button')) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const { settings } = this.host;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, start: { ...settings.reference, ...this.within(settings.reference) } };
    });
    handle.addEventListener('pointermove', (e) => {
      if (e.pointerId !== drag?.id) return;
      const { settings } = this.host;
      const next = change(drag.start, e.clientX - drag.x, e.clientY - drag.y);
      settings.reference = { ...next, ...this.within(next) };
      this.place();
    });
    handle.addEventListener('lostpointercapture', (e) => {
      if (e.pointerId !== drag?.id) return;
      drag = null;
      this.host.save();
    });
  }

  /** 画像の上での、移動・拡大・色を拾う操作 */
  private bindImage(): void {
    const { canvas, view, touches } = this;
    const point = (e: MouseEvent): Point => {
      const rect = canvas.getBoundingClientRect();
      return { x: (e.clientX - rect.left) * (canvas.width / rect.width), y: (e.clientY - rect.top) * (canvas.height / rect.height) };
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button > 1 || (e.pointerType === 'touch' && e.timeStamp - this.lastPen < PALM_GUARD)) return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      if (e.button === 0 && touches.size === 0 && this.host.picks(e.altKey)) {
        this.picking = true;
        this.pick(point(e));
        return;
      }
      touches.set(e.pointerId, point(e));
    });
    canvas.addEventListener('pointermove', (e) => {
      if (this.picking && canvas.hasPointerCapture(e.pointerId)) this.pick(point(e));
      const before = touches.get(e.pointerId);
      if (!before) return;
      const after = point(e);
      const other = [...touches].find(([id]) => id !== e.pointerId)?.[1];
      touches.set(e.pointerId, after);
      if (other) {
        // 2 本指。動いていない指との真ん中を基準に、間隔の変化だけ拡大する
        const apart = (p: Point) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
        const middle = { x: (after.x + other.x) / 2, y: (after.y + other.y) / 2 };
        view.pan((after.x - before.x) / 2, (after.y - before.y) / 2);
        view.zoomAt(middle, (view.zoom * apart(after)) / apart(before));
      } else {
        view.pan(after.x - before.x, after.y - before.y);
      }
      this.draw();
    });
    canvas.addEventListener('lostpointercapture', (e) => {
      touches.delete(e.pointerId);
      this.picking = false;
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const pixels = e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 33 : 1);
      view.zoomAt(point(e), view.zoom * Math.exp(-pixels * (e.ctrlKey && Math.abs(pixels) < 50 ? 0.01 : 0.002)));
      this.draw();
    }, { passive: false });
  }

  private pick(at: Point): void {
    const pixel = this.view.pixelAt(at);
    if (!pixel || !this.shown) return;
    const context = new OffscreenCanvas(1, 1).getContext('2d')!;
    context.drawImage(this.shown.bitmap, -pixel.x, -pixel.y);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    if (a > 0) this.host.picked(toHex(r, g, b));
  }

  private zoom(by: number): void {
    const { width, height } = this.canvas;
    this.view.zoomAt({ x: width / 2, y: height / 2 }, this.view.zoom * by);
    this.draw();
  }

  private step(by: number): void {
    const { length } = this.images;
    if (length > 0) void this.guard('資料の表示', () => this.show((this.index + by + length) % length));
  }

  private async add(files: readonly File[]): Promise<void> {
    if (files.length === 0) return;
    await this.loaded;
    const first = this.images.length;
    for (const file of files) {
      (await decodeImage(file)).close(); // 読めないものは残さない
      const added = { id: crypto.randomUUID(), addedAt: Date.now() + this.images.length / 1000, name: file.name, image: file };
      await store('readwrite', (images) => images.put(added));
      this.images.push(added);
    }
    await this.show(first);
  }

  private async remove(): Promise<void> {
    const current = this.images[this.index];
    if (!current) return;
    await store('readwrite', (images) => images.delete(current.id));
    this.images = this.images.filter((image) => image !== current);
    await this.show(Math.min(this.index, this.images.length - 1));
  }

  private async show(index: number): Promise<void> {
    this.index = Math.max(0, index);
    const wanted = this.images[this.index];
    if (wanted?.id !== this.shown?.id) {
      const bitmap = wanted && await decodeImage(new File([wanted.image], wanted.name));
      if (this.images[this.index] !== wanted) { // 待っている間に、別の資料へ移った
        bitmap?.close();
        return;
      }
      this.shown?.bitmap.close();
      this.shown = bitmap ? { id: wanted.id, bitmap } : null;
      if (bitmap) this.view.setImage(bitmap.width, bitmap.height);
    }
    const { length } = this.images;
    element('reference-count').textContent = length > 1 ? `${this.index + 1} / ${length}` : '';
    element('reference-empty').hidden = length > 0;
    for (const id of ['referencePrevious', 'referenceNext']) element(id).hidden = length < 2;
    for (const id of ['referenceFit', 'referenceZoomIn', 'referenceZoomOut', 'referenceRemove']) {
      element<HTMLButtonElement>(id).disabled = length === 0;
    }
    this.draw();
  }

  private draw(): void {
    this.frame ||= requestAnimationFrame(() => this.paint());
  }

  private paint(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    const { canvas, shown, view } = this;
    const context = canvas.getContext('2d')!;
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!shown) return;
    context.imageSmoothingEnabled = view.zoom < 2; // 大きくしたら、画素をそのまま見せる
    context.imageSmoothingQuality = 'high';
    const { width, height } = shown.bitmap;
    context.drawImage(shown.bitmap, view.x, view.y, width * view.zoom, height * view.zoom);
  }

  private async guard(name: string, action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      console.error(error);
      this.host.notify(`${name}に失敗しました: ${error instanceof Error ? error.message : String(error)}`, true);
    }
  }
}
