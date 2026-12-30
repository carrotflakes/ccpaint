import { clip } from './bounds';
import { createSelection, forEachRow, type Selection } from './selection';

/** 広げる量とぼかす幅(px)から、調整した選択範囲を求める。何も残らなければ null */
export type Adjust = (grow: number, blur: number) => Selection | null;

/**
 * grow が正なら広げ、負なら狭める。紙の端は境目とみなさず、狭めても端に付いたままにする。
 * 広げたり狭めたりすると、ぼけた縁は、半分だけ選ばれている所を境目にしたくっきりした縁になる。
 * blur は、境目の両側へそれぞれ何 px かけてぼかすか。
 * 境目までの距離は変えるたびに調べ直さず、返した関数が覚えておく。
 */
export function adjuster(selection: Selection, mostGrow: number, mostBlur: number): Adjust {
  const { width, height, mask, bounds } = selection;
  const pad = mostGrow + mostBlur + 2;
  const area = clip({
    left: bounds.left - pad, top: bounds.top - pad, right: bounds.right + pad, bottom: bounds.bottom + pad,
  }, width, height)!;
  const w = area.right - area.left;
  const h = area.bottom - area.top;
  const inside = new Float32Array(w * h);
  let at = 0;
  forEachRow(width, area, (from, to) => {
    for (let i = from; i < to; i++) inside[at++] = mask[i] / 255;
  });
  let outward: Float32Array | null = null;
  let inward: Float32Array | null = null;

  return (grow, blur) => {
    if (grow === 0 && blur === 0) return selection;
    let shape: Float32Array = inside;
    if (grow > 0) {
      outward ??= distances(inside, w, h, mostGrow);
      shape = outward.map((d) => clamp(grow - d));
    } else if (grow < 0) {
      // 外側を広げるのと同じ
      inward ??= distances(inside.map((v) => 1 - v), w, h, mostGrow);
      shape = inward.map((d) => 1 - clamp(-grow - d));
    }
    if (blur > 0) shape = turn(soften(turn(soften(shape, w, h, blur), w, h), h, w, blur), h, w);
    const out = new Uint8Array(width * height);
    let i = 0;
    forEachRow(width, area, (from, to) => {
      for (let o = from; o < to; o++) out[o] = Math.round(shape[i++] * 255);
    });
    return createSelection(width, height, out, area);
  };
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * 画素ごとの、いちばん近い選ばれた画素までの距離から、その画素の濃さ(0〜1)を引いたもの。most より遠い所は、おおよその値になる。
 * r だけ広げたときの濃さは r からこれを引いて求まり、縁のなめらかさが保たれる。
 */
function distances(source: Float32Array, w: number, h: number, most: number): Float32Array {
  const strong = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && source[y * w + x] >= 0.5;
  /** 距離の起点にする画素の濃さ。ほかは 0 */
  const alpha = new Float32Array(w * h);
  /** 同じ列でいちばん近い、選ばれた画素の行。なければ -1 */
  const rows = new Int32Array(w * h).fill(-1);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      // 薄い画素は、縁をなめらかにするために濃い画素の隣にあるものだけを数える。ぼけた縁の、裾の先からは広げない
      const chosen = source[i] >= 0.5 || (source[i] > 0
        && (strong(x - 1, y) || strong(x + 1, y) || strong(x, y - 1) || strong(x, y + 1)));
      if (chosen) alpha[i] = source[i];
      rows[i] = chosen ? y : y > 0 ? rows[i - w] : -1;
    }
  }
  for (let y = h - 2, i = y * w + w - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--, i--) {
      const below = rows[i + w];
      if (below >= 0 && (rows[i] < 0 || below - y < y - rows[i])) rows[i] = below;
    }
  }

  // 行ごとに、各列の候補からの距離の 2 乗(放物線)のうち、いちばん下にあるものをたどる
  const out = new Float32Array(w * h).fill(Infinity);
  const columns = new Int32Array(w);
  const starts = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const height = (x: number) => (rows[row + x] - y) ** 2;
    let count = 0;
    for (let x = 0; x < w; x++) {
      if (rows[row + x] < 0) continue;
      let start = -Infinity;
      while (count > 0) {
        const last = columns[count - 1];
        start = (height(x) + x * x - height(last) - last * last) / (2 * (x - last));
        if (start > starts[count - 1]) break;
        count--;
        start = -Infinity;
      }
      columns[count] = x;
      starts[count++] = start;
    }
    if (count === 0) continue;
    for (let x = 0, k = 0; x < w; x++) {
      while (k + 1 < count && starts[k + 1] <= x) k++;
      const column = columns[k];
      const nearest = rows[row + column];
      const far = Math.sqrt((x - column) ** 2 + height(column));
      if (far > most + 2 || alpha[row + x] === 1) {
        out[row + x] = far - 1; // どれだけ広げても、結果は変わらない
        continue;
      }
      // 斜めの縁では、少し遠くても濃い画素のほうが、縁の位置をよく表すことがある
      let least = Infinity;
      for (let v = Math.max(0, nearest - 1); v <= Math.min(h - 1, nearest + 1); v++) {
        for (let u = Math.max(0, column - 1); u <= Math.min(w - 1, column + 1); u++) {
          const a = alpha[v * w + u];
          if (a > 0) least = Math.min(least, Math.sqrt((x - u) ** 2 + (y - v) ** 2) - a);
        }
      }
      out[row + x] = least;
    }
  }
  return out;
}

/** 横にだけぼかす。3 回ならすと、なめらかな山形に近くなり、広がりは合わせてちょうど blur になる */
function soften(source: Float32Array, w: number, h: number, blur: number): Float32Array {
  let from = source;
  for (let pass = 0; pass < 3; pass++) {
    const radius = Math.floor((blur + pass) / 3);
    if (radius === 0) continue;
    const to = new Float32Array(from.length);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const last = w - 1;
      let sum = from[row] * radius;
      for (let x = 0; x <= radius; x++) sum += from[row + Math.min(x, last)];
      for (let x = 0; x < w; x++) {
        to[row + x] = sum / (radius * 2 + 1);
        sum += from[row + Math.min(x + radius + 1, last)] - from[row + Math.max(x - radius, 0)];
      }
    }
    from = to;
  }
  return from;
}

/** 縦と横を入れ替える */
function turn(source: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(source.length);
  const block = 32; // 小さく区切ると、離れた所を読み書きする待ち時間が減る
  for (let top = 0; top < h; top += block) {
    const bottom = Math.min(h, top + block);
    for (let left = 0; left < w; left += block) {
      const right = Math.min(w, left + block);
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) out[x * h + y] = source[y * w + x];
    }
  }
  return out;
}
