# 拡張の書き方

ブラシとフィルタを、1 ファイル 1 機能で追加できる。標準のブラシとフィルタもここにあり、同じ API で書かれている。

この文書は、拡張を書く AI と人のための説明書。型の細かい定義は `../src/extension/api.ts` にある。

## 決まり

- ブラシは `brushes/名前.ts`、フィルタは `filters/名前.ts` に置く。ファイル名(英小文字とハイフン)が設定の保存に使われるので、後から変えない
- `export default defineBrush({ … })` か `export default defineFilter({ … })` を書く
- import できるのは `ccpaint` だけ。ほかの拡張、`src/`、npm パッケージは使わない
- 拡張を作るときに `src/` は変更しない。API で足りないことがあれば、変更せずに何が足りないかを伝える
- 画面に出す `name` と設定項目の名前は日本語にする
- `Math.random()`、`Date`、`step` の外の変数の書き換えは使わない(理由は「描き直しの仕組み」)

開発サーバー(`npm run dev`)が動いていれば、保存した瞬間に反映される。描いている絵は消えない。
Windows アプリの「拡張のフォルダ」に置いたファイルも、保存すると 1 秒ほどで反映される。
アプリで R キーを押すと、直前に描いた線を、今のブラシの新しい内容で描き直せる。

## 確認

ccpaint のリポジトリの中で書いたら、必ず実行する。Windows アプリのフォルダで書いたときは、アプリの右のパネルの上に出る間違いを見る(型は調べない)。

```sh
npm run check:extensions
```

型、全ブラシの描画、WGSL のコンパイル、実際の描画結果を調べる。新しいファイルも自動で対象になる。
開発中の間違いは、アプリの右のパネルの上と、開発サーバーの端末に `[拡張] ファイル名: 内容` の形で出る。

---

## ブラシ

一番小さいブラシ:

```ts
import { defineBrush } from 'ccpaint';

export default defineBrush({
  name: 'ペン',
  step({ prev, point, line }) {
    line(prev ?? point, point);
  },
});
```

手ぶれ補正、筆圧、入り抜きはアプリ側で済んでいる。`step` は、整えられた線の上の点ごとに順に呼ばれる。

一覧に出る線の見本も、この `step` で描かれる。絵を別に用意する必要はない。

### 定義できる項目

| 項目 | 内容 |
|---|---|
| `name` | 画面に出す名前。必須 |
| `step(s)` | 点ごとの描画。必須 |
| `order` | 一覧での順番。小さいほど前。省略時は 100 |
| `erase` | `true` なら消しゴム。色は無視され、濃さの分だけ消える |
| `blend` | 1 本の線の中で重なったときの扱い。`'max'`(既定)は濃いほうを残す。`'build'` は塗り重ねるほど濃くなる |
| `defaults` | 共通設定の初期値。`size`(1〜200px)、`minSize`(筆圧 0 での太さ、0〜100%)、`smoothing`(手ぶれ補正、0〜100)、`taperIn` / `taperOut`(入り抜き、0〜300px) |
| `params` | このブラシだけの設定項目 |
| `sampling` | `true` なら `step` で `sample()` を使える。下の色を拾うブラシ向け |
| `spacing` | `step` を呼ぶ間隔(px)。数値か `({ point, size, params }) => 数値` |
| `state(s)` | 1 本の線の間だけ持ち越す値を作る |
| `shader` | 見た目を決める WGSL |

`line` を使うなら `spacing` を省略する。曲線に必要な細かさで呼ばれ、線の終点にも必ず届く。
`stamp` を並べるなら `spacing` を指定する。目安は、なめらかに見せるなら太さの 5〜10%、粒を見せるなら 50% 以上。

`line` は継ぎ目が重なるので、薄い色で使うときは `blend` を `'max'` のままにする。

### step に渡されるもの

| 名前 | 内容 |
|---|---|
| `point` | 今の点 |
| `prev` | 1 つ前の点。描き始めだけ `null` |
| `index` | 0 からの通し番号 |
| `params` | 設定項目の今の値 |
| `size` | 「太さ」スライダーの値。筆圧を含まない |
| `color` | 描画色。0〜1 の `[赤, 緑, 青]` |
| `state` | `state()` が作った値。書き換えてよい |
| `random()` | 0 以上 1 未満の乱数 |
| `line(from, to, options?)` | 端の丸い線分。太さと濃さは両端の間でなめらかに変わる |
| `stamp(stamp)` | 円か楕円を 1 つ置く |
| `sample(at)` | 描いているレイヤーの色を拾う。`sampling: true` が必要 |

`point` の中身(長さは紙の px、角度はラジアン):

