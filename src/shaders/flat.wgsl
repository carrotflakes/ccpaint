// 選択範囲の中を 1 色で塗る。消すときは、合成の設定によりアルファだけが使われる。

@group(0) @binding(0) var<uniform> color: vec4f; // アルファ乗算済み
@group(0) @binding(1) var selection_tex: texture_2d<f32>;

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return color * textureLoad(selection_tex, vec2i(pos.xy), 0).r;
}
