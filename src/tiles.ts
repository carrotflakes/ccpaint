import type { Bounds } from './bounds';
import { LAYER_FORMAT } from './extension/programs';

export const TILE = 256;
export const TILE_BYTES = TILE * TILE * 4;

/** 変更されたタイルの、変更前の中身。TileStore.swap で変更後の中身と入れ替わる */
export interface Snapshot {
  tiles: Map<number, GPUTexture>;
}

/** レイヤーを区切ったタイル単位で、変更前の画素を退避する */
export class TileStore {
  private readonly pool: GPUTexture[] = [];
  private readonly columns: number;
  private readonly rows: number;

  constructor(private readonly device: GPUDevice, private readonly width: number, private readonly height: number) {
    this.columns = Math.ceil(width / TILE);
    this.rows = Math.ceil(height / TILE);
  }

  /** 範囲に触れるタイルの番号 */
  *touching({ left, top, right, bottom }: Bounds): Iterable<number> {
    const lastX = Math.min(this.columns, Math.ceil(right / TILE));
    const lastY = Math.min(this.rows, Math.ceil(bottom / TILE));
    for (let y = Math.floor(top / TILE); y < lastY; y++) {
      for (let x = Math.floor(left / TILE); x < lastX; x++) yield y * this.columns + x;
    }
  }

  boundsOf(index: number): Bounds {
    const left = (index % this.columns) * TILE;
    const top = Math.floor(index / this.columns) * TILE;
    return {
      left,
      top,
      right: Math.min(left + TILE, this.width),
      bottom: Math.min(top + TILE, this.height),
    };
  }

  capture(encoder: GPUCommandEncoder, source: GPUTexture, indices: Iterable<number>): Snapshot {
    const tiles = new Map<number, GPUTexture>();
    for (const index of indices) {
      const texture = this.pool.pop() ?? this.device.createTexture({
        size: [TILE, TILE],
        format: LAYER_FORMAT,
        usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
      });
      const { left, top, right, bottom } = this.boundsOf(index);
      encoder.copyTextureToTexture(
        { texture: source, origin: [left, top] },
        { texture },
        [right - left, bottom - top],
      );
      tiles.set(index, texture);
    }
    return { tiles };
  }

  /** 退避した中身を target に戻し、snapshot には戻す前の中身を入れる */
  swap(target: GPUTexture, snapshot: Snapshot): void {
    const encoder = this.device.createCommandEncoder();
    const current = this.capture(encoder, target, snapshot.tiles.keys());
    for (const [index, texture] of snapshot.tiles) {
      const { left, top, right, bottom } = this.boundsOf(index);
      encoder.copyTextureToTexture(
        { texture },
        { texture: target, origin: [left, top] },
        [right - left, bottom - top],
      );
    }
    this.device.queue.submit([encoder.finish()]);
    this.release(snapshot);
    snapshot.tiles = current.tiles;
  }

  release(snapshot: Snapshot): void {
    this.pool.push(...snapshot.tiles.values());
    snapshot.tiles = new Map();
    // 使い回し用に残すのは 64MB 分まで
    while (this.pool.length > 256) this.pool.pop()!.destroy();
  }

  destroy(): void {
    for (const texture of this.pool.splice(0)) texture.destroy();
  }
}
