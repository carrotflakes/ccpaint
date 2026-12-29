import type { PointerInfo } from './input';
import { buildParamFields } from './param-fields';
import { REGION_PARAMS, type RegionValues } from './region-tool';
import type { SelectMode } from './selection';
import { paramValues, type ParamValues, type Settings } from './settings';
import type { ToolName } from './tool';
import { element } from './ui';

/** 道具ごとに見せる設定。id は index.html のもの */
const FIELDS: Record<string, ToolName[]> = {
  'brush-options': ['brush', 'selectPen'],
  'region-params': ['fill', 'wand'],
  'select-settings': ['wand', 'lasso', 'rect', 'selectPen'],
  'move-settings': ['move'],
};

const NAMES: Partial<Record<ToolName, string>> = {
  brush: 'ブラシ', fill: '塗りつぶし', wand: '自動選択', lasso: '投げ縄', rect: '長方形で選ぶ', selectPen: '選択ペン', move: '移動と変形',
};

/** ブラシ以外の道具の一覧と、その設定 */
export class ToolPanel {
  /** 起動したときは、いつもブラシから始める */
  tool: ToolName = 'brush';
  private mode: SelectMode = 'new';
  /** 選択ペンは、塗るたびに足していく */
  private penMode: SelectMode = 'add';
  private readonly list = element('tool-list');
  private readonly modes = element('select-modes');
  private readonly syncParams: (values: ParamValues) => void;

  constructor(private readonly settings: Settings, private readonly onChange: () => void) {
    this.list.addEventListener('click', (e) => {
      const button = (e.target as Element).closest<HTMLElement>('button');
      if (button) this.use(button.dataset.tool as ToolName);
    });
    this.modes.addEventListener('click', (e) => {
      const button = (e.target as Element).closest<HTMLElement>('button');
      if (!button) return;
      const mode = button.dataset.mode as SelectMode;
      if (this.tool === 'selectPen') this.penMode = mode;
      else this.mode = mode;
      this.render();
    });
    this.syncParams = buildParamFields(element('region-params'), REGION_PARAMS, (key, value) => {
      settings.region = { ...settings.region, [key]: value };
      this.changed();
    });
    this.render();
  }

  use(tool: ToolName): void {
    this.tool = tool;
    this.changed();
  }

  get region(): RegionValues {
    return paramValues(REGION_PARAMS, this.settings.region) as unknown as RegionValues;
  }

  /** キーを押しながらなら、選んでいるボタンより優先する */
  selectMode({ shift, alt, eraserEnd }: PointerInfo): SelectMode {
    return shift ? 'add' : alt || eraserEnd ? 'subtract' : this.tool === 'selectPen' ? this.penMode : this.mode;
  }

  render(): void {
    element('tool-name').textContent = NAMES[this.tool]!;
    for (const [id, tools] of Object.entries(FIELDS)) element(id).hidden = !tools.includes(this.tool);
    const press = (list: HTMLElement, key: string, value: string) => {
      for (const button of list.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset[key] === value));
      }
    };
    press(this.list, 'tool', this.tool);
    const pen = this.tool === 'selectPen';
    press(this.modes, 'mode', pen ? this.penMode : this.mode);
    this.modes.classList.toggle('three', !pen);
    this.modes.querySelector<HTMLElement>('[data-mode=new]')!.hidden = pen;
    for (const id of ['redraw', 'taper-fields']) element(id).hidden = pen;
    this.syncParams(paramValues(REGION_PARAMS, this.settings.region));
  }

  private changed(): void {
    this.render();
    this.onChange();
  }
}
