import { defineBrush, slider, type Color } from 'ccpaint';

/** 下の色を拾いながら、自分の絵の具と混ぜて塗るブラシ */
export default defineBrush({
  name: '混色',
  order: 15,
  blend: 'build',
  sampling: true,
  defaults: { size: 50, minSize: 40, smoothing: 15, taperIn: 0, taperOut: 0 },
  params: {
    paint: slider('絵の具の量', 0, 100, 35, { unit: '%' }),
    stretch: slider('色の伸び', 0, 100, 40, { unit: '%' }),
    density: slider('濃さ', 1, 100, 85, { unit: '%' }),
    softness: slider('縁のやわらかさ', 0, 1, 0.5),
  },

  // 筆が含んでいる、拾った色と濃さ
  state: () => ({ color: [0, 0, 0] as [number, number, number], alpha: 0 }),

  spacing: ({ point }) => point.size * 0.06,

  step({ point, prev, params, color, state, sample, stamp }) {
    // 筆の前寄りで拾う。真下だと、いま自分が塗ったばかりの色ばかりになる
    const under = sample({
      x: point.x + Math.cos(point.angle) * point.size * 0.3,
      y: point.y + Math.sin(point.angle) * point.size * 0.3,
      size: point.size * 0.5,
    });
    // 進んだ距離に応じて、含んでいる色が下の色に入れ替わる。伸びが大きいほど遠くまで引きずる
    const reach = point.size * (0.15 + 4 * (params.stretch / 100) ** 2);
    const rate = prev ? 1 - Math.exp(-(point.distance - prev.distance) / Math.max(reach, 1)) : 1;
    const alpha = state.alpha + (under.alpha - state.alpha) * rate;
    if (alpha > 0) {
      // 薄く塗られた所の色ほど、含んでいる色への影響は小さい
      const share = (under.alpha * rate) / alpha;
      state.color = state.color.map((v, i) => v + (under.color[i] - v) * share) as [number, number, number];
    }
    state.alpha = alpha;

    // 何も塗られていない所では混ぜる相手がないので、絵の具の色だけになる
    const own = params.paint / 100;
    const picked = (1 - own) * state.alpha;
    const mixed: Color = own + picked > 0
      ? [0, 1, 2].map((i) => (color[i] * own + state.color[i] * picked) / (own + picked)) as unknown as Color
      : color;
    const amount = state.alpha + (1 - state.alpha) * Math.min(1, own * 3);

    // 重なる回数を見込んで 1 回を薄くし、通り過ぎたときに「濃さ」に届くようにする
    const target = (params.density / 100) * amount * Math.min(1, 0.3 + point.pressure);
    stamp({ ...point, angle: 0, color: mixed, opacity: 1 - (1 - target * 0.995) ** 0.15 });
  },

  shader: /* wgsl */ `
fn shade(m: Mark) -> vec4f {
  let inner = 1.0 - params.softness * 0.9;
  let falloff = 1.0 - smoothstep(inner, 1.0, length(m.uv));
  return vec4f(m.color, mix(m.coverage, falloff, step(0.01, params.softness)) * m.opacity);
}`,
});
