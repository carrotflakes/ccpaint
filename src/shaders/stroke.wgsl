// 描き終えたストロークを、選択範囲の中だけレイヤーに焼き込む。色はアルファ乗算済み。
// 消しゴムのときは、合成の設定によりアルファだけが使われる。

@group(0) @binding(0) var stroke_tex: texture_2d<f32>;
@group(0) @binding(1) var selection_tex: texture_2d<f32>;

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2i(pos.xy);
  return textureLoad(stroke_tex, p, 0) * textureLoad(selection_tex, p, 0).r;
}
