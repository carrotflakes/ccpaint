// レイヤーのうち選択範囲の中だけを切り取り、変形した位置に置く。

struct Cut {
  // 置いた先の座標から元の座標への変換: x * axis_x + y * axis_y + origin
  axis_x: vec2f,
  axis_y: vec2f,
  origin: vec2f,
  keep: f32,  // 1 なら切り取った残りの上に重ね、0 なら切り取った部分だけにする
  quality: f32, // 1 なら画素の間を補わず、そのまま写す。2 なら動かしている途中で、粗くてよい
}
@group(0) @binding(0) var<uniform> cut: Cut;
@group(0) @binding(1) var layer_tex: texture_2d<f32>;
@group(0) @binding(2) var mask_tex: texture_2d<f32>;

// 切り取る部分の 1 画素。紙の外は透明
fn piece(p: vec2i) -> vec4f {
  if (any(p < vec2i(0)) || any(p >= vec2i(textureDimensions(layer_tex)))) { return vec4f(0.0); }
  return textureLoad(layer_tex, p, 0) * textureLoad(mask_tex, p, 0).r;
}

// 隣との差を保つ補間(Catmull-Rom)の重み。直線の補間より線がぼけない
fn weights(t: f32) -> vec4f {
  return 0.5 * vec4f(
    ((2.0 - t) * t - 1.0) * t,
    (3.0 * t - 5.0) * t * t + 2.0,
    ((4.0 - 3.0 * t) * t + 1.0) * t,
    (t - 1.0) * t * t,
  );
}

fn smooth_piece(p: vec2f) -> vec4f {
  let base = floor(p - 0.5);
  let x = weights(p.x - 0.5 - base.x);
  let y = weights(p.y - 0.5 - base.y);
  var sum = vec4f(0.0);
  for (var j = 0; j < 4; j++) {
    for (var i = 0; i < 4; i++) { sum += piece(vec2i(base) + vec2i(i - 1, j - 1)) * x[i] * y[j]; }
  }
  let c = clamp(sum, vec4f(0.0), vec4f(1.0));
  return vec4f(min(c.rgb, vec3f(c.a)), c.a);
}

// 直線の補間。4 画素だけを読む
fn rough_piece(p: vec2f) -> vec4f {
  let base = floor(p - 0.5);
  let f = p - 0.5 - base;
  let i = vec2i(base);
  return mix(
    mix(piece(i), piece(i + vec2i(1, 0)), f.x),
    mix(piece(i + vec2i(0, 1)), piece(i + vec2i(1, 1)), f.x),
    f.y,
  );
}

fn moved_piece(p: vec2f) -> vec4f {
  let center = p.x * cut.axis_x + p.y * cut.axis_y + cut.origin;
  if (cut.quality == 1.0) { return piece(vec2i(floor(center))); }
  // 縮めるときは 1 画素に入る範囲を平均し、細い線が途切れるのを防ぐ
  let shrink = max(length(cut.axis_x), length(cut.axis_y));
  if (shrink < 1.01) {
    if (cut.quality == 2.0) { return rough_piece(center); }
    return smooth_piece(center);
  }
  let taps = clamp(i32(ceil(shrink)), 2, 16);
  var sum = vec4f(0.0);
  for (var j = 0; j < taps; j++) {
    for (var i = 0; i < taps; i++) {
      let offset = (vec2f(f32(i), f32(j)) + 0.5) / f32(taps) - 0.5;
      sum += piece(vec2i(floor(center + offset.x * cut.axis_x + offset.y * cut.axis_y)));
    }
  }
  return sum / f32(taps * taps);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2i(pos.xy);
  let moved = moved_piece(pos.xy);
  let rest = textureLoad(layer_tex, p, 0) * (1.0 - textureLoad(mask_tex, p, 0).r);
  return moved + rest * cut.keep * (1.0 - moved.a);
}
