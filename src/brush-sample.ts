import type { Color } from './extension/api';
import { BrushStroke } from './extension/brush-stroke';
import { FLOATS_PER_MARK } from './extension/marks';
import { bindBrush, STROKE_FORMAT, writeParams } from './extension/programs';
import type { LoadedBrush } from './extension/registry';
import { WetCanvas } from './extension/wet-canvas';
import type { BrushSettings } from './settings';
import type { Sample } from './stroke';

/** 見本の大きさ(CSS ピクセル) */
const WIDTH = 100;
const HEIGHT = 24;
/** 見本に収まる太さ */
const MAX_SIZE = 15;
const STEPS = 48;

/** ブラシの一覧に出す見本を、そのブラシで実際に描く */
export class BrushSampler {
  private readonly canvas = new OffscreenCanvas(1, 1);
  private readonly context: GPUCanvasContext;
  private readonly paper: GPUBuffer;

  constructor(private readonly device: GPUDevice) {
    const context = this.canvas.getContext('webgpu');
    if (!context) throw new Error('WebGPU のキャンバスを作成できませんでした。');
    this.context = context;
    // ブラシのパイプラインは、ストローク用の形式にしか描けない
    context.configure({ device, format: STROKE_FORMAT, alphaMode: 'premultiplied' });
    this.paper = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** 拡張の間違いで描けなければ、空のままにする。知らせるのは実際に描いたとき */
  draw(target: HTMLCanvasElement, { brush, program }: LoadedBrush, values: BrushSettings, color: Color): void {
    const ratio = devicePixelRatio;
    const width = Math.round(WIDTH * ratio);
    const height = Math.round(HEIGHT * ratio);
    target.width = width; // 前の見本も消える
    target.height = height;
    const context = target.getContext('2d')!;

    const size = Math.min(MAX_SIZE, values.size) * ratio;
    const taper = (length: number) => Math.min(length * ratio, width * 0.4);
    let marks;
    try {
      const stroke = new BrushStroke(brush, {
        size,
        color,
        params: values.params,
        seed: 1,
        canvas: brush.sampling ? blank(width, height) : undefined,
        path: {
          size,
          minSize: values.minSize / 100,
          pressureGamma: 1,
          smoothRadius: 0,
          taperIn: taper(values.taperIn),
          taperOut: taper(values.taperOut),
          unit: 1,
        },
      });
      for (const sample of wave(width, height, size)) stroke.add(sample);
      marks = stroke.finish();
    } catch {
      return;
    }
    if (marks.count === 0) return;

    const { device } = this;
    this.canvas.width = width;
    this.canvas.height = height;
    device.queue.writeBuffer(this.paper, 0, new Float32Array([width, height, 0, 0]));
    // 描いている途中の線の設定を書き換えないよう、本番とは別のバッファを使う
    const { bind, uniform } = bindBrush(device, program.pipeline, this.paper, brush.params ?? {});
    writeParams(device, { uniform }, brush.params ?? {}, values.params);
    const vertices = device.createBuffer({
      size: marks.count * FLOATS_PER_MARK * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(vertices, 0, marks.data, 0, marks.count * FLOATS_PER_MARK);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(program.pipeline);
    pass.setBindGroup(0, bind);
    pass.setVertexBuffer(0, vertices);
    pass.draw(4, marks.count);
    pass.end();
    device.queue.submit([encoder.finish()]);
    vertices.destroy();
    uniform.destroy();

    if (brush.erase) {
      // 塗った所を消した跡で見せる
      context.fillStyle = `rgb(${color.map((v) => v * 255).join(' ')} / 0.45)`;
      context.fillRect(0, 0, width, height);
      context.globalCompositeOperation = 'destination-out';
    }
    context.drawImage(this.canvas, 0, 0);
  }
}

/** 端から端までの、ゆるい S 字。筆圧は弱く入って中央で強くなる */
function wave(width: number, height: number, size: number): Sample[] {
  const margin = size / 2 + 2;
  return Array.from({ length: STEPS + 1 }, (_, i) => {
    const t = i / STEPS;
    return {
      x: margin + (width - margin * 2) * t,
      y: height / 2 - Math.sin(t * Math.PI * 2) * Math.max(0, height / 2 - margin),
      pressure: 0.35 + 0.6 * Math.sin(t * Math.PI),
      time: i * 8,
      tiltX: 0,
      tiltY: 0,
    };
  });
}

function blank(width: number, height: number): WetCanvas {
  const scale = 2;
  const size = { width: Math.ceil(width / scale), height: Math.ceil(height / scale) };
  return new WetCanvas({ ...size, data: new Uint8Array(size.width * size.height * 4) }, scale);
}
