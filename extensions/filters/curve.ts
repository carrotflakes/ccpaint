import { defineFilter, slider } from 'ccpaint';

export default defineFilter({
  name: 'トーンカーブ',
  order: 11,
  colorOnly: true,
  params: {
    shadow: slider('暗い所', -100, 100, 0),
    middle: slider('中間', -100, 100, 0),
    highlight: slider('明るい所', -100, 100, 0),
  },

  // 黒と白を動かさずに、間の 3 点を上げ下げした、なめらかな曲線
  shader: /* wgsl */ `
fn curve(x: vec3f) -> vec3f {
  let y = 1.0 - x;
  let raised = params.shadow * 4.0 * x * y * y * y
    + params.middle * 6.0 * x * x * y * y
    + params.highlight * 4.0 * x * x * x * y;
  return x + raised * 0.005;
}

fn render(p: vec2f) -> vec4f {
  let c = unpremultiply(source(p));
  return premultiply(vec4f(clamp(curve(c.rgb), vec3f(0.0), vec3f(1.0)), c.a));
}`,
});
