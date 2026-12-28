/** 画素を PNG にする計算。描く手を止めないよう、別のスレッドで動かす。呼び出しは encoder.ts から */
import type { Pixels } from '../renderer';
import { toStraight, trim } from './pixels';
import { encodePng } from './png';
import { pack, type Packed } from './zip';

/** 何か描かれている範囲だけを切り出した画像と、その位置 */
export interface LayerImage extends Packed {
  x: number;
  y: number;
}

const png = async (width: number, height: number, rgba: Uint8Array): Promise<Packed> =>
  pack(await encodePng(width, height, rgba));

const jobs = {
  async layer(pixels: Pixels): Promise<LayerImage> {
    const { x, y, pixels: { width, height, data } } = trim(pixels);
    return { x, y, ...await png(width, height, toStraight({ width, height, data }, false)) };
  },

  /** 全体の絵。paper なら白い紙の上に重ねる */
  flat: (pixels: Pixels, paper: boolean): Promise<Packed> =>
    png(pixels.width, pixels.height, toStraight(pixels, paper)),

  /** OpenRaster に入れる、全体の絵と縮小表示と用紙 */
  async picture(pixels: Pixels, paper: boolean) {
    const { width, height } = pixels;
    const rgba = toStraight(pixels, paper);
    const [merged, small, white] = await Promise.all([
      png(width, height, rgba),
      thumbnail(width, height, rgba),
      png(width, height, new Uint8Array(rgba.length).fill(255)),
    ]);
    return { merged, thumbnail: small, white };
  },
};
export type Jobs = typeof jobs;

export interface Request {
  id: number;
  name: keyof Jobs;
  pixels: Pixels;
  paper: boolean;
}
export type Response = { id: number; result: unknown } | { id: number; error: string };

self.addEventListener('message', async ({ data: { id, name, pixels, paper } }: MessageEvent<Request>) => {
  let response: Response;
  try {
    response = { id, result: await jobs[name](pixels, paper) };
  } catch (error) {
    response = { id, error: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(response);
});

async function thumbnail(width: number, height: number, rgba: Uint8Array<ArrayBuffer>): Promise<Packed> {
  const scale = Math.min(1, 256 / Math.max(width, height));
  const image = new ImageData(new Uint8ClampedArray(rgba.buffer), width, height);
  const bitmap = await createImageBitmap(image, {
    resizeWidth: Math.max(1, Math.round(width * scale)),
    resizeHeight: Math.max(1, Math.round(height * scale)),
    resizeQuality: 'high',
  });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return pack(new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer()));
}
