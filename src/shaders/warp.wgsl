// ずれの量に従って、元の絵の画素を置き直す。

@group(0) @binding(0) var field_tex: texture_2d<f32>;
@group(0) @binding(1) var layer_tex: texture_2d<f32>;
@group(0) @binding(2) var mask_tex: texture_2d<f32>;

// 紙の外は、端の画素が続いているとみなす。端から内側へ押しても、すき間ができない
fn piece(p: vec2i) -> vec4f {
  return textureLoad(layer_tex, clamp(p, vec2i(0), vec2i(textureDimensions(layer_tex)) - 1), 0);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2i(pos.xy);
  if (textureLoad(mask_tex, p, 0).r == 0.0) { return piece(p); }
  let scale = ceil(vec2f(textureDimensions(layer_tex)) / vec2f(textureDimensions(field_tex)));
  let shift = field_at(field_tex, pos.xy / scale);
  if (all(shift == vec2f(0.0))) { return piece(p); }
  return smooth_piece(pos.xy + shift);
}
