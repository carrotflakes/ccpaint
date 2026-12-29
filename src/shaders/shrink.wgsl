// レイヤーを整数分の 1 に縮める。1 画素に、元の scale × scale 画素の平均が入る。

@group(0) @binding(0) var<uniform> job: vec4f; // [scale, 始める位置の x, y, 使わない]
@group(0) @binding(1) var layer_tex: texture_2d<f32>;

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let n = i32(job.x);
  let first = vec2i(pos.xy) * n + vec2i(job.yz);
  let end = min(first + n, vec2i(textureDimensions(layer_tex)));
  var sum = vec4f(0.0);
  for (var y = first.y; y < end.y; y++) {
    for (var x = first.x; x < end.x; x++) { sum += textureLoad(layer_tex, vec2i(x, y), 0); }
  }
  return sum / f32((end.x - first.x) * (end.y - first.y));
}
