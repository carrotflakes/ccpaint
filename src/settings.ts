import type { BrushSetup } from './extension/brush-stroke';
import type { Brush, BrushDefaults, Color, Params } from './extension/api';

export type Device = 'pen' | 'mouse';
export type ParamValues = Record<string, number | boolean | string>;

export interface BrushSettings extends BrushDefaults {
  params: ParamValues;
}

export interface Settings {
  /** 使っているブラシと、描く・消すそれぞれで最後に使ったブラシ */
  brush: string;
  ink: string;
  eraser: string;
  /** 選択ペンに使うブラシ。描くときとは別に選ぶ */
  selector: string;
  /** ブラシごと(選択ペンのときは selectorKey ごと)に、初期値から変えた項目だけを持つ。拡張の初期値の変更が、触っていない項目に効く */
  brushes: Record<string, Partial<BrushSettings>>;
  /** 塗りつぶしと自動選択で共通の設定。変えた項目だけを持つ */
  region: ParamValues;
  /** ゆがみの設定。変えた項目だけを持つ */
  warp: ParamValues;
  color: string;
  /** 最近使った色。新しい順 */
  recent: string[];
  palette: string[];
  /** ブラシの「くわしい設定」を開いているか */
  brushDetails: boolean;
  /** -100(柔らかい)〜100(硬い) */
  pressureCurve: number;
  taperTarget: 'mouse' | 'all';
  /** 0〜100 */
  mouseSpeed: number;
  /** 色とレイヤーのパネルに触れた指を無視するか。auto は、初めてペンを使ったときに ignore になる */
  panelTouch: 'auto' | 'ignore' | 'allow';
  /** 道具を右、パネルを左に置くか */
  mirrored: boolean;
  theme: 'dark' | 'light';
  /** 資料の窓。場所と大きさは CSS ピクセル */
  reference: { open: boolean; x: number; y: number; width: number; height: number };
  /** Windows アプリで拡張を読むフォルダ。空なら標準の場所 */
  extensionFolder: string;
  /** 前回「新規」で選んだ紙の大きさ(px) */
  paperWidth: number;
  paperHeight: number;
}

const DEFAULTS: Settings = {
  brush: 'pen',
  ink: 'pen',
  eraser: 'eraser',
  selector: 'pen',
  brushes: {},
  region: {},
  warp: {},
  color: '#1a1a1f',
  recent: [],
  palette: [
    '#1a1a1f', '#5a5a62', '#a8a8ae', '#ffffff', '#f7d9c4', '#f4a27a',
    '#e8582f', '#a93a24', '#f2c14b', '#4d8a78', '#4f93a3', '#25506a',
  ],
  brushDetails: false,
  pressureCurve: 0,
  taperTarget: 'mouse',
  mouseSpeed: 60,
  panelTouch: 'auto',
  mirrored: false,
  theme: 'dark',
  reference: { open: false, x: 0, y: 0, width: 320, height: 320 }, // パネルに隠れない所まで寄せて置く
  extensionFolder: '',
  paperWidth: 2400,
  paperHeight: 1600,
};

const BRUSH_DEFAULTS: BrushDefaults = { size: 10, minSize: 0, smoothing: 30, taperIn: 0, taperOut: 0 };

/** 選択ペンは、線を描くより太いほうが塗りやすい */
const SELECTOR_SIZE = 40;

const KEY = 'ccpaint.settings';

export function loadSettings(): Settings {
  const settings: Settings = structuredClone(DEFAULTS);
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    for (const [key, value] of Object.entries(saved)) {
      if (key in DEFAULTS && typeof value === typeof DEFAULTS[key as keyof Settings] && value !== null) {
        Object.assign(settings, { [key]: value });
      }
    }
    if (!('brushes' in saved)) settings.brushes = migrate(saved);
    const { open, ...box } = { ...DEFAULTS.reference, ...settings.reference };
    settings.reference = Object.values(box).every(Number.isFinite) ? { ...box, open: open === true } : { ...DEFAULTS.reference };
    for (const key of ['recent', 'palette'] as const) {
      const colors: unknown = settings[key];
      settings[key] = Array.isArray(colors) ? colors.filter((c) => typeof c === 'string' && /^#[0-9a-f]{6}$/.test(c)) : DEFAULTS[key];
    }
  } catch {
    // 壊れた設定は捨てて既定値で始める
  }
  return settings;
}

/** ブラシがペンと消しゴムだけで、設定を共有していた頃の値を引き継ぐ */
function migrate(old: Record<string, unknown>): Settings['brushes'] {
  const pick = (from: Record<string, string>) => Object.fromEntries(
    Object.entries(from).flatMap(([to, key]) => (typeof old[key] === 'number' ? [[to, old[key]]] : [])),
  );
  return {
    pen: pick({ size: 'penSize', minSize: 'minSize', smoothing: 'smoothing', taperIn: 'taperIn', taperOut: 'taperOut' }),
    eraser: pick({ size: 'eraserSize', minSize: 'minSize', smoothing: 'smoothing' }),
  };
}

export function saveSettings(settings: Settings): void {
  localStorage.setItem(KEY, JSON.stringify(settings));
}

/** 書き出したファイルの中身で、今の設定を置き換える。使うには、画面を読み込み直す */
export function replaceSettings(text: string): void {
  const saved: unknown = JSON.parse(text);
  if (typeof saved !== 'object' || saved === null || !('brushes' in saved)) throw new Error('ccpaint の設定ではありません');
  localStorage.setItem(KEY, JSON.stringify(saved));
}

/** 選択ペンのときの設定は、描くときと混ざらないように分けて持つ */
export function selectorKey(id: string): string {
  return `select/${id}`;
}

/** 初期値に、保存されている変更を重ねたもの。selecting なら選択ペンのときの設定 */
export function brushSettings(settings: Settings, id: string, brush: Brush, selecting = false): BrushSettings {
  const saved = settings.brushes[selecting ? selectorKey(id) : id] ?? {};
  return {
    ...BRUSH_DEFAULTS, ...brush.defaults, ...(selecting ? { size: SELECTOR_SIZE } : {}), ...saved, 
    params: paramValues(brush.params ?? {}, saved.params),
  };
}

/** 保存された値のうち、今の定義に合うものだけを使う。拡張が書き換えられて項目が変わっても壊れない */
export function paramValues(params: Params, saved: ParamValues = {}): ParamValues {
  return Object.fromEntries(Object.entries(params).map(([key, param]) => {
    const value = saved[key];
    if (param.type === 'toggle') return [key, typeof value === 'boolean' ? value : param.default];
    if (param.type === 'color') return [key, typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value) ? value : param.default];
    return [key, typeof value === 'number' ? Math.min(param.max, Math.max(param.min, value)) : param.default];
  }));
}

export function brushSetup(
  settings: Settings,
  { size, minSize, smoothing, taperIn, taperOut, params }: BrushSettings,
  device: Device,
  unit: number,
  seed: number,
): BrushSetup {
  const taper = settings.taperTarget === 'all' || device === 'mouse';
  return {
    size,
    color: parseColor(settings.color),
    params,
    seed,
    path: {
      size,
      minSize: minSize / 100,
      pressureGamma: Math.pow(2, settings.pressureCurve / 50),
      // 弱い側を細かく調整できるようにする。100 で画面上の前後 150px
      smoothRadius: Math.pow(smoothing / 100, 1.6) * 150 * unit,
      taperIn: taper ? taperIn : 0,
      taperOut: taper ? taperOut : 0,
      unit,
    },
  };
}

export function parseColor(hex: string): Color {
  const value = Number.parseInt(hex.slice(1), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}
