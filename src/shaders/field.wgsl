// ゆがみの量を、画素の間を補って読む。p はずれのテクスチャの座標。
fn field_at(field: texture_2d<f32>, p: vec2f) -> vec2f {
  let base = floor(p - 0.5);
  let f = p - 0.5 - base;
  let i = vec2i(base);
  let last = vec2i(textureDimensions(field)) - 1;
  let zero = vec2i(0);
  return mix(
    mix(textureLoad(field, clamp(i, zero, last), 0).xy, textureLoad(field, clamp(i + vec2i(1, 0), zero, last), 0).xy, f.x),
    mix(textureLoad(field, clamp(i + vec2i(0, 1), zero, last), 0).xy, textureLoad(field, clamp(i + 1, zero, last), 0).xy, f.x),
    f.y,
  );
}
