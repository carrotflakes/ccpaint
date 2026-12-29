import { defineBrush, slider, type LineEnd } from 'ccpaint';

/** 力を入れるとペン先が開くつけペン。軽く引けば細く、押し込むと一気に太くなる */
export default defineBrush({
  name: 'Gペン',
  order: 2,
  defaults: { size: 14, minSize: 0, smoothing: 30, taperIn: 20, taperOut: 60 },
  params: {
    contrast: slider('強弱の強さ', 0, 1, 0.6),
    flex: slider('ペン先のしなり', 0, 1, 0.4),
    rough: slider('縁の荒れ', 0, 1, 0.25),
  },

  state: () => ({ last: null as LineEnd | null, width: 0 }),

  step({ point, prev, params, size, state, line }) {
    // 弱い力では細いまま、強い力で急に太くする。最大の太さは「太さ」のまま変わらない
    const pressed = size * (point.size / size) ** (1 + params.contrast * 1.5);
    // 1px より細いと灰色に薄れて見えるので、強弱を付けたせいで 1px を切らないようにする
    const target = Math.max(pressed, Math.min(point.size, 1));
    // 開くときは少し進んでから太くなり、力を抜くとすぐ閉じる。抜きが鈍らないようにするため
    const moved = prev ? point.distance - prev.distance : 0;
    const reach = size * params.flex * 2;
    const opened = prev && reach > 0
      ? state.width + (target - state.width) * (1 - Math.exp(-moved / reach))
      : target;
    state.width = Math.min(target, opened);
    const end = { ...point, size: state.width };
    line(state.last ?? end, end);
    state.last = end;
  },

  shader: /* wgsl */ `
fn shade(m: Mark) -> vec4f {
  // 紙に固定したむらで縁を内側へ削る。細い線は途切れないよう、削る量を減らす
  let bite = noise(m.pos * 0.45) * params.rough * min(m.radius * 0.25, 1.5);
  let edge = clamp(0.5 - m.distance - bite, 0.0, 1.0);
  return vec4f(m.color, min(m.coverage, edge) * m.opacity);
}`,
});
