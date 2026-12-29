import { BrushStroke, type BrushSetup } from './extension/brush-stroke';
import { writeParams } from './extension/programs';
import type { ExtensionRegistry, LoadedBrush } from './extension/registry';
import { WetCanvas, wetScale } from './extension/wet-canvas';
import type { PointerInfo } from './input';
import type { Pixels, Surface } from './renderer';
import { brushSettings, brushSetup, type Device, type Settings } from './settings';
import type { Stats } from './stats';
import type { Sample } from './stroke';
import type { Tool, ToolHost } from './tool';

/** 描き直しに必要な、ストロークの入力そのもの */
export interface StrokeRecord {
  samples: Sample[];
  /** ブラシの名前。描いた後に拡張が書き換えられることもあるので、中身は持たない */
  brush: string;
  /** 乱数の種。描き直しても同じ模様になる */
  seed: number;
  device: Device;
  /** 描いたときの表示で、画面の 1px が紙の何 px だったか */
  unit: number;
  surface: Surface;
  /** 透明な所を保護しながら描いたか */
  lock: boolean;
}

interface ActiveStroke {
  record: StrokeRecord;
  loaded: LoadedBrush;
  /** 描き始めた時点の設定。待っている間に色などを変えても影響しない */
  setup: BrushSetup;
  /** 下の色を拾うブラシでは、レイヤーを読み終えるまで null。その間の入力は record に溜まる */
  stroke: BrushStroke | null;
  /** 画面にまだ反映していない最新入力の時刻 */
  pendingTime: number | null;
  /** 読み終える前にペンが離れた */
  ended: boolean;
  /** 拡張の間違いで描けなかったときの後始末 */
  failed?(): void;
}

/** 下の色を拾うために読み出した、縮めたレイヤー */
interface ShrunkLayer {
  surface: Surface;
  scale: number;
  revision: number;
  /** 読み終えるまで null */
  pixels: Pixels | null;
  loading: Promise<Pixels>;
}

export interface BrushHost extends ToolHost {
  registry: ExtensionRegistry;
  settings: Settings;
  stats: Stats;
  /** 使うブラシ。eraserEnd はペンの消しゴム側を使っているとき */
  choose(eraserEnd: boolean): LoadedBrush | undefined;
}

/** ブラシで線を描く。描き終えた線の処理を待っている間も、続けて begin を呼べる */
export class BrushTool implements Tool {
  /** 描き始めた順。先頭だけを処理し、終わるまで残りは入力を溜めて待つ */
  private readonly queue: ActiveStroke[] = [];
  private shrunk: ShrunkLayer | null = null;

  constructor(private readonly host: BrushHost) {}

  get busy(): boolean {
    return this.queue.length > 0;
  }

  private get active(): ActiveStroke | undefined {
    return this.queue[0];
  }

  begin(sample: Sample, info: PointerInfo): void {
    const { host } = this;
    const target = host.document().target!;
    const loaded = host.choose(info.eraserEnd);
    if (!loaded) {
      host.notify('使えるブラシがありません');
      return;
    }
    const record: StrokeRecord = {
      samples: [sample],
      brush: loaded.id,
      seed: Math.floor(Math.random() * 0x7fffffff),
      device: info.device,
      unit: 1 / host.view.zoom,
      surface: target.surface,
      lock: target.alphaLocked,
    };
    this.enqueue(record, loaded, { pendingTime: info.time });
    host.stats.input(info);
  }

  move(samples: Sample[], info: PointerInfo): void {
    const { host } = this;
    const latest = this.queue.at(-1);
    if (!latest || latest.ended) return;
    for (const sample of samples) {
      latest.record.samples.push(sample);
      latest.stroke?.add(sample);
    }
    latest.pendingTime ??= info.time;
    host.stats.input(info);
    host.requestFrame();
  }

  end(): void {
    const latest = this.queue.at(-1);
    if (!latest || latest.ended) return;
    latest.ended = true;
    if (latest.stroke) this.commit(latest, latest.stroke);
  }

  /** 直前の線を、今の設定で描き直す */
  redraw(): void {
    const { host } = this;
    const document = host.document();
    const record = document.lastSource;
    if (!record) return;
    // 描くブラシどうし、消すブラシどうしなら、今選んでいるものに持ち替えて見比べられる
    const original = host.registry.brush(record.brush);
    const current = host.choose(false);
    const loaded = original && Boolean(original.brush.erase) !== Boolean(current?.brush.erase) ? original : current;
    if (!loaded) return;
    document.undo();
    this.enqueue({ ...record, brush: loaded.id }, loaded, {
      ended: true,
      failed: () => document.redo(), // 元の線を残す
    });
  }

