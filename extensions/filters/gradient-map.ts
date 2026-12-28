import { color, defineFilter, slider } from 'ccpaint';

export default defineFilter({
  name: 'グラデーションマップ',
  order: 12,
  colorOnly: true,
  params: {
    dark: color('暗い所の色', '#25304a'),
    middle: color('中間の色', '#c8705a'),
    light: color('明るい所の色', '#ffffff'),
    center: slider('中間の位置', 0.05, 0.95, 0.5),
    amount: slider('強さ', 0, 100, 100, { unit: '%' }),
  },

  // 明るさを、暗い所から明るい所までの色に置き換える
  shader: /* wgsl */ `
fn render(p: vec2f) -> vec4f {
  let c = unpremultiply(source(p));
  let l = luminance(c.rgb);
  let low = mix(params.dark, params.middle, clamp(l / params.center, 0.0, 1.0));
  let mapped = mix(low, params.light, clamp((l - params.center) / (1.0 - params.center), 0.0, 1.0));
  return premultiply(vec4f(mix(c.rgb, mapped.rgb, params.amount / 100.0), c.a));
}`,
});
