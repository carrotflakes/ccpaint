import type { PointerInfo } from './input';
import { buildParamFields } from './param-fields';
import { REGION_PARAMS, type RegionValues } from './region-tool';
import type { SelectMode } from './selection';
import { paramValues, type ParamValues, type Settings } from './settings';
import type { ToolName } from './tool';
import { element } from './ui';

/** 道具ごとに見せる設定。id は index.html のもの */
const FIELDS: Record<string, ToolName[]> = {
  'brush-options': ['brush'],
  'region-params': ['fill', 'wand'],
  'select-settings': ['wand', 'lasso', 'rect'],
  'move-settings': ['move'],
};

const NAMES: Partial<Record<ToolName, string>> = {
  brush: 'ブラシ', fill: '塗りつぶし', wand: '自動選択', lasso: '投げ縄', rect: '長方形で選ぶ', move: '移動と変形',
};

/** ブラシ以外の道具の一覧と、その設定 */
export class ToolPanel {
  /** 起動したときは、いつもブラシから始める */
  tool: ToolName = 'brush';
  private mode: SelectMode = 'new';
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
      this.mode = button.dataset.mode as SelectMode;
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
  selectMode({ shift, alt }: PointerInfo): SelectMode {
    return shift ? 'add' : alt ? 'subtract' : this.mode;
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
    press(this.modes, 'mode', this.mode);
    this.syncParams(paramValues(REGION_PARAMS, this.settings.region));
  }

  private changed(): void {
    this.render();
    this.onChange();
  }
}
