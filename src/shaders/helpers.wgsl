// 拡張のシェーダーから使える道具。ブラシとフィルタの両方に含まれる。

// 整数の格子ごとに決まる乱数(0〜1)
fn hash(p: vec2f) -> f32 {
  var v = bitcast<vec2u>(vec2i(floor(p)));
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> vec2u(16u);
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> vec2u(16u);
  return f32(v.x) / 4294967295.0;
}

// なめらかなむら(0〜1)。p が 1 進むごとに 1 つの山か谷
fn noise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2f(1.0, 0.0)), u.x),
    mix(hash(i + vec2f(0.0, 1.0)), hash(i + vec2f(1.0, 1.0)), u.x),
    u.y,
  );
}

// 細かさの違うむらを 4 段重ねたもの(0〜1)
fn fbm(p: vec2f) -> f32 {
  return (noise(p) * 8.0 + noise(p * 2.0 + 17.0) * 4.0 + noise(p * 4.0 + 31.0) * 2.0 + noise(p * 8.0 + 47.0)) / 15.0;
}

fn luminance(rgb: vec3f) -> f32 {
  return dot(rgb, vec3f(0.299, 0.587, 0.114));
}

fn premultiply(c: vec4f) -> vec4f {
  return vec4f(c.rgb * c.a, c.a);
}

fn unpremultiply(c: vec4f) -> vec4f {
  return vec4f(c.rgb / max(c.a, 1e-5), c.a);
}
