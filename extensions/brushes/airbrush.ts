import { defineBrush, slider } from 'ccpaint';

export default defineBrush({
  name: 'エアブラシ',
  order: 20,
  blend: 'build',
  defaults: { size: 120, minSize: 100, smoothing: 10, taperIn: 0, taperOut: 0 },
  params: {
    flow: slider('吹き付ける量', 1, 100, 20, { unit: '%' }),
    speckle: slider('粒の粗さ', 0, 1, 0),
  },

  spacing: ({ size }) => size * 0.06,

  step({ point, params, stamp }) {
    // 間隔が狭いぶん 1 回を薄くして、重なった結果がなめらかになるようにする
    stamp({ ...point, angle: 0, opacity: (params.flow / 100) * 0.35 * point.pressure });
  },

  shader: /* wgsl */ `
fn shade(m: Mark) -> vec4f {
  let r = min(length(m.uv), 1.0);
  let falloff = pow(1.0 - r * r, 2.0);
  let grain = mix(1.0, step(0.75, hash(m.pos + m.random * 977.0)) * 4.0, params.speckle);
  return vec4f(m.color, falloff * m.opacity * grain);
}`,
});
