import type { PaintDocument, Structure } from './document';
import { writeParams } from './extension/programs';
import { isLocked, replaceNode } from './layer-tree';
import type { ExtensionRegistry, LoadedFilter } from './extension/registry';
import { buildParamFields } from './param-fields';
import type { Renderer, Surface } from './renderer';
import { paramValues, type ParamValues } from './settings';
import { element } from './ui';

export interface FilterHost {
  renderer: Renderer;
  registry: ExtensionRegistry;
  document(): PaintDocument<unknown>;
  isBusy(): boolean;
  changed(): void;
  /** 次のフレームで画面を更新させる。その中で flush が呼ばれる */
  requestFrame(): void;
  notify(message: string): void;
}

interface Session {
  loaded: LoadedFilter;
  values: ParamValues;
  source: Surface;
  /** フィルタをかけた結果。元のレイヤーと差し替えて見せる */
  target: Surface;
  structure: Structure;
}

/** フィルタを選び、結果を見ながら調整して、選んでいるレイヤーに適用する */
export class FilterPanel {
  private readonly list = element('filters');
  private readonly panel = element('filter-panel');
  private session: Session | null = null;
  private syncParams: (values: ParamValues) => void = () => {};
  /** 値を変えた後、まだかけ直していないか */
  private pending = false;

  constructor(private readonly host: FilterHost) {
    this.list.addEventListener('click', (e) => {
      const button = (e.target as Element).closest<HTMLElement>('button');
      if (button) this.start(button.dataset.filter!);
    });
    element('filterApply').addEventListener('click', () => this.apply());
    element('filterCancel').addEventListener('click', () => this.cancel());
    window.addEventListener('keydown', (e) => {
      if (!this.session || e.isComposing) return;
      if (e.key === 'Escape') this.cancel();
      else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) this.apply();
      else return;
      e.preventDefault();
    });
  }

  /** 調整している間は、絵やレイヤーを変えられない */
  get open(): boolean {
    return this.session !== null;
  }

  /** 拡張が読み込まれたり書き換えられたりした後に呼ぶ */
  render(): void {
    this.list.replaceChildren(...this.host.registry.filters.map(({ id, filter }) => {
      const button = document.createElement('button');
      button.dataset.filter = id;
      button.textContent = filter.name;
      button.title = `extensions/filters/${id}.ts`;
      return button;
    }));

    const { session } = this;
    if (!session) return;
    const latest = this.host.registry.filter(session.loaded.id);
    if (!latest) {
      this.cancel();
    } else if (latest !== session.loaded) {
      // 調整中に拡張が保存されたら、今の値のまま新しい版でかけ直す
      session.loaded = latest;
      session.values = paramValues(latest.filter.params ?? {}, session.values);
      this.show();
      this.request();
    }
  }

  private start(id: string): void {
    const { host } = this;
    const loaded = host.registry.filter(id);
    if (!loaded || this.session || host.isBusy()) return;
    const layer = host.document().active;
    const refused = layer.kind !== 'layer' ? 'フィルタをかけるレイヤーを選んでください'
      : !layer.visible ? '非表示のレイヤーにはフィルタをかけられません'
      : isLocked(host.document().structure.layers, layer.id) ? 'ロックしたレイヤーにはフィルタをかけられません'
      : layer.alphaLocked && !loaded.filter.colorOnly ? '透明部分を保護しているので、色だけを変えるフィルタしか使えません'
      : null;
    if (layer.kind !== 'layer' || refused) {
      host.notify(refused!);
      return;
    }
    const target = host.renderer.createSurface();
    const { structure } = host.document();
    this.session = {
      loaded,
      values: paramValues(loaded.filter.params ?? {}),
      source: layer.surface,
      target,
      structure: {
        ...structure,
        layers: replaceNode(structure.layers, layer.id, { ...layer, surface: target }),
      },
    };
    this.show();
    this.request();
    host.document().preview(this.session.structure);
    host.changed();
  }

  private show(): void {
    const { loaded: { filter }, values } = this.session!;
    element('filter-name').textContent = filter.name;
    this.syncParams = buildParamFields(element('filter-params'), filter.params ?? {}, (key, value) => {
      this.session!.values = { ...this.session!.values, [key]: value };
      this.syncParams(this.session!.values);
      this.request();
    });
    this.syncParams(values);
    this.panel.hidden = false;
  }

  /** スライダーは 1 フレームに何度も動くので、まとめて 1 回だけかけ直す */
  private request(): void {
    this.pending = true;
    this.host.requestFrame();
  }

  /** 画面を更新する直前に呼ぶ */
  flush(): void {
    if (!this.pending || !this.session) return;
    this.pending = false;
    const { loaded, values, source, target } = this.session;
    const { renderer } = this.host;
    writeParams(renderer.device, loaded.program, loaded.filter.params ?? {}, values);
    renderer.runFilter(loaded.program, source, target);
  }

  private apply(): void {
    if (!this.session) return;
    this.flush(); // まだ反映していない調整を取りこぼさない
    const { structure } = this.session;
    this.close();
    this.host.document().apply(structure);
    this.host.changed();
  }

  private cancel(): void {
    if (!this.session) return;
    const { target } = this.session;
    this.close();
    this.host.document().cancelPreview();
    this.host.renderer.destroySurface(target);
    this.host.changed();
  }

  private close(): void {
    this.pending = false;
    this.session = null;
    this.panel.hidden = true;
    this.host.renderer.releaseFilterSteps();
  }
}
