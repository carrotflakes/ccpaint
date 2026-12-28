import { defineBrush } from 'ccpaint';

export default defineBrush({
  name: 'ペン',
  order: 0,
  defaults: { size: 10, minSize: 0, smoothing: 30, taperIn: 40, taperOut: 60 },

  step({ prev, point, line }) {
    // 描き始めは prev がないので、その場に点を打つ
    line(prev ?? point, point);
  },
});
