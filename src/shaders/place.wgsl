// 大きさの違う紙へ、画素をそのまま写す。

@group(0) @binding(0) var<uniform> job: vec4f; // [新しい紙の左上が、元の紙のどこか x, y, 1 なら端の画素を外へ延ばす, 使わない]
@group(0) @binding(1) var layer_tex: texture_2d<f32>;

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2i(floor(pos.xy + job.xy));
  let last = vec2i(textureDimensions(layer_tex)) - 1;
  let near = clamp(p, vec2i(0), last);
  if (job.z == 0.0 && any(p != near)) { return vec4f(0.0); }
  return textureLoad(layer_tex, near, 0);
}
