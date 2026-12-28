// フィルタの土台。拡張の render() はこの後ろにつながる。色はどれもアルファ乗算済み。

struct FilterJob {
  size: vec2f,
  pass_index: f32,
  last: f32, // 1 なら最後の回
}
@group(0) @binding(0) var<uniform> filter_job: FilterJob;
@group(0) @binding(2) var filter_previous: texture_2d<f32>;
@group(0) @binding(3) var filter_original: texture_2d<f32>;
@group(0) @binding(4) var filter_sampler: sampler;
@group(0) @binding(5) var filter_selection: texture_2d<f32>;

// 紙の大きさ(px)
fn paper_size() -> vec2f { return filter_job.size; }

// 何回目の処理か(0 から)
fn pass_index() -> i32 { return i32(filter_job.pass_index); }

// 前回の結果(1 回目は元のレイヤー)の色。画素の間はなめらかに補い、紙の外は端の色になる
fn source(p: vec2f) -> vec4f {
  return textureSampleLevel(filter_previous, filter_sampler, p / filter_job.size, 0.0);
}

// 何回目でも、処理前のレイヤーの色
fn original(p: vec2f) -> vec4f {
  return textureSampleLevel(filter_original, filter_sampler, p / filter_job.size, 0.0);
}

@vertex
fn filter_vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn filter_fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let c = clamp(render(pos.xy), vec4f(0.0), vec4f(1.0));
  let result = vec4f(min(c.rgb, vec3f(c.a)), c.a);
  // 途中の回は選択範囲の外も計算し、縁の近くが外の色を正しく拾えるようにする
  let p = vec2i(pos.xy);
  let selected = max(textureLoad(filter_selection, p, 0).r, 1.0 - filter_job.last);
  return mix(textureLoad(filter_original, p, 0), result, selected);
}