  /** 画面を更新する直前に呼ぶ */
  flush(): void {
    const { active } = this;
    if (!active?.stroke) return;
    this.guard(active, () => {
      const { committed, tail } = active.stroke!.update();
      this.host.renderer.drawStroke(committed, tail);
    });
  }

  /** 下の色を拾うブラシの描き始めを待たせないよう、絵や設定が変わったら先にレイヤーを読んでおく */
  prepare(): void {
    const { host } = this;
    const loaded = host.choose(false);
    const { target } = host.document();
    if (this.busy || !loaded?.brush.sampling || !target) return;
    const { size } = brushSettings(host.settings, loaded.id, loaded.brush);
    this.read(target.surface, wetScale(size));
  }

  /** 画面を更新した直後に呼ぶ */
  presented(): void {
    const { active, host } = this;
    if (!active?.stroke || active.pendingTime === null) return;
    host.stats.submitted(active.pendingTime, host.renderer.device);
    active.pendingTime = null;
  }

  private enqueue(record: StrokeRecord, loaded: LoadedBrush, more: Partial<ActiveStroke>): void {
    const { settings } = this.host;
    const values = brushSettings(settings, loaded.id, loaded.brush);
    const setup = brushSetup(settings, values, record.device, record.unit, record.seed);
    const stroke = { record, loaded, setup, stroke: null, pendingTime: null, ended: false, ...more };
    this.queue.push(stroke);
    if (this.queue.length === 1) this.start(stroke);
  }

  /** 先頭の線を片付けて、待っている線に取りかかる */
  private next(): void {
    this.queue.shift();
    if (this.active) this.start(this.active);
  }

  private start(active: ActiveStroke): void {
    const { brush } = active.loaded;
    if (!brush.sampling) {
      this.ready(active);
      return;
    }
    const scale = wetScale(active.setup.size);
    const { pixels, loading } = this.read(active.record.surface, scale);
    const begin = (layer: Pixels) => this.ready(active, new WetCanvas(layer, scale, brush.erase));
    if (pixels) {
      begin(pixels);
      return;
    }
    this.host.waiting(true);
    loading.finally(() => this.host.waiting(false)).then(begin, (error: unknown) => this.fail(active, error));
  }

  private read(surface: Surface, scale: number): ShrunkLayer {
    const { renderer } = this.host;
    const { revision } = surface;
    const { shrunk } = this;
    if (shrunk?.surface === surface && shrunk.scale === scale && shrunk.revision === revision) return shrunk;
    const layer: ShrunkLayer = { surface, scale, revision, pixels: null, loading: renderer.readShrunk(surface, scale) };
    layer.loading.then(
      (pixels) => (layer.pixels = pixels),
      () => (this.shrunk = null), // 次に描くときに読み直す
    );
    this.shrunk = layer;
    return layer;
  }

  /** 描く準備が整った。すでに溜まっている入力から描き始める */
  private ready(active: ActiveStroke, canvas?: WetCanvas): void {
    const { host } = this;
    const { loaded: { brush, program }, record, setup } = active;
    const begun = this.guard(active, () => {
      const stroke = new BrushStroke(brush, { ...setup, canvas });
      writeParams(host.renderer.device, program, brush.params ?? {}, setup.params);
      host.renderer.beginStroke({ program, erase: brush.erase ?? false, build: brush.blend === 'build', lock: record.lock });
      for (const sample of record.samples) stroke.add(sample);
      active.stroke = stroke;
    });
    if (!begun) return;
    if (active.ended) this.commit(active, active.stroke!);
    else host.requestFrame();
  }

  private commit(active: ActiveStroke, stroke: BrushStroke): void {
    const { host } = this;
    const { record } = active;
    const done = this.guard(active, () => {
      const snapshot = host.renderer.commitStroke(record.surface, stroke.finish());
      if (snapshot) host.document().painted(record.surface, snapshot, record);
    });
    if (!done) return;
    this.next();
    host.changed();
  }

  /** 拡張のコードが例外を投げても、描きかけの線を捨てるだけで済ませる */
  private guard(active: ActiveStroke, action: () => void): boolean {
    try {
      action();
      return true;
    } catch (error) {
      this.fail(active, error);
      return false;
    }
  }

  private fail(active: ActiveStroke, error: unknown): void {
    console.error(error);
    this.host.renderer.cancelStroke();
    active.failed?.();
    this.host.registry.reportRuntimeError(active.loaded, error);
    this.next();
    this.host.changed();
  }
}
