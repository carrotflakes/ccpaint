// 画素の間をなめらかに補う。つなぐ側で、1 画素を読む piece(p) を用意する。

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
