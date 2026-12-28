import type { PointerInfo } from './input';

/** 描き味の数値を集めて表示する */
export class Stats {
  private readonly submitDelays: number[] = [];
  private readonly gpuDelays: number[] = [];
  private samples: { time: number; count: number }[] = [];
  private frames: number[] = [];
  private pointer: PointerInfo | null = null;

  constructor(private readonly element: HTMLElement) {
    setInterval(() => this.render(), 200);
  }

  input(pointer: PointerInfo): void {
    this.pointer = pointer;
    this.samples.push({ time: performance.now(), count: pointer.samples });
  }

  /** 入力を反映したフレームを GPU に送った直後に呼ぶ */
  submitted(inputTime: number, device: GPUDevice): void {
    const now = performance.now();
    this.frames.push(now);
    keep(this.submitDelays, now - inputTime);
    device.queue.onSubmittedWorkDone().then(
      () => keep(this.gpuDelays, performance.now() - inputTime),
      () => {}, // GPU との接続が切れたとき。通知は device.lost 側で行う
    );
  }

  private render(): void {
    const since = performance.now() - 1000;
    this.samples = this.samples.filter((s) => s.time > since);
    this.frames = this.frames.filter((t) => t > since);
    if (!this.pointer) {
      this.element.textContent = '線を描くと計測値が出ます';
      return;
    }
    // 描いていない間は直前の値を残す
    if (this.frames.length < 2 || this.samples.length === 0) return;
    const { device, pressure, tiltX, tiltY } = this.pointer;
    const rate = this.samples.reduce((sum, s) => sum + s.count, 0) / span(this.samples.map((s) => s.time));
    const lines = [
      ['入力', device === 'pen' ? 'ペン' : 'マウス'],
      ['筆圧', pressure.toFixed(3)],
      ['傾き', `${tiltX}° / ${tiltY}°`],
      ['入力頻度', `${Math.round(rate)} Hz`],
      ['描画頻度', `${Math.round(this.frames.length / span(this.frames))} fps`],
      ['入力→描画命令', summary(this.submitDelays)],
      ['入力→GPU完了', summary(this.gpuDelays)],
    ];
    this.element.replaceChildren(...lines.map(([label, value]) => {
      const row = document.createElement('div');
      const name = document.createElement('span');
      const body = document.createElement('b');
      name.textContent = label;
      body.textContent = value;
      row.append(name, body);
      return row;
    }));
  }
}

function keep(values: number[], value: number): void {
  values.push(value);
  if (values.length > 120) values.shift();
}

/** 時刻列の長さ(秒)。描き始めの 1 秒未満でも頻度が低く出ないようにする */
function span(times: number[]): number {
  return Math.max(0.1, (times[times.length - 1] - times[0]) / 1000);
}

function summary(values: number[]): string {
  if (values.length === 0) return '-';
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))].toFixed(1);
  return `${at(0.5)} ms(悪いとき ${at(0.95)})`;
}
