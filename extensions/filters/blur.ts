import { defineFilter, slider } from 'ccpaint';

export default defineFilter({
  name: 'ぼかし',
  order: 0,
  params: {
    radius: slider('強さ', 0, 100, 8, { step: 0.5, unit: 'px' }),
  },
  // 横と縦に分けると、広い範囲でも軽い
  passes: 2,

  shader: /* wgsl */ `
fn render(p: vec2f) -> vec4f {
  if (params.radius <= 0.0) { return source(p); }
  let direction = select(vec2f(0.0, 1.0), vec2f(1.0, 0.0), pass_index() == 0);
  // 2.5 倍の所で重みがほぼ 0 になる。広いときは間を飛ばして 64 回に抑える
  let reach = params.radius * 1.25;
  let stride = max(1.0, reach / 32.0);
  var sum = source(p);
  var total = 1.0;
  for (var d = stride; d <= reach; d += stride) {
    let w = exp(-0.5 * pow(d / (params.radius * 0.5), 2.0));
    sum += w * (source(p + direction * d) + source(p - direction * d));
    total += 2.0 * w;
  }
  return sum / total;
}`,
});
