/**
 * 拡張(ブラシとフィルタ)を書くための API。拡張からは `import { … } from 'ccpaint'` で使う。
 * 書き方の説明は extensions/README.md にある。
 */

/** 0〜1 の [赤, 緑, 青] */
export type Color = readonly [number, number, number];

// ---------------------------------------------------------------- 設定項目

export interface SliderParam {
  readonly type: 'slider';
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly default: number;
  readonly step: number;
  readonly unit: string;
}

export interface ToggleParam {
  readonly type: 'toggle';
  readonly label: string;
  readonly default: boolean;
}

export interface ColorParam {
  readonly type: 'color';
  readonly label: string;
  /** #rrggbb */
  readonly default: string;
}

export type Param = SliderParam | ToggleParam | ColorParam;
export type Params = Readonly<Record<string, Param>>;

/** 設定項目の今の値。スライダーは number、切り替えは boolean、色は '#rrggbb' */
export type Values<P extends Params> = {
  readonly [K in keyof P]: P[K] extends ToggleParam ? boolean
    : P[K] extends SliderParam ? number
    : P[K] extends ColorParam ? string
    : number | boolean | string;
};

/** 数値を選ぶスライダー。step を省くと、範囲に応じて 1 か 0.01 になる */
export function slider(
  label: string,
  min: number,
  max: number,
  initial: number,
  options: { step?: number; unit?: string } = {},
): SliderParam {
  const { step = max - min > 5 ? 1 : 0.01, unit = '' } = options;
  return { type: 'slider', label, min, max, default: initial, step, unit };
}

/** オンとオフの切り替え。WGSL からは 1.0 / 0.0 に見える */
export function toggle(label: string, initial: boolean): ToggleParam {
  return { type: 'toggle', label, default: initial };
}

/** 色。フィルタだけで使える。WGSL からは、不透明な vec4f に見える */
export function color(label: string, initial: string): ColorParam {
  return { type: 'color', label, default: initial };
}

// ---------------------------------------------------------------- ブラシ

/** 手ぶれ補正と筆圧の処理を終えた、線の上の 1 点。長さの単位は紙の px */
export interface StrokePoint {
  readonly x: number;
  readonly y: number;
  /** 筆圧(0〜1)。マウスでは速く動かすほど小さくなる */
  readonly pressure: number;
  /** 「太さ」「最小の太さ」「筆圧の硬さ」「入り抜き」を反映した直径 */
  readonly size: number;
  /** 線の進む向き(ラジアン)。右が 0、下が π/2 */
  readonly angle: number;
  /** 描き始めからの道のり */
  readonly distance: number;
  /** ペンの速さ(画面の px / ミリ秒)。ゆっくりで 0.3、素早い線で 3 くらい */
  readonly speed: number;
  /** 描き始めからの時間(ミリ秒) */
  readonly time: number;
  /** ペンが倒れている方向と量。長さが 0 なら垂直、1 なら真横。マウスでは常に 0 */
  readonly tiltX: number;
  readonly tiltY: number;
}

/** 線分の端点。StrokePoint をそのまま渡せる */
export interface LineEnd {
  readonly x: number;
  readonly y: number;
  /** 直径 */
  readonly size: number;
  /** 0〜1。省略時は 1 */
  readonly opacity?: number;
  /** 描き始めからの道のり。シェーダーの m.along になる */
  readonly distance?: number;
}

export interface MarkOptions {
  /** 省略時は今の描画色 */
  readonly color?: Color;
  /** シェーダーの m.data に渡す最大 4 つの数 */
  readonly data?: readonly number[];
}

export interface Stamp extends MarkOptions {
  readonly x: number;
  readonly y: number;
  /** 長いほうの直径 */
  readonly size: number;
  /** 長いほうの軸の向き(ラジアン) */
  readonly angle?: number;
  /** 短径 ÷ 長径。1 で正円、小さいほど細長い */
  readonly aspect?: number;
  /** 0〜1。省略時は 1 */
  readonly opacity?: number;
}

/** 紙から拾った色 */
export interface Sampled {
  /** 塗られている所だけの平均の色。何も塗られていなければ黒 */
  readonly color: Color;
  /** 平均の濃さ。0 なら何も塗られていない、1 ならすき間なく塗られている */
  readonly alpha: number;
}

export interface BrushContext<P extends Params> {
  /** 「太さ」スライダーの値。筆圧や入り抜きを含まない直径 */
  readonly size: number;
  /** 今の描画色 */
  readonly color: Color;
  readonly params: Values<P>;
  /** 0 以上 1 未満の乱数。描き直しても同じ並びになる。Math.random は使わないこと */
  random(): number;
}

