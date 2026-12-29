import { slider, toggle, type Color, type Values } from './extension/api';
import type { PointerInfo } from './input';
import { findRegion, paintRegion, type Region } from './region';
import type { Pixels } from './renderer';
import { combine, createSelection, type SelectMode } from './selection';
import { parseColor } from './settings';
import type { Sample } from './stroke';
import type { Tool, ToolHost } from './tool';

export const REGION_PARAMS = {
  gap: slider('線の途切れを閉じる', 0, 40, 8, { unit: 'px' }),
  grow: slider('線の下へ広げる', 0, 20, 4, { unit: 'px' }),
  tolerance: slider('同じ色とみなす幅', 0, 100, 10, { unit: '%' }),
  allLayers: toggle('ほかのレイヤーの線も見る', true),
};
export type RegionValues = Values<typeof REGION_PARAMS>;

export interface RegionHost extends ToolHost {
  values(): RegionValues;
  /** #rrggbb */
  color(): string;
  /** 押したときの修飾キーも含めて決める */
  selectMode(info: PointerInfo): SelectMode;
}

/** 線で囲まれた所を見つけて、塗るか選択する */
export class RegionTool implements Tool {
  busy = false;

  constructor(private readonly host: RegionHost, private readonly purpose: 'fill' | 'select') {}

  begin(sample: Sample, info: PointerInfo): void {
    const { host } = this;
    const document = host.document();
    const x = Math.floor(sample.x);
    const y = Math.floor(sample.y);
    if (x < 0 || y < 0 || x >= document.width || y >= document.height) return;
    const { selection } = document.structure;
    if (this.purpose === 'fill' && selection?.mask[y * document.width + x] === 0) {
      host.notify('選択範囲の外は塗れません');
      return;
    }
    this.busy = true;
    host.waiting(true);
    // 待っている間に設定を変えても影響しないよう、押した時点の値を使う
    const values = host.values();
    const work = this.purpose === 'fill'
      ? this.fill(x, y, values, parseColor(host.color()))
      : this.select(x, y, values, host.selectMode(info));
    work.catch((error: unknown) => {
      console.error(error);
      host.notify(`領域を調べられませんでした: ${error instanceof Error ? error.message : String(error)}`, true);
    }).finally(() => {
      this.busy = false;
      host.waiting(false);
      host.changed();
    });
  }

  move(): void {}

  end(): void {}

  private async fill(x: number, y: number, values: RegionValues, color: Color): Promise<void> {
    const { host } = this;
    const document = host.document();
    const { surface, alphaLocked } = document.target!;
    const layerPixels = host.renderer.readSurface(surface);
    const region = await this.find(x, y, values, layerPixels);
    const layer = await layerPixels;
    const { selection } = document.structure;
    const painted = paintRegion(layer, region, color, toLevels(values.tolerance), selection, alphaLocked);
    const snapshot = host.renderer.writeChanges(surface, layer, painted, region.bounds);
    if (snapshot) document.painted(surface, snapshot, null);
  }

  private async select(x: number, y: number, values: RegionValues, mode: SelectMode): Promise<void> {
    const document = this.host.document();
    const { cells } = await this.find(x, y, values);
    const mask = cells.map((cell) => (cell === 0 ? 0 : 255));
    const { structure, width, height } = document;
    const selection = combine(structure.selection, createSelection(width, height, mask), mode);
    document.apply({ ...structure, selection });
  }

  private async find(x: number, y: number, values: RegionValues, layer?: Promise<Pixels>): Promise<Region> {
    const { renderer, document } = this.host;
    const { structure, target } = document();
    const { tolerance, gap, grow } = values;
    // グループなど、画素を持たないものを選んでいれば、見えている絵で調べる
    const allLayers = values.allLayers || !target;
    const pixels = allLayers
      ? renderer.readPicture(structure)
      : layer ?? renderer.readSurface(target.surface);
    return findRegion(await pixels, x, y, {
      tolerance: toLevels(tolerance),
      gap,
      grow,
      onWhite: allLayers && structure.paper,
    });
  }
}

/** % を 0〜255 に直す */
function toLevels(percent: number): number {
  return percent * 2.55;
}
