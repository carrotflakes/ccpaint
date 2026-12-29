import { defineBrush, slider } from 'ccpaint';

/** 太さの変わらない、透けるペン。1 本の線の中では濃くならず、線を重ねると濃くなる */
export default defineBrush({
  name: 'マーカー',
  order: 12,
  defaults: { size: 36, minSize: 100, smoothing: 20, taperIn: 0, taperOut: 0 },
  params: {
    density: slider('濃さ', 1, 100, 45, { unit: '%' }),
    unevenness: slider('インクのむら', 0, 1, 0.2),
  },

  step({ prev, point, params, line }) {
    const opacity = params.density / 100;
    line({ ...(prev ?? point), opacity }, { ...point, opacity });
  },

  shader: /* wgsl */ `
fn shade(m: Mark) -> vec4f {
  // 紙に固定したむらなので、線分の継ぎ目が見えない
  let ink = 1.0 - params.unevenness * fbm(m.pos / 24.0);
  return vec4f(m.color, m.coverage * m.opacity * ink);
}`,
});
