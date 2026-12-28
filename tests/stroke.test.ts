import { describe, expect, it } from 'vitest';
import type { StrokePoint } from '../src/extension/api';
import { StrokePath, type PathParams, type Sample } from '../src/stroke';

const BASE: PathParams = {
  size: 10, minSize: 0, pressureGamma: 1, smoothRadius: 0, taperIn: 0, taperOut: 0, unit: 1,
};

function oneShot(samples: Sample[], params: Partial<PathParams> = {}): StrokePoint[] {
  const path = new StrokePath({ ...BASE, ...params });
  for (const s of samples) path.add(s);
  return path.finish();
}

/** 決まった乱数で、結果を再現できるようにする */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 時刻と傾きを補う。5ms ごと = 200Hz */
function pen(points: { x: number; y: number; pressure: number }[]): Sample[] {
  return points.map((p, i) => ({ ...p, time: 1000 + i * 5, tiltX: 0, tiltY: 0 }));
}

function wobbly(count: number, noise: number, seed = 1): Sample[] {
  const rand = random(seed);
  return pen(Array.from({ length: count }, (_, i) => ({
    x: 100 + i * 4 + (rand() - 0.5) * noise,
    y: 300 + Math.sin(i / 25) * 80 + (rand() - 0.5) * noise,
    pressure: 0.5 + 0.4 * Math.sin(i / 15),
  })));
}

