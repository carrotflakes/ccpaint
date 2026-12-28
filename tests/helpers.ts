import type { Brush } from '../src/extension/api';
import { BrushStroke, type BrushSetup } from '../src/extension/brush-stroke';
import { FLOATS_PER_MARK, type Marks } from '../src/extension/marks';
import { WetCanvas } from '../src/extension/wet-canvas';
import { paramValues } from '../src/settings';
import type { Sample } from '../src/stroke';

/** S 字を描く 200Hz のペン入力。筆圧と傾きも変わる */
export const WAVE: Sample[] = Array.from({ length: 200 }, (_, i) => ({
  x: 100 + i * 4,
  y: 300 + Math.sin(i / 25) * 80,
  pressure: 0.5 + 0.4 * Math.sin(i / 15),
  time: i * 5,
  tiltX: 0.4 * Math.sin(i / 40),
  tiltY: 0.3,
}));

/** 左半分が赤、右半分が何も塗られていない 1000×600 の紙 */
function halfPainted(): WetCanvas {
  const scale = 5;
  const [width, height] = [1000 / scale, 600 / scale];
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) if ((i / 4) % width < width / 2) data.set([255, 0, 0, 255], i);
  return new WetCanvas({ width, height, data }, scale);
}

export function setup(brush: Brush, change: Partial<BrushSetup> = {}): BrushSetup {
  const size = brush.defaults?.size ?? 10;
  return {
    size,
    color: [0.8, 0.2, 0.1],
    params: paramValues(brush.params ?? {}),
    seed: 1234,
    canvas: brush.sampling ? halfPainted() : undefined,
    path: { size, minSize: 0, pressureGamma: 1, smoothRadius: 22, taperIn: 30, taperOut: 40, unit: 1 },
    ...change,
  };
}

function copy({ data, count }: Marks): number[] {
  return [...data.subarray(0, count * FLOATS_PER_MARK)];
}

export function drawAtOnce(brush: Brush, samples: Sample[], config = setup(brush)): number[] {
  const stroke = new BrushStroke(brush, config);
  for (const s of samples) stroke.add(s);
  return copy(stroke.finish());
}

/** 実際の操作のように、少しずつ画面を更新しながら描く */
export function drawLive(brush: Brush, samples: Sample[], config = setup(brush)): { early: number; marks: number[] } {
  const stroke = new BrushStroke(brush, config);
  const marks: number[] = [];
  samples.forEach((s, i) => {
    stroke.add(s);
    if (i % 3 === 0) marks.push(...copy(stroke.update().committed));
  });
  const early = marks.length;
  marks.push(...copy(stroke.finish()));
  return { early, marks };
}

export function worstDifference(a: number[], b: number[]): number {
  return a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0);
}
