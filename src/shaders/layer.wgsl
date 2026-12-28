// レイヤー 1 枚を合成結果に重ねる。描いている途中のストロークもここで混ぜる。

struct Style {
  erase: f32,
  build: f32, // 1 なら塗り重ね、0 なら濃いほうを残す
  lock: f32,  // 1 なら透明な所を保護する
}
struct Draw {
  opacity: f32,
  live: f32,   // 描画中のストロークを受け取るもの。1 ならレイヤー、2 ならマスク
  mode: f32,   // blend.ts の並び順
  paper: f32,  // 一番下に重ねるときだけ使う。1 なら白い紙の上に重ねる
  masked: f32, // 1 なら mask_tex のアルファの分だけ見せる
  atop: f32,   // 1 なら下の絵がある所だけに重ね、下の絵の濃さを変えない
  solid: f32,  // 1 なら layer_tex の色だけを使い、濃さは 1 とみなす
}
@group(0) @binding(0) var<uniform> style: Style;
@group(0) @binding(1) var stroke_tex: texture_2d<f32>;
@group(0) @binding(2) var tail_tex: texture_2d<f32>;
@group(0) @binding(3) var selection_tex: texture_2d<f32>;
@group(0) @binding(4) var<uniform> draw: Draw;
@group(1) @binding(0) var layer_tex: texture_2d<f32>;
@group(2) @binding(0) var mask_tex: texture_2d<f32>;
@group(3) @binding(0) var backdrop_tex: texture_2d<f32>; // 下のレイヤーまでの合成結果

// 描いている途中のストロークを、焼き込んだときと同じ結果になるように混ぜる
fn with_stroke(below: vec4f, p: vec2i, lock: f32) -> vec4f {
  let stroke = textureLoad(stroke_tex, p, 0);
  let tail = textureLoad(tail_tex, p, 0);
  // 末尾を確定部に描き足したときと同じ結果にする
  let ink = textureLoad(selection_tex, p, 0).r * mix(max(stroke, tail), tail + stroke * (1.0 - tail.a), style.build);
  return ink * (1.0 - style.erase) * mix(1.0, below.a, lock) + below * (1.0 - ink.a);
}

// どれだけ見せるか
fn strength(p: vec2i) -> f32 {
  if (draw.masked == 0.0) { return draw.opacity; }
  var mask = textureLoad(mask_tex, p, 0);
  if (draw.live == 2.0) { mask = with_stroke(mask, p, 0.0); }
  return draw.opacity * mask.a;
}

fn source(p: vec2i) -> vec4f {
  var c = textureLoad(layer_tex, p, 0);
  if (draw.live == 1.0) { c = with_stroke(c, p, style.lock); }
  if (draw.solid == 1.0) { c = vec4f(min(c.rgb / max(c.a, 1e-5), vec3f(1.0)), step(1e-5, c.a)); }
  return c * strength(p);
}

// 通常の合成。重ねる計算は GPU の固定機能に任せる
@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return source(vec2i(pos.xy));
}

// 一番下のレイヤー。前の合成結果に関係なく上書きする
@fragment
fn fs_base(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return blend(source(vec2i(pos.xy)), vec4f(draw.paper));
}

// 通常以外の合成
@fragment
fn fs_blend(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2i(pos.xy);
  return blend(source(p), textureLoad(backdrop_tex, p, 0));
}

// 通過グループ。中身を重ねる前の絵から、重ねた後の絵へ、見せる分だけ近づける
@fragment
fn fs_mix(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2i(pos.xy);
  return mix(textureLoad(backdrop_tex, p, 0), textureLoad(layer_tex, p, 0), strength(p));
}

// 重なった部分だけに合成モードを効かせる。式は W3C の Compositing and Blending に従う
fn blend(src: vec4f, back: vec4f) -> vec4f {
  if (draw.atop == 1.0) {
    if (src.a <= 0.0 || back.a <= 0.0) { return back; }
    if (draw.mode == 7.0) { return vec4f(min(src.rgb * back.a + back.rgb, vec3f(back.a)), back.a); }
    let mixed = mix_colors(back.rgb / back.a, min(src.rgb / src.a, vec3f(1.0)));
    return vec4f(back.rgb * (1.0 - src.a) + mixed * src.a * back.a, back.a);
  }
  if (draw.mode == 0.0 || src.a <= 0.0 || back.a <= 0.0) { return src + back * (1.0 - src.a); }
  if (draw.mode == 7.0) { return min(src + back, vec4f(1.0)); } // 加算だけは、濃さを掛けた後の色を足す
  let mixed = mix_colors(back.rgb / back.a, min(src.rgb / src.a, vec3f(1.0)));
  return vec4f(
    src.rgb * (1.0 - back.a) + back.rgb * (1.0 - src.a) + mixed * src.a * back.a,
    src.a + back.a * (1.0 - src.a),
  );
}

fn mix_colors(b: vec3f, s: vec3f) -> vec3f {
  switch i32(draw.mode) {
    case 1 { return min(b, s); }
    case 2 { return b * s; }
    case 3 { return vec3f(burn(b.r, s.r), burn(b.g, s.g), burn(b.b, s.b)); }
    case 4 { return max(b, s); }
    case 5 { return b + s - b * s; }
    case 6 { return vec3f(dodge(b.r, s.r), dodge(b.g, s.g), dodge(b.b, s.b)); }
    case 8 { return hard_light(s, b); }
    case 9 { return soft_light(b, s); }
    case 10 { return hard_light(b, s); }
    case 11 { return abs(b - s); }
    case 12 { return set_lum(set_sat(s, sat(b)), lum(b)); }
    case 13 { return set_lum(set_sat(b, sat(s)), lum(b)); }
    case 14 { return set_lum(s, lum(b)); }
    case 15 { return set_lum(b, lum(s)); }
    default { return s; }
  }
}

fn burn(b: f32, s: f32) -> f32 {
  if (b >= 1.0) { return 1.0; }
  if (s <= 0.0) { return 0.0; }
  return 1.0 - min(1.0, (1.0 - b) / s);
}

fn dodge(b: f32, s: f32) -> f32 {
  if (b <= 0.0) { return 0.0; }
  if (s >= 1.0) { return 1.0; }
  return min(1.0, b / (1.0 - s));
}

fn hard_light(b: vec3f, s: vec3f) -> vec3f {
  let light = 2.0 * s - 1.0;
  return select(b + light - b * light, b * 2.0 * s, s <= vec3f(0.5));
}

fn soft_light(b: vec3f, s: vec3f) -> vec3f {
  let d = select(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, b <= vec3f(0.25));
  return select(b + (2.0 * s - 1.0) * (d - b), b - (1.0 - 2.0 * s) * b * (1.0 - b), s <= vec3f(0.5));
}

fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.3, 0.59, 0.11)); }
fn highest(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
fn lowest(c: vec3f) -> f32 { return min(c.r, min(c.g, c.b)); }
fn sat(c: vec3f) -> f32 { return highest(c) - lowest(c); }

fn set_sat(c: vec3f, s: f32) -> vec3f {
  let range = sat(c);
  if (range <= 0.0) { return vec3f(0.0); }
  return (c - lowest(c)) * s / range;
}

// 明るさを l にする。範囲をはみ出したら、明るさを保ったまま鮮やかさを下げて収める
fn set_lum(c: vec3f, l: f32) -> vec3f {
  var out = c + l - lum(c);
  let low = lowest(out);
  let high = highest(out);
  if (low < 0.0) { out = l + (out - l) * l / (l - low); }
  if (high > 1.0) { out = l + (out - l) * (1.0 - l) / (high - l); }
  return out;
}
