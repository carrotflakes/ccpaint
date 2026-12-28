import type { Sample } from './stroke';
import type { Device } from './settings';
import type { Point } from './view';

export interface PointerInfo {
  device: Device;
  /** 0〜1 */
  pressure: number;
  tiltX: number;
  tiltY: number;
  /** 今回のイベントに含まれていたサンプル数 */
  samples: number;
  /** 最新サンプルの発生時刻(performance.now と同じ時間軸) */
  time: number;
  /** ペンの消しゴム側を使っている */
  eraserEnd: boolean;
  shift: boolean;
  alt: boolean;
}

export interface PointerListener {
  begin(sample: Sample, info: PointerInfo): void;
  move(samples: Sample[], info: PointerInfo): void;
  end(): void;
  /** マウスの速度の影響(0〜1) */
  mouseSpeed(): number;
  /** 画面のピクセル座標を紙の座標に直す */
  toPaper(p: Point): Point;
  /** 画面上の向きを紙の上の向きに直す */
  toPaperDirection(v: Point): Point;
}

const PEN_ERASER_BUTTON = 5;

/** ポインターイベントを、紙の座標のサンプル列に直して渡す */
export function listenPointer(canvas: HTMLCanvasElement, listener: PointerListener): void {
  let active: number | null = null;
  let mouse: MousePressure | null = null;
  let eraserEnd = false;

  const toSample = (e: PointerEvent, pressure: number): Sample => {
    const rect = canvas.getBoundingClientRect();
    const { x, y } = listener.toPaper({
      x: (e.clientX - rect.left) * (canvas.width / rect.width),
      y: (e.clientY - rect.top) * (canvas.height / rect.height),
    });
    // 角度を 90° で割り、斜めに倒しても長さが 1 を超えないようにする
    const lean = Math.max(90, Math.hypot(e.tiltX, e.tiltY));
    const tilt = listener.toPaperDirection({ x: e.tiltX / lean, y: e.tiltY / lean });
    return { x, y, pressure, time: e.timeStamp, tiltX: tilt.x, tiltY: tilt.y };
  };

  const info = (e: PointerEvent, pressure: number, samples: number): PointerInfo => ({
    device: e.pointerType === 'pen' ? 'pen' : 'mouse',
    pressure,
    tiltX: e.tiltX,
    tiltY: e.tiltY,
    samples,
    time: e.timeStamp,
    eraserEnd,
    shift: e.shiftKey,
    alt: e.altKey,
  });

  canvas.addEventListener('pointerdown', (e) => {
    // 液タブに手を置いて描けるよう、指の入力は無視する
    if (active !== null || e.pointerType === 'touch') return;
    eraserEnd = e.pointerType === 'pen' && e.button === PEN_ERASER_BUTTON;
    if (e.button !== 0 && !eraserEnd) return;
    e.preventDefault();
    active = e.pointerId;
    canvas.setPointerCapture(e.pointerId);
    mouse = e.pointerType === 'pen' ? null : new MousePressure(e, listener.mouseSpeed());
    const pressure = mouse ? mouse.value : e.pressure;
    listener.begin(toSample(e, pressure), info(e, pressure, 1));
  });

  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== active) return;
    // ブラウザは 1 フレーム分の入力をまとめて送るので、間引かれた分も取り出す
    const coalesced = e.getCoalescedEvents();
    const events = coalesced.length > 0 ? coalesced : [e];
    let pressure = e.pressure;
    const samples = events.map((event) => {
      pressure = mouse ? mouse.next(event) : event.pressure;
      return toSample(event, pressure);
    });
    listener.move(samples, info(events[events.length - 1], pressure, samples.length));
  });

  const end = (e: PointerEvent) => {
    if (e.pointerId !== active) return;
    active = null;
    listener.end();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('lostpointercapture', end);
  // ペンの長押しで右クリックメニューが出ないようにする
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
}

/** 筆圧のないマウスで、速く動かすほど細くなる擬似筆圧を作る */
class MousePressure {
  value: number;
  private speed = 0;
  private last: { x: number; y: number; time: number };

  constructor(e: PointerEvent, private readonly amount: number) {
    this.value = 1 - amount / 2;
    this.last = { x: e.clientX, y: e.clientY, time: e.timeStamp };
  }

  next(e: PointerEvent): number {
    const dt = Math.min(30, e.timeStamp - this.last.time);
    if (dt > 0) {
      const distance = Math.hypot(e.clientX - this.last.x, e.clientY - this.last.y);
      this.speed += (distance / dt - this.speed) * (1 - Math.exp(-dt / 25));
      // 3px/ms(画面を横切るほどの速さ)でほぼ最小になる
      const target = 1 - this.amount * Math.min(1, this.speed / 3);
      this.value += (target - this.value) * (1 - Math.exp(-dt / 40));
      this.last = { x: e.clientX, y: e.clientY, time: e.timeStamp };
    }
    return this.value;
  }
}
