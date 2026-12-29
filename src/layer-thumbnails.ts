import { toStraight } from './file/pixels';
import type { LayerNode } from './layer-tree';
import type { Renderer, Surface } from './renderer';
import { trimToPicture } from './ui';

/** 画素の密度が 2 倍の画面でも足りる大きさ */
const MAX_WIDTH = 90;
const MAX_HEIGHT = 60;
/** 続けて描いている間は作り直さない(ミリ秒) */
const DELAY = 250;

export interface ThumbnailHost {
  renderer: Renderer;
  nodes(): LayerNode[];
  isBusy(): boolean;
}

interface Thumbnail {
  canvas: HTMLCanvasElement;
  /** 映している中身。まだ何も映していなければ null */
  revision: number | null;
}

/** レイヤーの縮小表示。中身が変わったものだけを、手が空いてから作り直す */
export class LayerThumbnails {
  private readonly thumbnails = new WeakMap<Surface, Thumbnail>();
  private timer = 0;
  private running = false;

  constructor(private readonly host: ThumbnailHost) {}

  canvas(surface: Surface): HTMLCanvasElement {
    return this.of(surface).canvas;
  }

  /** 絵が変わったかもしれないときに呼ぶ */
  update(): void {
    if (this.running || !this.stale()) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.run(), DELAY);
  }

  private of(surface: Surface): Thumbnail {
    let found = this.thumbnails.get(surface);
    if (!found) {
      const canvas = document.createElement('canvas');
      canvas.className = 'thumbnail';
      canvas.width = canvas.height = 1;
      found = { canvas, revision: null };
      this.thumbnails.set(surface, found);
    }
    return found;
  }

  private stale(): { surface: Surface; isMask: boolean } | undefined {
    const old = (surface: Surface) => this.of(surface).revision !== surface.revision;
    for (const node of this.host.nodes()) {
      if (node.kind === 'layer' && old(node.surface)) return { surface: node.surface, isMask: false };
      if (node.mask && old(node.mask)) return { surface: node.mask, isMask: true };
    }
    return undefined;
  }

  private async run(): Promise<void> {
    this.running = true;
    for (let next = this.stale(); next && !this.host.isBusy(); next = this.stale()) {
      const { surface, isMask } = next;
      const thumbnail = this.of(surface);
      thumbnail.revision = surface.revision;
      const { width, height } = surface.texture;
      const scale = Math.max(1, Math.ceil(Math.max(width / MAX_WIDTH, height / MAX_HEIGHT)));
      try {
        const pixels = await this.host.renderer.readShrunk(surface, scale);
        const { canvas } = thumbnail;
        canvas.width = pixels.width;
        canvas.height = pixels.height;
        if (!isMask) trimToPicture(canvas, MAX_WIDTH / MAX_HEIGHT);
        const data = new Uint8ClampedArray(toStraight(pixels, false).buffer);
        for (let i = 0; i < data.length; i += 4) {
          // マスクは、見せる所を白で表す
          if (isMask) data[i] = data[i + 1] = data[i + 2] = 255;
          // 縮めると線画の細い線が消えそうに薄くなるので、薄い所ほど濃くする
          else data[i + 3] = Math.sqrt(data[i + 3] / 255) * 255;
        }
        canvas.getContext('2d')!.putImageData(new ImageData(data, pixels.width, pixels.height), 0, 0);
      } catch (error) {
        console.error(error); // 縮小表示が古いままになるだけなので、作業は止めない
      }
    }
    this.running = false;
    this.update(); // 途中で描き始めたら、描き終えた頃にもう一度試す
  }
}
