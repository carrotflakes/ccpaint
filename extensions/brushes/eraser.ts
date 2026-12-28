import { defineBrush } from 'ccpaint';

export default defineBrush({
  name: '消しゴム',
  order: 90,
  erase: true,
  defaults: { size: 40, minSize: 0, smoothing: 30, taperIn: 0, taperOut: 0 },

  step({ prev, point, line }) {
    line(prev ?? point, point);
  },
});
