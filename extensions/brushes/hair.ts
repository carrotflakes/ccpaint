import { defineBrush, slider, type LineEnd } from 'ccpaint';

/** ペン先にばねでつながった毛が、少し遅れてついてくるブラシ */
export default defineBrush({
  name: '毛束',
  order: 30,
  defaults: { size: 60, minSize: 10, smoothing: 30, taperIn: 60, taperOut: 120 },
  params: {
    count: slider('毛の本数', 2, 40, 14),
    thickness: slider('毛の太さ', 0.5, 8, 2, { step: 0.5, unit: 'px' }),
    sway: slider('しなり', 0, 1, 0.5),
  },

  state: ({ params, random }) => ({
    hairs: Array.from({ length: params.count }, () => ({
      offset: random() * 2 - 1,
      weight: 0.3 + random() * 0.7,
      thickness: 0.4 + random() * 0.6,
      // 根元からのずれと、その勢い
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      last: null as LineEnd | null,
    })),
  }),

  spacing: 3,

  step({ point, prev, state, params, size, line }) {
    const moveX = prev ? point.x - prev.x : 0;
    const moveY = prev ? point.y - prev.y : 0;
    for (const hair of state.hairs) {
      // ペンの動きに置いていかれ、ばねで引き戻される
      hair.vx = (hair.vx - moveX * 0.12 * hair.weight - hair.x * 0.02) * 0.86;
      hair.vy = (hair.vy - moveY * 0.12 * hair.weight - hair.y * 0.02) * 0.86;
      hair.x += hair.vx;
      hair.y += hair.vy;

      const spread = (hair.offset * point.size) / 2;
      const end = {
        x: point.x - Math.sin(point.angle) * spread + hair.x * params.sway,
        y: point.y + Math.cos(point.angle) * spread + hair.y * params.sway,
        size: params.thickness * hair.thickness * Math.min(1, (point.size / size) * 1.5),
        distance: point.distance,
      };
      line(hair.last ?? end, end);
      hair.last = end;
    }
  },
});
