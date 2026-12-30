// 合成済みの絵を、拡大・回転・反転して画面に出す。

struct View {
  // 画面座標から紙の座標への変換: x * axis_x + y * axis_y + origin
  axis_x: vec2f,
  axis_y: vec2f,
  origin: vec2f,
  zoom: f32,
  paper: f32, // 0 なら用紙を隠して市松模様を見せる
  // 選択範囲を動かしている途中の、今の座標から元の座標への変換
  selection_x: vec2f,
  selection_y: vec2f,
  selection_origin: vec2f,
  selected: f32, // 1 なら選択範囲の縁を示す
  selecting: f32, // 選択ペンで描いている途中の線を、1 なら足す色、2 なら削る色で見せる
  frame: vec4f, // 新しい紙にする範囲 [左, 上, 右, 下]。右が左より大きいときだけ、その外を暗くする
  outside: f32, // 紙の外の明るさ
  veil: f32, // 1 なら、選んでいない所に色を付ける
}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var picture: texture_2d<f32>;
@group(0) @binding(2) var linear_sampler: sampler;
@group(0) @binding(3) var selection_tex: texture_2d<f32>;
@group(0) @binding(4) var stroke_tex: texture_2d<f32>;
@group(0) @binding(5) var tail_tex: texture_2d<f32>;

const ADDING = vec3f(0.2, 0.5, 1.0);
const REMOVING = vec3f(1.0, 0.3, 0.2);

// 等倍以下では普通の線形補間。拡大時は画素の境目だけをなめらかにして、ぼやけを防ぐ
fn sample_picture(p: vec2f, size: vec2f) -> vec4f {
  let t = p - 0.5;
  let cell = floor(t);
  let f = clamp((t - cell - 0.5) * max(view.zoom, 1.0) + 0.5, vec2f(0.0), vec2f(1.0));
  return textureSampleLevel(picture, linear_sampler, (cell + 0.5 + f) / size, 0.0);
}

fn is_selected(p: vec2f) -> bool {
  let q = vec2i(floor(p.x * view.selection_x + p.y * view.selection_y + view.selection_origin));
  if (any(q < vec2i(0)) || any(q >= vec2i(textureDimensions(selection_tex)))) { return false; }
  return textureLoad(selection_tex, q, 0).r >= 0.5;
}

// 画面の隣の画素と、選択の内外が違うか
fn on_selection_edge(p: vec2f) -> bool {
  let here = is_selected(p);
  return here != is_selected(p + view.axis_x) || here != is_selected(p - view.axis_x)
    || here != is_selected(p + view.axis_y) || here != is_selected(p - view.axis_y);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let color = picture_at(pos);
  let p = pos.x * view.axis_x + pos.y * view.axis_y + view.origin;
  let kept = view.frame.z <= view.frame.x || (all(p >= view.frame.xy) && all(p < view.frame.zw));
  return vec4f(color.rgb * select(0.5, 1.0, kept), 1.0);
}

fn picture_at(pos: vec4f) -> vec4f {
  let size = vec2f(textureDimensions(picture));
  let center = pos.x * view.axis_x + pos.y * view.axis_y + view.origin;

  // 紙の端を 1px 幅でぼかし、回転時のギザギザを防ぐ
  let edge = min(center, size - center) * view.zoom + 0.5;
  let inside = clamp(min(edge.x, edge.y), 0.0, 1.0);
  if (view.selected > 0.0 && on_selection_edge(center)) {
    // どんな色の上でも見えるよう、白と黒の破線にする
    let dash = (i32(floor((pos.x + pos.y) / 5.0)) & 1) == 0;
    return vec4f(select(vec3f(0.1), vec3f(1.0), dash), 1.0);
  }
  if (inside <= 0.0) { return vec4f(vec3f(view.outside), 1.0); }

  // 縮小時は 1 画素に入る範囲を平均し、細い線が途切れるのを防ぐ
  let taps = clamp(i32(ceil(1.0 / view.zoom - 0.001)), 1, 8);
  var color = vec4f(0.0);
  for (var j = 0; j < taps; j++) {
    for (var i = 0; i < taps; i++) {
      let offset = (vec2f(f32(i), f32(j)) + 0.5) / f32(taps) - 0.5;
      color += sample_picture(center + offset.x * view.axis_x + offset.y * view.axis_y, size);
    }
  }
  color /= f32(taps * taps);

  let cell = vec2i(floor(pos.xy / 8.0));
  let checker = select(0.8, 1.0, ((cell.x + cell.y) & 1) == 0);
  let back = vec3f(mix(checker, 1.0, view.paper));
  var shown = color.rgb + back * (1.0 - color.a);
  if (view.selecting > 0.0) {
    let p = vec2i(floor(center));
    let ink = max(textureLoad(stroke_tex, p, 0).a, textureLoad(tail_tex, p, 0).a);
    shown = mix(shown, select(ADDING, REMOVING, view.selecting > 1.0), ink * 0.5);
  }
  if (view.veil > 0.0) {
    shown = mix(REMOVING, shown, 0.6 + 0.4 * textureLoad(selection_tex, vec2i(floor(center)), 0).r);
  }
  return vec4f(mix(vec3f(view.outside), shown, inside), 1.0);
}