describe('StrokePath', () => {
  it.each([
    ['補正なし', {}],
    ['補正あり', { smoothRadius: 40 }],
    ['補正と入り抜き', { smoothRadius: 25, taperIn: 60, taperOut: 90 }],
  ])('少しずつ描いても一度に描いても同じ線になる: %s', (_, params) => {
    const samples = wobbly(300, 3);
    const path = new StrokePath({ ...BASE, ...params });
    const incremental: StrokePoint[] = [];
    samples.forEach((s, i) => {
      path.add(s);
      if (i % 4 === 0) incremental.push(...path.update().committed);
    });
    const committedEarly = incremental.length;
    incremental.push(...path.finish());
    const expected = oneShot(samples, params);
    expect(committedEarly).toBeGreaterThan(expected.length / 2);
    expect(incremental).toHaveLength(expected.length);
    incremental.forEach((p, i) => {
      for (const key of Object.keys(p) as (keyof StrokePoint)[]) expect(p[key]).toBeCloseTo(expected[i][key], 6);
    });
  });

  it('仮の末尾は、確定した点の直後から続く', () => {
    const path = new StrokePath({ ...BASE, smoothRadius: 30, taperOut: 50 });
    let end: StrokePoint | null = null;
    for (const s of wobbly(200, 4)) {
      path.add(s);
      const { committed, tail } = path.update();
      end = committed.at(-1) ?? end;
      if (!end) continue;
      expect(tail[0].distance).toBeGreaterThan(end.distance);
      expect(tail[0].distance - end.distance).toBeLessThan(7);
    }
    expect(end).not.toBeNull();
  });

  it('向き・道のり・速さ・時間が分かる', () => {
    // 5ms ごとに 10px 右下へ = 2px/ms
    const d = 10 / Math.SQRT2;
    const samples = pen(Array.from({ length: 60 }, (_, i) => ({ x: i * d, y: i * d, pressure: 0.5 })));
    const line = oneShot(samples.map((s) => ({ ...s, tiltX: 0.5 })), { smoothRadius: 20 });
    const middle = line[Math.floor(line.length / 2)];
    expect(line[0].angle).toBeCloseTo(Math.PI / 4);
    expect(middle.angle).toBeCloseTo(Math.PI / 4);
    expect(middle.speed).toBeCloseTo(2, 1);
    expect(middle.tiltX).toBeCloseTo(0.5);
    expect(line[0].time).toBe(0);
    expect(line.at(-1)!.time).toBeCloseTo(59 * 5);
    expect(line.at(-1)!.distance).toBeCloseTo(590, 0);
  });

  it('補正で手ぶれが減る', () => {
    const rand = random(7);
    const samples = pen(Array.from({ length: 300 }, (_, i) => ({
      x: i * 3, y: (rand() - 0.5) * 6, pressure: 0.5,
    })));
    const roughness = (radius: number) => {
      const inner = oneShot(samples, { smoothRadius: radius }).filter((p) => p.x > 100 && p.x < 800);
      return Math.sqrt(inner.reduce((sum, p) => sum + p.y * p.y, 0) / inner.length);
    };
    // 1 サンプルごとに独立な雑音なので、参照範囲を広げるほど平均化で小さくなる
    expect(roughness(40)).toBeLessThan(roughness(0) * 0.5);
    expect(roughness(120)).toBeLessThan(roughness(0) * 0.3);
  });

  it('拡大表示では、画面上で同じ動きなら相似な線になる', () => {
    const samples = wobbly(200, 3);
    const params = { size: 10, smoothRadius: 40, taperIn: 60, taperOut: 60 };
    const normal = oneShot(samples, params);
    const zoom = 4;
    const zoomed = oneShot(
      samples.map((s) => ({ ...s, x: s.x / zoom, y: s.y / zoom })),
      { size: 10 / zoom, smoothRadius: 40 / zoom, taperIn: 60 / zoom, taperOut: 60 / zoom, unit: 1 / zoom },
    );
    // 曲線の刻みは紙の解像度で決まり数が違うので、終点・全長・速さを比べる
    const [a, b] = [normal.at(-1)!, zoomed.at(-1)!];
    expect(b.x * zoom).toBeCloseTo(a.x, 3);
    expect(b.y * zoom).toBeCloseTo(a.y, 3);
    expect(Math.abs((b.distance * zoom) / a.distance - 1)).toBeLessThan(0.005);
    expect(b.speed).toBeCloseTo(a.speed, 3);
  });

  it('補正しても小さな円が縮みにくい', () => {
    const samples = pen(Array.from({ length: 121 }, (_, i) => {
      const a = (i / 60) * Math.PI * 2;
      return { x: 40 * Math.cos(a), y: 40 * Math.sin(a), pressure: 0.5 };
    }));
    // 既定の補正量(30)に相当
    const radii = oneShot(samples, { smoothRadius: 22 }).map((p) => Math.hypot(p.x, p.y));
    expect(Math.min(...radii)).toBeGreaterThan(39.5);
  });

  it('描いている間も、線がペン先まで届く', () => {
    const path = new StrokePath({ ...BASE, smoothRadius: 60, taperOut: 100 });
    let last!: Sample;
    for (const s of wobbly(150, 2)) {
      path.add(s);
      last = s;
      const tip = path.update().tail.at(-1)!;
      expect(Math.hypot(tip.x - last.x, tip.y - last.y)).toBeLessThan(3);
    }
  });

  it('動かさずに離すと、筆圧に応じた点になる', () => {
    const line = oneShot(
      pen([{ x: 5, y: 6, pressure: 0.2 }, { x: 5, y: 6, pressure: 0.8 }, { x: 5, y: 6, pressure: 0.1 }]),
      { taperIn: 50, taperOut: 50 },
    );
    expect(line).toHaveLength(1);
    expect(line[0]).toMatchObject({ x: 5, y: 6, angle: 0, distance: 0 });
    expect(line[0].size).toBeCloseTo(8);
  });

  it('入りと抜きで両端が細くなり、中央は太さを保つ', () => {
    const samples = pen(Array.from({ length: 101 }, (_, i) => ({ x: i * 4, y: 0, pressure: 1 })));
    const line = oneShot(samples, { taperIn: 60, taperOut: 120 });
    expect(line[0].size).toBe(0);
    expect(line.at(-1)!.size).toBeCloseTo(0);
    const at = (x: number) => line.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a)).size;
    expect(at(150)).toBeCloseTo(10);
    expect(at(30)).toBeCloseTo(7.5, 0);
    expect(at(340)).toBeCloseTo(7.5, 0);
  });

  it('荒れた入力でも不正な値を出さない', () => {
    const rand = random(3);
    const samples = pen(Array.from({ length: 500 }, () => ({
      x: Math.round(rand() * 30), y: Math.round(rand() * 30), pressure: rand(),
    })));
    for (const smoothRadius of [0, 1, 22, 150]) {
      for (const p of oneShot(samples, { smoothRadius, taperIn: 20, taperOut: 20 })) {
        expect(Object.values(p).every(Number.isFinite)).toBe(true);
        expect(p.size).toBeGreaterThanOrEqual(0);
        expect(p.size).toBeLessThanOrEqual(10);
      }
    }
  });
});