| 名前 | 内容 |
|---|---|
| `x`, `y` | 位置 |
| `size` | 筆圧・最小の太さ・入り抜きを反映した直径。普通はこれを使う |
| `pressure` | 筆圧 0〜1。マウスでは速いほど小さい |
| `angle` | 進む向き。右が 0、下が π/2 |
| `distance` | 描き始めからの道のり |
| `speed` | 画面上の速さ(px/ミリ秒)。ゆっくりで 0.3、素早い線で 3 くらい |
| `time` | 描き始めからの時間(ミリ秒) |
| `tiltX`, `tiltY` | ペンが倒れている方向と量。長さ 0 が垂直、1 が真横。マウスでは常に 0 |

`line` の端点は `{ x, y, size, opacity?, distance? }`。`point` をそのまま渡せる。`options` は `{ color?, data? }`。

`stamp` は `{ x, y, size, angle?, aspect?, opacity?, color?, data? }`。`size` は長いほうの直径、`aspect` は短径 ÷ 長径(1 で正円)。
`point` を展開して `stamp({ ...point })` とすると `angle` も渡り、進む向きに回る。

1 回の `step` で描けるのは 2000 個まで。

`sample({ x, y, size })` は、直径 `size` の円の中の平均を `{ color, alpha }` で返す。

- `color` は塗られている所だけの平均の色(アルファは掛かっていない)。`alpha` は平均の濃さで、0 なら何も塗られていない
- 描いているレイヤーだけを見る。ほかのレイヤーの線は混ざらない
- 同じ線がすでに塗った分も含む。1 本の線で往復すれば、混ぜた色をさらに混ぜられる。ブラシの真下は自分が塗った色ばかりになるので、元の色を拾うなら進む先を調べる
- 太さの 10 分の 1 ほどの粗さで計算した近似値。細かい模様を写し取る用途には向かない
- 色を持ち運ぶときは `state` に入れる(`brushes/mix.ts` が例)

### 設定項目

```ts
params: {
  count: slider('本数', 1, 40, 12),                        // 名前, 最小, 最大, 初期値
  width: slider('幅', 0.5, 8, 2, { step: 0.5, unit: 'px' }),
  wet: toggle('にじませる', false),
}
```

フィルタだけは、色も選べる。`tint: color('色', '#c8705a')` と書くと、WGSL では `params.tint` が不透明な `vec4f` になる。

スライダーと切り替えが自動で画面に出る。`step` では `params.count`、WGSL では `params.count`(f32)で読む。`toggle` は WGSL では 1.0 か 0.0。
名前は英小文字で始まる英数字。WGSL の予約語(`filter`、`smooth`、`final`、`target`、`pass`、`shared` など)は使えない。

### 状態と、描き直しの仕組み

線の末尾は、次の入力で形が変わる。そのためアプリは、末尾だけを毎フレーム仮に描き、捨てて描き直している。
仮に描くときは `state` と `random()` の複製が使われるので、この 2 つだけを使っていれば、途中の見た目と描き終えた線が一致する。

- `state` は数値、文字列、配列、ただのオブジェクトだけで作る。関数やクラスのインスタンスは入れられない
- 前回の値を覚えておきたいときは `state` に入れる。`step` の外の変数は使わない

```ts
import { defineBrush, type LineEnd } from 'ccpaint';

export default defineBrush({
  name: '揺れる線',
  state: () => ({ last: null as LineEnd | null, phase: 0 }),
  step({ point, prev, state, line }) {
    state.phase += (prev ? point.distance - prev.distance : 0) * 0.1;
    const shift = Math.sin(state.phase) * point.size;
    const end = {
      ...point,
      x: point.x - Math.sin(point.angle) * shift, // 進む向きに対して横へずらす
      y: point.y + Math.cos(point.angle) * shift,
      size: 2,
    };
    line(state.last ?? end, end);
    state.last = end;
  },
});
```

### 見た目を変える WGSL

`fn shade(m: Mark) -> vec4f` を書く。線分やスタンプの画素ごとに呼ばれ、`vec4f(色, 濃さ)` を返す。色にアルファは掛けない。
省略したときと同じ内容:

```wgsl
fn shade(m: Mark) -> vec4f {
  return vec4f(m.color, m.coverage * m.opacity);
}
```

| `m.` | 内容 |
|---|---|
| `pos` | 紙の上の位置(px)。紙の目のように、紙に固定した模様に使う |
| `uv` | スタンプ: 中心が 0、縁が ±1。向きと `aspect` に沿う。線: `x` が中心からのずれ(±1)、`y` は 0 |
| `distance` | 縁までの距離(px)。内側が負 |
| `coverage` | 縁をなめらかにした形。0〜1 |
| `color`, `opacity` | TypeScript から渡した色と濃さ |
| `along` | 描き始めからの道のり(px)。破線などに使う |
| `radius` | その場所の半径(px) |
| `random` | 印ごとの乱数 0〜1 |
| `data` | TypeScript から渡した `data`(vec4f) |

