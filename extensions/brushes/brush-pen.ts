import { defineBrush, slider, type LineEnd } from 'ccpaint';

/** 強弱が大きく、素早く引くと毛筋に沿ってかすれる筆 */
export default defineBrush({
  name: '筆ペン',
  order: 3,
  defaults: { size: 28, minSize: 0, smoothing: 25, taperIn: 20, taperOut: 90 },
  params: {
    dryness: slider('かすれ', 0, 1, 0.6),
    fineness: slider('毛筋の細かさ', 0, 1, 0.5),
  },

  state: () => ({ last: null as LineEnd | null, speed: 0 }),

  step({ point, prev, params, size, state, line }) {
    // 速さの細かい揺れで、かすれがちらつかないようにならす
    const moved = prev ? point.distance - prev.distance : 0;
    state.speed += (point.speed - state.speed) * (1 - Math.exp(-moved / 40));
    const fast = Math.min(1, Math.max(0, (state.speed - 0.6) / 2.4));
    // opacity は線の濃さではなく、墨の残りとして渡す。端点の間がなめらかにつながる
    const end = { ...point, opacity: 1 - params.dryness * fast };
    line(state.last ?? end, end, { data: [size / 2] });
    state.last = end;
  },

  shader: /* wgsl */ `
fn shade(m: Mark) -> vec4f {
  let dry = 1.0 - m.opacity;
  // 毛筋の数。一番粗いと 3 本、一番細かいと 1 本が約 1.2px。太さに合わせるので、どの太さでも端まで効く
  let finest = clamp(m.data.x * 2.0 / 1.2, 3.0, 80.0);
  let hairs = 3.0 * pow(finest / 3.0, params.fineness);
  let streak = noise(vec2f(m.uv.x * hairs * 0.5 + 60.0, m.along / 70.0));
  let ink = streak * 0.8 + noise(m.pos * 0.6) * 0.2;
  let cut = dry * 0.95 - 0.12;
  let body = smoothstep(cut - 0.1, cut + 0.1, ink);
  // 線分の丸い端は隣の線分のかすれを埋めてしまうので、かすれるほど消す
  let side = m.uv.x * max(m.radius, 0.5);
  let reach = max(m.distance + max(m.radius, 0.5), 0.0);
  let beyond = sqrt(max(reach * reach - side * side, 0.0));
  let cap = smoothstep(1.0, 3.0, beyond) * smoothstep(0.05, 0.25, dry);
  return vec4f(m.color, m.coverage * body * (1.0 - cap));
}`,
});
