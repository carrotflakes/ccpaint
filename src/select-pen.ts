import { BrushStroke } from './extension/brush-stroke';
import { writeParams } from './extension/programs';
import type { ExtensionRegistry, LoadedBrush } from './extension/registry';
import type { PointerInfo } from './input';
import type { SelectHost } from './select-tool';
import { combine, createSelection, forEachRow, type SelectMode } from './selection';
import { brushSettings, brushSetup, type Settings } from './settings';
import type { Sample } from './stroke';
import type { Tool } from './tool';

export interface SelectPenHost extends SelectHost {
  registry: ExtensionRegistry;
  settings: Settings;
  choose(): LoadedBrush | undefined;
}

/** ブラシで塗った所を選択範囲に足す・削る。読み出しを待っている間も、続けて begin を呼べる */
export class SelectPen implements Tool {
  private active: { stroke: BrushStroke; loaded: LoadedBrush; mode: SelectMode } | null = null;
  /** 描いた順に選択範囲へ反映する */
  private queue = Promise.resolve();
  private waiting = 0;

  constructor(private readonly host: SelectPenHost) {}

  get busy(): boolean {
    return this.active !== null || this.waiting > 0;
  }

  begin(sample: Sample, info: PointerInfo): void {
    const { host } = this;
    const { settings, renderer } = host;
    const loaded = host.choose();
    if (!loaded) {
      host.notify('使えるブラシがありません');
      return;
    }
    const { brush, program } = loaded;
    const mode = host.selectMode(info);
    this.guard(loaded, () => {
      const values = brushSettings(settings, loaded.id, brush, true);
      const seed = Math.floor(Math.random() * 0x7fffffff);
      const setup = brushSetup(settings, { ...values, taperIn: 0, taperOut: 0 }, info.device, 1 / host.view.zoom, seed);
      const stroke = new BrushStroke(brush, setup);
      writeParams(renderer.device, program, brush.params ?? {}, setup.params);
      renderer.beginStroke({
        program, erase: false, build: brush.blend === 'build', lock: false, select: mode === 'subtract' ? 'subtract' : 'add',
      });
      stroke.add(sample);
      this.active = { stroke, loaded, mode };
    });
    host.requestFrame();
  }

  move(samples: Sample[]): void {
    for (const sample of samples) this.active?.stroke.add(sample);
    if (this.active) this.host.requestFrame();
  }

  /** 画面を更新する直前に呼ぶ */
  flush(): void {
    const { active } = this;
    if (!active) return;
    this.guard(active.loaded, () => {
      const { committed, tail } = active.stroke.update();
      this.host.renderer.drawStroke(committed, tail);
    });
  }

  end(): void {
    const { active, host } = this;
    if (!active) return;
    this.guard(active.loaded, () => {
      const reading = host.renderer.readStroke(active.stroke.finish());
      this.waiting++;
      host.waiting(true);
      this.queue = this.queue.then(async () => {
        const drawn = await reading;
        if (drawn) this.apply(drawn, active.mode);
      }).catch((error: unknown) => {
        console.error(error);
        host.notify('選択範囲にできませんでした', true);
      }).finally(() => {
        this.waiting--;
        host.waiting(this.waiting > 0);
        host.changed();
      });
    });
    this.active = null;
    host.requestFrame();
  }

  private apply({ bounds, alpha }: { bounds: Parameters<typeof forEachRow>[1]; alpha: Uint8Array }, mode: SelectMode): void {
    const document = this.host.document();
    const { structure, width, height } = document;
    const mask = new Uint8Array(width * height);
    const row = bounds.right - bounds.left;
    let at = 0;
    forEachRow(width, bounds, (from) => {
      mask.set(alpha.subarray(at, at + row), from);
      at += row;
    });
    const selection = combine(structure.selection, createSelection(width, height, mask, bounds), mode);
    if (selection !== structure.selection) document.apply({ ...structure, selection });
  }

  /** 拡張のコードが例外を投げても、描きかけの線を捨てるだけで済ませる */
  private guard(loaded: LoadedBrush, action: () => void): void {
    try {
      action();
    } catch (error) {
      console.error(error);
      this.active = null;
      this.host.renderer.cancelStroke();
      this.host.registry.reportRuntimeError(loaded, error);
    }
  }
}