- 描けるのは印を囲む四角形の中だけ。円からはみ出す形も、一辺が `size` の正方形の中なら `coverage` を使わずに描ける
- 縁をギザギザにしないため、形は `step()` でなく `clamp(0.5 - 距離px, 0.0, 1.0)` や `smoothstep` で作る

ブラシとフィルタの両方で使える関数:

| 関数 | 内容 |
|---|---|
| `hash(p: vec2f) -> f32` | 整数の格子ごとの乱数 0〜1 |
| `noise(p: vec2f) -> f32` | なめらかなむら 0〜1。`p` が 1 進むと 1 つの山か谷 |
| `fbm(p: vec2f) -> f32` | 細かさの違うむらを重ねたもの 0〜1 |
| `luminance(rgb: vec3f) -> f32` | 明るさ |
| `premultiply(c)`, `unpremultiply(c)` | アルファの乗算と、その逆(vec4f) |

`mark_` と `filter_` で始まる名前はアプリが使っているので、自分の関数には付けない。

### 色の関数(TypeScript)

`hsv(色相, 彩度, 明度)`、`toHsv(色)`、`mix(色, 色, 割合)`。値はどれも 0〜1。

```ts
const [h, s, v] = toHsv(color);
stamp({ ...point, color: hsv(h + point.distance / 2000, s, v) });
```

---

## フィルタ

選んでいるレイヤー全体(選択範囲があればその中)に、画素ごとの計算をかける。設定項目を動かすと、結果がその場で見える。
選択範囲の処理はアプリ側がするので、フィルタは気にしなくてよい。

```ts
import { defineFilter, slider } from 'ccpaint';

export default defineFilter({
  name: '薄くする',
  params: { amount: slider('割合', 0, 1, 0.5) },
  shader: /* wgsl */ `
fn render(p: vec2f) -> vec4f {
  return source(p) * (1.0 - params.amount);
}`,
});
```

| 項目 | 内容 |
|---|---|
| `name`, `shader` | 必須 |
| `order`, `params` | ブラシと同じ |
| `colorOnly` | `true` なら調整レイヤーとしても使える。下の「調整レイヤー」を参照 |
| `passes` | `render` を繰り返す回数(1〜8)。2 回目からは `source()` が前回の結果を返す |

`fn render(p: vec2f) -> vec4f` の `p` は画素の中心(px)。使える関数:

| 関数 | 内容 |
|---|---|
| `source(p) -> vec4f` | 位置 `p` の色。画素の間は補間され、紙の外は端の色になる |
| `original(p) -> vec4f` | 何回目の処理でも、処理前の色 |
| `pass_index() -> i32` | 何回目の処理か。0 から |
| `paper_size() -> vec2f` | 紙の大きさ(px) |

**色はアルファ乗算済み**(透明なほど RGB も小さい)で受け取り、同じ形で返す。

- 平均やぼかしは、そのまま足して割ればよい
- 色そのものを変えるときは `unpremultiply` してから計算し、`premultiply` して返す
- レイヤーの何も描いていない所は、白ではなく透明(すべて 0)

### 調整レイヤー

`colorOnly: true` を付けたフィルタは、下の絵の色を変え続ける調整レイヤーとしても使える。描くたびに変わった範囲だけを計算し直すので、次を守る。

- `source()` と `original()` は、渡された `p` だけを読む。ずらした位置を読むと、描いた所の周りに古い色が残る
- 濃さ(アルファ)は変えない。変えても無視される
- `passes` は使えない

ぼかしのように周りの画素を使うものには付けない。

### 重さ

周りの画素を読む回数は、1 回の `render` で 100 回程度までにする。広いぼかしは `passes: 2` で横と縦に分ける(`filters/blur.ts` が例)。

---

## 手本

| ファイル | 見どころ |
|---|---|
| `brushes/pen.ts` | 最小のブラシ |
| `brushes/marker.ts` | 透ける線、紙に固定したむら |
| `brushes/g-pen.ts` | 筆圧の効き方を変える、`state` で太さを遅らせる |
| `brushes/brush-pen.ts` | 速さによるかすれ、`along` と `uv` を使う毛筋 |
| `brushes/pencil.ts` | 紙の目、傾き、`state` で線をつなぐ |
| `brushes/mix.ts` | `sample` で下の色を拾い、`state` に溜めて混ぜる |
| `brushes/airbrush.ts` | `stamp` と `spacing`、`blend: 'build'` |
| `brushes/hair.ts` | ばねの動きを `state` に持つ、複数の線 |
| `brushes/eraser.ts` | 消しゴム |
| `filters/blur.ts` | 2 回に分けた処理 |
| `filters/color.ts`, `filters/curve.ts` | 色の変更。調整レイヤーにもなる |
| `filters/gradient-map.ts` | `color` で色を選ぶ |
| `filters/extract-line.ts` | `toggle`、透明にする処理 |
