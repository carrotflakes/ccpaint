import { BrushSampler } from './brush-sample';
import type { Brush, BrushDefaults, Color } from './extension/api';
import type { ExtensionRegistry, LoadedBrush } from './extension/registry';
import { buildParamFields } from './param-fields';
import { brushSettings, selectorKey, type BrushSettings, type ParamValues, type Settings } from './settings';
import { element } from './ui';

const MAX_SIZE = 200;
/** 見本の色。暗い地には明るい色で描く */
const LIGHT: Color = [0.92, 0.92, 0.92];
const DARK: Color = [0.11, 0.11, 0.11];

interface Item {
  button: HTMLButtonElement;
  name: HTMLElement;
  sample: HTMLCanvasElement;
  /** 見本を描いたときのブラシと設定。変わったものだけ描き直す */
  brush: Brush | null;
  drawn: string;
}

/** ブラシの一覧と、選んでいるブラシの設定。描くブラシと消すブラシは、使っているほうだけを並べる */
export class BrushPanel {
  private readonly list = element('brushes');
  private readonly size = element<HTMLInputElement>('size');
  private readonly sizeValue = element<HTMLOutputElement>('size-value');
  private readonly items = new Map<string, Item>();
  /** 今のブラシ。押すと一覧が開く */
  private readonly shownItem: Item;
  private readonly sampler: BrushSampler;
  /** 設定項目の欄を作ったときの定義。拡張が書き換えられたら作り直す */
  private shown: Brush | null = null;
  private syncParams: (values: ParamValues) => void = () => {};

  constructor(
    device: GPUDevice,
    private readonly settings: Settings,
    private readonly registry: ExtensionRegistry,
    /** 塗りつぶしなどほかの道具ではなく、ブラシを使っているか */
    private readonly inUse: () => boolean,
    /** 選択ペンを使っているか。その間は、選択ペンに使うブラシを選ばせる */
    private readonly selecting: () => boolean,
    /** ブラシを選んだときと、設定を変えたときに呼ぶ */
    private readonly onSelect: () => void,
    private readonly onChange: () => void,
  ) {
    this.sampler = new BrushSampler(device);
    const button = element<HTMLButtonElement>('brush-current');
    const [name, sample] = button.children as unknown as [HTMLElement, HTMLCanvasElement];
    this.shownItem = { button, name, sample, brush: null, drawn: '' };
    this.list.addEventListener('click', (e) => {
      const button = (e.target as Element).closest<HTMLElement>('button');
      if (button) this.choose(button.dataset.brush!);
    });
    // 細い側を細かく選べるよう対数目盛にする
    this.size.addEventListener('input', () => this.setSize(Math.pow(MAX_SIZE, Number(this.size.value) / 1000)));
    this.bindRange('minSize');
    this.bindRange('smoothing');
    this.bindRange('taperIn');
    this.bindRange('taperOut');
    element('brushReset').addEventListener('click', () => {
      const { current } = this;
      if (!current) return;
      delete settings.brushes[this.key(current)];
      this.changed();
    });
    const details = element<HTMLDetailsElement>('brush-details');
    details.open = settings.brushDetails;
    details.addEventListener('toggle', () => {
      if (settings.brushDetails === details.open) return;
      settings.brushDetails = details.open;
      onChange();
    });
  }

  /** 使っているブラシ。選んでいた拡張が消えたり壊れたりしていれば、一覧の先頭で代える */
  get current(): LoadedBrush | undefined {
    if (this.selecting()) {
      const all = this.ofKind('select');
      return all.find(({ id }) => id === this.settings.selector) ?? all[0];
    }
    return this.drawing;
  }

  /** 選択ペンを使っている間も変わらない、描くためのブラシ */
  get drawing(): LoadedBrush | undefined {
    return this.registry.brush(this.settings.brush) ?? this.registry.brushes[0];
  }

  get currentSettings(): BrushSettings | undefined {
    const { current } = this;
    return current && brushSettings(this.settings, current.id, current.brush, this.selecting());
  }

  private key({ id }: LoadedBrush): string {
    return this.selecting() ? selectorKey(id) : id;
  }

  private choose(id: string): void {
    if (!this.selecting()) {
      this.select(id);
      return;
    }
    this.settings.selector = id;
    this.changed();
  }

  private select(id: string): void {
    const loaded = this.registry.brush(id);
    if (!loaded) return;
    this.settings.brush = id;
    this.settings[loaded.brush.erase ? 'eraser' : 'ink'] = id;
    this.onSelect();
    this.changed();
  }

  /** 最後に使った、描く・消すブラシに持ち替える。その拡張がなくなっていれば、同じ種類の先頭にする */
  useKind(kind: 'ink' | 'eraser'): void {
    const loaded = this.registry.brush(this.settings[kind]) ?? this.ofKind(kind)[0];
    if (loaded) this.select(loaded.id);
  }

