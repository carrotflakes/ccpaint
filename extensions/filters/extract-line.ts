import { defineFilter, slider, toggle } from 'ccpaint';

export default defineFilter({
  name: '線画を抜き出す',
  order: 20,
  params: {
    white: slider('白とみなす明るさ', 0, 1, 0.9),
    black: slider('黒とみなす明るさ', 0, 1, 0.2),
    keepColor: toggle('線の色を残す', false),
  },

  // 白い紙を透明にして、暗いところだけを線として残す
  shader: /* wgsl */ `
fn render(p: vec2f) -> vec4f {
  let c = source(p);
  let on_white = c.rgb + vec3f(1.0 - c.a);
  let ink = clamp((params.white - luminance(on_white)) / max(params.white - params.black, 0.01), 0.0, 1.0);
  return premultiply(vec4f(on_white * params.keepColor, ink));
}`,
});
