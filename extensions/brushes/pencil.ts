import { defineBrush, slider, type LineEnd } from 'ccpaint';

export default defineBrush({
  name: '鉛筆',
  order: 10,
  defaults: { size: 5, minSize: 50, smoothing: 10, taperIn: 0, taperOut: 0 },
  params: {
    grain: slider('紙のざらつき', 0, 1, 0.6),
    darkness: slider('濃さ', 0, 1, 0.85),
    tiltWidth: slider('寝かせたときの太さ', 1, 10, 5, { step: 0.5, unit: '倍' }),
  },

  // 1 つ前の太さと濃さを覚えておき、線分どうしを段差なくつなぐ
  state: () => ({ last: null as LineEnd | null }),

  step({ point, params, line, state }) {
    // 寝かせるほど芯の側面が当たり、太く薄くなる
    const lean = Math.min(1, Math.max(0, (Math.hypot(point.tiltX, point.tiltY) - 0.35) / 0.4));
    const end = {
      ...point,
      size: point.size * (1 + (params.tiltWidth - 1) * lean),
      opacity: params.darkness * (0.35 + 0.65 * point.pressure) * (1 - 0.5 * lean),
    };
    line(state.last ?? end, end);
    state.last = end;
  },

  shader: /* wgsl */ `
fn shade(m: Mark) -> vec4f {
  // 紙の目は紙に固定された模様。濃く描くほど、目の谷まで埋まる
  let paper = noise(m.pos * 0.9) * 0.6 + noise(m.pos * 0.35 + 40.0) * 0.4;
  let tooth = smoothstep(m.opacity - 0.25, m.opacity + 0.25, paper);
  let soft = clamp(-m.distance / max(m.radius * 0.6, 1.0) + 0.4, 0.0, 1.0);
  return vec4f(m.color, m.coverage * soft * m.opacity * (1.0 - params.grain * tooth));
}`,
});
