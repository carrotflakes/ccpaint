import type { Params } from './extension/api';
import type { ParamValues } from './settings';

/** 拡張の設定項目から、入力欄を作る。返り値の関数で表示を値に合わせる */
export function buildParamFields(
  container: HTMLElement,
  params: Params,
  onInput: (key: string, value: number | boolean | string) => void,
): (values: ParamValues) => void {
  const syncs: ((values: ParamValues) => void)[] = [];
  container.replaceChildren(...Object.entries(params).map(([key, param]) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.dataset.param = key;
    if (param.type === 'toggle') {
      label.className = 'check';
      input.type = 'checkbox';
      input.addEventListener('change', () => onInput(key, input.checked));
      label.append(input, param.label);
      syncs.push((values) => (input.checked = Boolean(values[key])));
      return label;
    }
    if (param.type === 'color') {
      label.className = 'check color';
      input.type = 'color';
      input.addEventListener('input', () => onInput(key, input.value));
      label.append(input, param.label);
      syncs.push((values) => (input.value = String(values[key])));
      return label;
    }
    label.className = 'field';
    input.type = 'range';
    input.min = String(param.min);
    input.max = String(param.max);
    input.step = String(param.step);
    input.addEventListener('input', () => onInput(key, Number(input.value)));
    const output = document.createElement('output');
    const digits = (String(param.step).split('.')[1] ?? '').length;
    label.append(param.label, output, input);
    syncs.push((values) => {
      input.value = String(values[key]);
      output.value = `${Number(values[key]).toFixed(digits)}${param.unit}`;
    });
    return label;
  }));
  return (values) => {
    for (const sync of syncs) sync(values);
  };
}
