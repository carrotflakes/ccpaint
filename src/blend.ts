/**
 * レイヤーの合成モード。並び順が、そのまま layer.wgsl に渡す番号になる。
 * op は OpenRaster での名前で、Krita や GIMP と共通。
 */
export const BLEND_MODES = {
  normal: { name: '通常', group: '', op: 'svg:src-over' },
  darken: { name: '比較(暗)', group: '暗くする', op: 'svg:darken' },
  multiply: { name: '乗算', group: '暗くする', op: 'svg:multiply' },
  colorBurn: { name: '焼き込みカラー', group: '暗くする', op: 'svg:color-burn' },
  lighten: { name: '比較(明)', group: '明るくする', op: 'svg:lighten' },
  screen: { name: 'スクリーン', group: '明るくする', op: 'svg:screen' },
  colorDodge: { name: '覆い焼きカラー', group: '明るくする', op: 'svg:color-dodge' },
  add: { name: '加算', group: '明るくする', op: 'svg:plus' },
  overlay: { name: 'オーバーレイ', group: '明暗を強める', op: 'svg:overlay' },
  softLight: { name: 'ソフトライト', group: '明暗を強める', op: 'svg:soft-light' },
  hardLight: { name: 'ハードライト', group: '明暗を強める', op: 'svg:hard-light' },
  difference: { name: '差の絶対値', group: '色を変える', op: 'svg:difference' },
  hue: { name: '色相', group: '色を変える', op: 'svg:hue' },
  saturation: { name: '彩度', group: '色を変える', op: 'svg:saturation' },
  color: { name: 'カラー', group: '色を変える', op: 'svg:color' },
  luminosity: { name: '輝度', group: '色を変える', op: 'svg:luminosity' },
} as const satisfies Record<string, { name: string; group: string; op: string }>;

export type BlendMode = keyof typeof BLEND_MODES;

const MODES = Object.keys(BLEND_MODES) as BlendMode[];

export function blendIndex(mode: BlendMode): number {
  return MODES.indexOf(mode);
}

/** 知らない名前なら undefined */
export function blendFromOp(op: string): BlendMode | undefined {
  return MODES.find((mode) => BLEND_MODES[mode].op === op);
}

/** 選択欄の中身を、似た効果ごとに分けて作る */
export function blendOptions(): HTMLElement[] {
  const groups = new Map<string, HTMLElement[]>();
  for (const mode of MODES) {
    const { name, group } = BLEND_MODES[mode];
    groups.set(group, [...(groups.get(group) ?? []), new Option(name, mode)]);
  }
  return [...groups].flatMap(([label, options]) => {
    if (!label) return options;
    const box = document.createElement('optgroup');
    box.label = label;
    box.append(...options);
    return [box];
  });
}
