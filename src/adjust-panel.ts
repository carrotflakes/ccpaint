import type { PaintDocument, Structure } from './document';
import type { ExtensionRegistry, LoadedFilter } from './extension/registry';
import { isLocked, replaceNode, type NodeId } from './layer-tree';
import { buildParamFields } from './param-fields';
import { paramValues, type ParamValues } from './settings';
import { element } from './ui';

export interface AdjustHost {
  registry: ExtensionRegistry;
  document(): PaintDocument<unknown>;
  isBusy(): boolean;
  changed(): void;
}

/** 調整レイヤーを選んでいる間だけ出る、その設定 */
export class AdjustPanel {
  private readonly panel = element('adjust-panel');
  private readonly fields = element('adjust-params');
  /** 欄を作ったときのレイヤーとフィルタ。変わったら作り直す */
  private shown: { id: NodeId; loaded: LoadedFilter } | null = null;
  private syncParams: (values: ParamValues) => void = () => {};

  constructor(private readonly host: AdjustHost) {
    // スライダーを離したときに、動かし始めからの変更をまとめて履歴に積む
    this.fields.addEventListener('change', () => {
      if (host.isBusy() || !this.shown) return;
      host.document().apply(host.document().structure);
      host.changed();
    });
  }

  render(): void {
    const { active, structure } = this.host.document();
    const loaded = active.kind === 'adjust' ? this.host.registry.filter(active.filter) : undefined;
    this.panel.hidden = !loaded;
    if (active.kind !== 'adjust' || !loaded) {
      this.shown = null;
      return;
    }
    this.fields.inert = isLocked(structure.layers, active.id);
    const params = loaded.filter.params ?? {};
    if (this.shown?.id !== active.id || this.shown.loaded !== loaded) {
      this.shown = { id: active.id, loaded };
      element('adjust-name').textContent = loaded.filter.name;
      this.syncParams = buildParamFields(this.fields, params, (key, value) => {
        if (this.host.isBusy()) return;
        this.host.document().preview(this.with(key, value));
        this.host.changed();
      });
    }
    this.syncParams(paramValues(params, active.params));
  }

  private with(key: string, value: number | boolean | string): Structure {
    const { active, structure } = this.host.document();
    if (active.kind !== 'adjust') return structure;
    const next = { ...active, params: { ...active.params, [key]: value } };
    return { ...structure, layers: replaceNode(structure.layers, active.id, next) };
  }
}
