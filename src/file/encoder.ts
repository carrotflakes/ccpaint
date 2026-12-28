import type { Pixels } from '../renderer';
import type { Jobs, Request, Response } from './encode.worker';

export type { LayerImage } from './encode.worker';
export type PictureImages = Awaited<ReturnType<Jobs['picture']>>;

/** 画素を PNG にする。渡した画素は別のスレッドへ移るので、呼んだ後は使えない */
export class Encoder {
  private readonly worker = new Worker(new URL('./encode.worker.ts', import.meta.url), { type: 'module' });
  private readonly waiting = new Map<number, { resolve(result: never): void; reject(error: Error): void }>();
  private lastId = 0;

  constructor() {
    this.worker.addEventListener('message', ({ data }: MessageEvent<Response>) => {
      const job = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if ('error' in data) job?.reject(new Error(data.error));
      else job?.resolve(data.result as never);
    });
    this.worker.addEventListener('error', (e) => {
      for (const { reject } of this.waiting.values()) reject(new Error(e.message || '画像の変換を始められません'));
      this.waiting.clear();
    });
  }

  run<N extends keyof Jobs>(name: N, pixels: Pixels, paper = false): ReturnType<Jobs[N]> {
    const id = ++this.lastId;
    const request: Request = { id, name, pixels, paper };
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage(request, [pixels.data.buffer]);
    }) as ReturnType<Jobs[N]>;
  }
}