  stepSize(direction: 1 | -1): void {
    const size = this.currentSettings?.size ?? 1;
    const step = size < 10 ? 0.5 : size < 30 ? 1 : size < 100 ? 5 : 10;
    this.setSize(size + step * direction);
  }

  render(): void {
    const { current, currentSettings: values } = this;
    const inUse = this.inUse();
    const selecting = this.selecting();
    const erase = Boolean(current?.brush.erase);
    element('useInk').setAttribute('aria-pressed', String(inUse && !erase));
    element('useEraser').setAttribute('aria-pressed', String(inUse && erase));
    this.size.disabled = !inUse && !selecting;
    this.renderList(this.ofKind(selecting ? 'select' : erase ? 'eraser' : 'ink'), current?.id);
    if (!current || !values) return;
    this.renderItem(this.shownItem, current, this.sampleColor(false));

    this.size.value = String((Math.log(values.size) / Math.log(MAX_SIZE)) * 1000);
    this.sizeValue.value = `${values.size}px`;
    this.show('minSize', values.minSize, `${values.minSize}%`);
    this.show('smoothing', values.smoothing, values.smoothing === 0 ? 'なし' : String(values.smoothing));
    this.show('taperIn', values.taperIn, `${values.taperIn}px`);
    this.show('taperOut', values.taperOut, `${values.taperOut}px`);

    if (this.shown !== current.brush) {
      this.shown = current.brush;
      this.syncParams = buildParamFields(element('brush-params'), current.brush.params ?? {}, (key, value) => {
        const saved = this.settings.brushes[this.key(current)]?.params;
        this.patch({ params: { ...saved, [key]: value } });
      });
    }
    this.syncParams(values.params);
    const saved = this.settings.brushes[this.key(current)];
    element<HTMLButtonElement>('brushReset').disabled = !saved || Object.keys(saved).length === 0;
  }

  private ofKind(kind: 'ink' | 'eraser' | 'select'): LoadedBrush[] {
    return this.registry.brushes.filter(({ brush }) =>
      // 下の色を拾うブラシは、色のない選択範囲には使えない
      Boolean(brush.erase) === (kind === 'eraser') && !(kind === 'select' && brush.sampling));
  }

  private renderList(brushes: LoadedBrush[], selected: string | undefined): void {
    const buttons = brushes.map((loaded) => {
      const { id } = loaded;
      const item = this.items.get(id) ?? createItem(id);
      this.items.set(id, item);
      const pressed = id === selected;
      item.button.setAttribute('aria-pressed', String(pressed));
      this.renderItem(item, loaded, this.sampleColor(pressed));
      return item.button;
    });
    if (buttons.length !== this.list.children.length || buttons.some((button, i) => button !== this.list.children[i])) {
      this.list.replaceChildren(...buttons);
    }
  }

  /** 選んでいるボタンは、地の明暗がほかと逆になる */
  private sampleColor(pressed: boolean): Color {
    return pressed === (this.settings.theme === 'light') ? LIGHT : DARK;
  }

  private renderItem(item: Item, loaded: LoadedBrush, color: Color): void {
    const { id, brush } = loaded;
    if (item.name.textContent !== brush.name) item.name.textContent = brush.name;
    const { smoothing: _, ...values } = brushSettings(this.settings, id, brush, this.selecting());
    const drawn = JSON.stringify([values, color, devicePixelRatio]);
    if (item.brush === brush && item.drawn === drawn) return;
    item.brush = brush;
    item.drawn = drawn;
    this.sampler.draw(item.sample, loaded, { ...values, smoothing: 0 }, color);
  }

  private setSize(size: number): void {
    const rounded = size < 10 ? Math.round(size * 2) / 2 : Math.round(size);
    this.patch({ size: Math.min(MAX_SIZE, Math.max(1, rounded)) });
  }

  private bindRange(key: Exclude<keyof BrushDefaults, 'size'>): void {
    const input = element<HTMLInputElement>(key);
    input.addEventListener('input', () => this.patch({ [key]: Number(input.value) }));
  }

  private show(key: string, value: number, text: string): void {
    element<HTMLInputElement>(key).value = String(value);
    element<HTMLOutputElement>(`${key}-value`).value = text;
  }

  private patch(patch: Partial<BrushSettings>): void {
    const { current } = this;
    if (!current) return;
    const key = this.key(current);
    this.settings.brushes[key] = { ...this.settings.brushes[key], ...patch };
    this.changed();
  }

  private changed(): void {
    this.render();
    this.onChange();
  }
}

function createItem(id: string): Item {
  const button = document.createElement('button');
  button.dataset.brush = id;
  button.title = `extensions/brushes/${id}.ts`;
  const name = document.createElement('span');
  const sample = document.createElement('canvas');
  sample.setAttribute('aria-hidden', 'true');
  button.append(name, sample);
  return { button, name, sample, brush: null, drawn: '' };
}
