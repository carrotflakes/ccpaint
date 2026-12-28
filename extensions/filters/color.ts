import { defineFilter, slider } from 'ccpaint';

export default defineFilter({
  name: '色調補正',
  order: 10,
  colorOnly: true,
  params: {
    hue: slider('色相', -180, 180, 0, { unit: '°' }),
    saturation: slider('鮮やかさ', -100, 100, 0),
    brightness: slider('明るさ', -100, 100, 0),
    contrast: slider('コントラスト', -100, 100, 0),
  },

  shader: /* wgsl */ `
fn render(p: vec2f) -> vec4f {
  let c = unpremultiply(source(p));
  // 灰色の軸のまわりに回すと、色相だけが変わる
  let axis = vec3f(0.57735);
  let angle = radians(params.hue);
  var rgb = c.rgb * cos(angle) + cross(axis, c.rgb) * sin(angle) + axis * dot(axis, c.rgb) * (1.0 - cos(angle));
  rgb = mix(vec3f(luminance(rgb)), rgb, 1.0 + params.saturation / 100.0);
  rgb = (rgb - 0.5) * exp2(params.contrast / 50.0) + 0.5 + params.brightness / 100.0;
  return premultiply(vec4f(clamp(rgb, vec3f(0.0), vec3f(1.0)), c.a));
}`,
});
