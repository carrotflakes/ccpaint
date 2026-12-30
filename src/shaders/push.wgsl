// ゆがみの量(紙の座標ごとに、元の絵のどこを見るかのずれ)に、ブラシで 1 回押した分を足す。

struct Push {
  center: vec2f, // 押した後の、ブラシの中心。紙の px
  shift: vec2f,  // 中心を押した量
  radius: f32,
  scale: f32,    // ずれの 1 画素が、紙の何 px か
}
@group(0) @binding(0) var<uniform> push: Push;
@group(0) @binding(1) var field_tex: texture_2d<f32>;
@group(0) @binding(2) var mask_tex: texture_2d<f32>;

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = pos.xy * push.scale;
  let far = distance(p, push.center) / push.radius;
  let fade = max(0.0, 1.0 - far * far);
  let last = vec2i(textureDimensions(mask_tex)) - 1;
  let back = push.shift * fade * fade * textureLoad(mask_tex, min(vec2i(p), last), 0).r;
  // ここへ押されてきたのは back だけ手前にあったものなので、そこのずれも引き継ぐ
  return vec4f(field_at(field_tex, pos.xy - back / push.scale) - back, 0.0, 0.0);
}
