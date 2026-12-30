import type { Structure } from './document';
import { slider } from './extension/api';
import { buildParamFields } from './param-fields';
import { adjuster, type Adjust } from './selection-adjust';
import type { ParamValues } from './settings';
import type { Picture, ToolHost } from './tool';
import { element } from './ui';

const MOST = 100;
const PARAMS = {
  grow: slider('広げる(−は狭める)', -MOST, MOST, 0, { unit: 'px' }),
  blur: slider('ぼかす', 0, MOST, 0, { unit: 'px' }),
};
const NONE = { grow: 0, blur: 0 };

export interface SelectionPanelHost extends Pick<ToolHost, 'renderer' | 'changed' | 'requestFrame'> {
  document(): Picture;
  isBusy(): boolean;
}

/** 選択範囲を、結果を見ながら広げたり、狭めたり、ぼかしたりする */
export class SelectionPanel {
  private readonly panel = element('selection-panel');
  private readonly apply = element<HTMLButtonElement>('adjustSelectionApply');
  private readonly syncParams: (values: ParamValues) => void;
  private session: { before: Structure; adjust: Adjust } | null = null;
  private values = NONE;
  /** 値を変えた後、まだ計算し直していないか */
  private pending = false;

  constructor(private readonly host: SelectionPanelHost) {
    this.syncParams = buildParamFields(element('selection-params'), PARAMS, (key, value) => {
      this.values = { ...this.values, [key]: value };
      this.syncParams(this.values);
      this.pending = true;
      host.requestFrame();
    });
    element('adjustSelection').addEventListener('click', () => this.start());
    element('adjustSelectionCancel').addEventListener('click', () => this.finish(false));
    this.apply.addEventListener('click', () => this.finish(true));
    window.addEventListener('keydown', (e) => {
      if (!this.session || e.isComposing) return;
      if (e.key === 'Escape') this.finish(false);
      else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) this.finish(true);
      else return;
      e.preventDefault();
    });
  }

  /** 調整している間は、絵やレイヤーを変えられない */
  get open(): boolean {
    return this.session !== null;
  }

  private start(): void {
    const { host } = this;
    const { structure } = host.document();
    if (this.session || !structure.selection || host.isBusy()) return;
    this.session = { before: structure, adjust: adjuster(structure.selection, MOST, MOST) };
    this.values = NONE;
    this.syncParams(NONE);
    this.showEmpty(false);
    this.panel.hidden = false;
    // ぼけ具合は縁の線だけでは分からないので、選んでいない所に色を付けて見せる
    host.renderer.veil = true;
    host.changed();
  }

  /** 画面を更新する直前に呼ぶ */
  flush(): void {
    if (!this.pending || !this.session) return;
    this.pending = false;
    const { before, adjust } = this.session;
    const selection = adjust(this.values.grow, this.values.blur);
    this.showEmpty(!selection);
    this.host.document().preview({ ...before, selection });
  }

  private showEmpty(empty: boolean): void {
    element('selection-empty').hidden = !empty;
    this.apply.disabled = empty;
  }

  private finish(keep: boolean): void {
    if (!this.session) return;
    this.flush(); // まだ反映していない調整を取りこぼさない
    if (keep && this.apply.disabled) return;
    const document = this.host.document();
    const { before } = this.session;
    this.session = null;
    this.pending = false;
    this.panel.hidden = true;
    this.host.renderer.veil = false;
    if (keep && document.structure.selection !== before.selection) document.apply(document.structure);
    else document.cancelPreview();
    this.host.changed();
  }
}