export interface Step<P extends Params, S> extends BrushContext<P> {
  readonly point: StrokePoint;
  /** 1 つ前の点。描き始めだけ null */
  readonly prev: StrokePoint | null;
  /** 描き始めを 0 とする通し番号 */
  readonly index: number;
  /** state() が返したもの。書き換えてよい */
  readonly state: S;
  /** 太さと濃さがなめらかに変わる、端の丸い線分を描く */
  line(from: LineEnd, to: LineEnd, options?: MarkOptions): void;
  /** 円か楕円を 1 つ置く */
  stamp(stamp: Stamp): void;
  /**
   * 描いているレイヤーの、円の中の平均の色を調べる。sample(point) でブラシの下の色になる。
   * この線がすでに塗った分も含む。ブラシに sampling: true が必要
   */
  sample(at: { readonly x: number; readonly y: number; readonly size: number }): Sampled;
}

/** ブラシごとに保存される共通設定の初期値 */
export interface BrushDefaults {
  /** 太さ(px、1〜200) */
  size: number;
  /** 筆圧 0 のときの太さ(%、0〜100) */
  minSize: number;
  /** 手ぶれ補正(0〜100) */
  smoothing: number;
  /** 入り・抜きの長さ(px、0〜300) */
  taperIn: number;
  taperOut: number;
}

export interface Brush<P extends Params = Params, S = unknown> {
  /** 画面に出す名前 */
  name: string;
  /** 一覧での並び順。小さいほど前 */
  order?: number;
  /** true なら消しゴム。色は無視され、濃さの分だけ消える */
  erase?: boolean;
  /**
   * 1 本の線の中で重なった部分の扱い。
   * 'max'(既定)は濃いほうを残すので、重ねてもむらにならない。'build' は塗り重ねるほど濃くなる
   */
  blend?: 'max' | 'build';
  /** true なら step の中で sample() を使える。描き始めにレイヤーを読み取るので、わずかに待ち時間が増える */
  sampling?: boolean;
  defaults?: Partial<BrushDefaults>;
  params?: P;
  /**
   * step を呼ぶ間隔(px)。stamp を並べるブラシで指定する。
   * 省略すると曲線を描くのに必要な細かさになり、線の終点でも必ず呼ばれる。line を使うブラシ向け
   */
  spacing?: number | ((context: { point: StrokePoint; size: number; params: Values<P> }) => number);
  /** 1 本の線の間だけ持ち越す値を作る。数値・配列・オブジェクトだけで作ること(関数やクラスは不可) */
  state?(context: BrushContext<P>): S;
  /** 線の上の点ごとに順に呼ばれる。line か stamp で描く */
  step(step: Step<P, S>): void;
  /** `fn shade(m: Mark) -> vec4f` を含む WGSL。省略すると縁のなめらかな単色になる */
  shader?: string;
}

/** 型を付けるための関数。渡したものをそのまま返す */
export function defineBrush<const P extends Params = {}, S = undefined>(brush: Brush<P, S>): Brush<P, S> {
  return brush;
}

// ---------------------------------------------------------------- フィルタ

export interface Filter<P extends Params = Params> {
  /** 画面に出す名前 */
  name: string;
  /** 一覧での並び順。小さいほど前 */
  order?: number;
  params?: P;
  /**
   * true なら、画素の色だけを変えるフィルタ。濃さは変えず、source(p) と original(p) は自分の位置だけを読むこと。
   * 下の絵の色を変え続ける「調整レイヤー」としても使えるようになる。passes は使えない
   */
  colorOnly?: boolean;
  /** render を繰り返す回数(1〜8、既定は 1)。2 回目からは source() が前回の結果を返す */
  passes?: number;
  /** `fn render(p: vec2f) -> vec4f` を含む WGSL */
  shader: string;
}

/** 型を付けるための関数。渡したものをそのまま返す */
export function defineFilter<const P extends Params = {}>(filter: Filter<P>): Filter<P> {
  return filter;
}

// ---------------------------------------------------------------- 色の道具

/** 色相(0〜1)・彩度(0〜1)・明度(0〜1)から色を作る */
export function hsv(hue: number, saturation: number, value: number): Color {
  const channel = (n: number) => {
    const k = (((n + hue * 6) % 6) + 6) % 6;
    return value * (1 - saturation * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return [channel(5), channel(3), channel(1)];
}

/** 色を [色相, 彩度, 明度] に分ける。どれも 0〜1 */
export function toHsv([r, g, b]: Color): [number, number, number] {
  const max = Math.max(r, g, b);
  const range = max - Math.min(r, g, b);
  if (range === 0) return [0, 0, max];
  const sixth = max === r ? (g - b) / range : max === g ? 2 + (b - r) / range : 4 + (r - g) / range;
  return [(sixth / 6 + 1) % 1, range / max, max];
}

/** 2 つの色を混ぜる。t が 0 なら a、1 なら b */
export function mix(a: Color, b: Color, t: number): Color {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
