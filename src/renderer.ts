import cutCode from './shaders/cut.wgsl?raw';
import displayCode from './shaders/display.wgsl?raw';
import fieldCode from './shaders/field.wgsl?raw';
import flatCode from './shaders/flat.wgsl?raw';
import fullscreenCode from './shaders/fullscreen.wgsl?raw';
import placeCode from './shaders/place.wgsl?raw';
import pushCode from './shaders/push.wgsl?raw';
import shrinkCode from './shaders/shrink.wgsl?raw';
import smoothCode from './shaders/smooth.wgsl?raw';
import strokeCode from './shaders/stroke.wgsl?raw';
import warpCode from './shaders/warp.wgsl?raw';
import { IDENTITY, invert, isShift, type Affine } from './affine';
import { clip, union, type Bounds } from './bounds';
import { ATOP, Compositor, over, scissor, type AdjustmentProgram, type Image, type PictureInput } from './compositor';
import type { Color } from './extension/api';
import { FLOATS_PER_MARK, type Marks } from './extension/marks';
import { LAYER_FORMAT, STROKE_FORMAT, type BrushProgram, type FilterProgram } from './extension/programs';
import type { Adjustment, LayerNodes } from './layer-tree';
import type { Selection } from './selection';
import { TileStore, type Snapshot } from './tiles';
import type { Point, Rect, View } from './view';

const MASK_FORMAT: GPUTextureFormat = 'r8unorm';
/** ゆがみの量は、紙より粗く持つ。1 画素が紙の何 px か */
const WARP_SCALE = 2;
const WARP_FORMAT: GPUTextureFormat = 'rg32float';
/** 少しずつ読み出すとき、続けて使ってよい時間(ミリ秒) */
const SLICE = 2;

export interface StrokeStyle {
  program: BrushProgram;
  erase: boolean;
  /** 塗り重ねるほど濃くするか。false なら濃いほうを残す */
  build: boolean;
  /** 透明な所を保護するか */
  lock: boolean;
  /** 選択ペンで描くとき、選択範囲に足すか削るか。絵には焼き込まない */
  select?: 'add' | 'subtract';
}

/** レイヤーやマスク 1 枚分の画素。アルファ乗算済み */
export interface Surface extends Image {
  /** 中身を書き換えるたびに増える。読み出しておいた画素が古くなったかを調べるのに使う */
  revision: number;
}

/** ゆがみの量。紙の座標ごとに、元の絵のどこを見るかのずれを持つ */
export type WarpField = GPUTexture;

export interface Pixels {
  width: number;
  height: number;
  /** RGBA、アルファ乗算済み */
  data: Uint8Array<ArrayBuffer>;
}

/** ブラシの印を GPU に送るバッファ。足りなくなったら作り直す */
class MarkBuffer {
  count = 0;
  private buffer: GPUBuffer | null = null;

  constructor(private readonly device: GPUDevice) {}

  write({ data, count }: Marks): void {
    this.count = count;
    if (count === 0) return;
    const bytes = count * FLOATS_PER_MARK * 4;
    if (!this.buffer || this.buffer.size < bytes) {
      this.buffer?.destroy();
      this.buffer = this.device.createBuffer({
        size: Math.max(16384, bytes * 2),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.buffer, 0, data, 0, count * FLOATS_PER_MARK);
  }

  draw(pass: GPURenderPassEncoder): void {
    if (this.count === 0 || !this.buffer) return;
    pass.setVertexBuffer(0, this.buffer);
    pass.draw(4, this.count);
  }
}

/** 紙の大きさに依存する作業用テクスチャ */
interface Workspace {
  width: number;
  height: number;
  /** 描画中のストロークの確定部と、毎フレーム描き直す末尾 */
  stroke: GPUTexture;
  tail: GPUTexture;
  /** 全レイヤーの合成結果。通常以外の合成モードがあるときだけ、用紙も含む */
  picture: GPUTexture;
  /** 選択範囲。何も選んでいなければ全体が 1 */
  selection: GPUTexture;
  strokeView: GPUTextureView;
  tailView: GPUTextureView;
  pictureView: GPUTextureView;
  selectionView: GPUTextureView;
  tiles: TileStore;
  strokeBind: GPUBindGroup;
  displayBind: GPUBindGroup;
}

export class Renderer {
  /** adjustment は、調整レイヤーに使うフィルタを探す関数 */
  static async create(
    canvas: HTMLCanvasElement,
    adjustment: (node: Adjustment) => AdjustmentProgram | undefined,
  ): Promise<Renderer> {
    if (!navigator.gpu) {
      throw new Error('このブラウザは WebGPU に対応していません。最新の Chrome か Edge で開いてください。');
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      throw new Error('WebGPU を使える GPU が見つかりません。ブラウザのハードウェア アクセラレーションが有効か確認してください。');
    }
    const device = await adapter.requestDevice();
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('WebGPU のキャンバスを作成できませんでした。');
    return new Renderer(device, context, adjustment);
  }

  private readonly inkPipeline: GPURenderPipeline;
  private readonly erasePipeline: GPURenderPipeline;
  /** 透明な所を保護しながら描く */
  private readonly lockedInkPipeline: GPURenderPipeline;
  private readonly displayPipeline: GPURenderPipeline;
  /** 選択範囲の中を 1 色で塗る・消す */
  private readonly flatInkPipeline: GPURenderPipeline;
  private readonly flatLockedPipeline: GPURenderPipeline;
  private readonly flatErasePipeline: GPURenderPipeline;
  private readonly cutPipeline: GPURenderPipeline;
  private readonly shrinkPipeline: GPURenderPipeline;
  private readonly placePipeline: GPURenderPipeline;
  private readonly pushPipeline: GPURenderPipeline;
  private readonly warpPipeline: GPURenderPipeline;

  private readonly strokeLayout: GPUBindGroupLayout;
  private readonly flatLayout: GPUBindGroupLayout;
  private readonly compositor: Compositor;

  /** 紙の大きさ。ブラシのシェーダーに渡す */
  readonly paperUniform: GPUBuffer;
  private readonly styleBuffer: GPUBuffer;
  private readonly viewBuffer: GPUBuffer;
  /** 1 回で終わる処理(塗る・切り取る・縮める)に渡す値 */
  private readonly jobBuffer: GPUBuffer;
  private readonly sampler: GPUSampler;

  private readonly committed: MarkBuffer;
  private readonly tail: MarkBuffer;
  private style: StrokeStyle | null = null;
  /** フィルタの途中結果と、回ごとの情報 */
  private filterSteps: GPUTexture[] = [];
  private readonly filterJobs: GPUBuffer[] = [];

  private workspace: Workspace | null = null;
  /** ゆがみの量を書き換えるときの、途中結果 */
  private warpStep: WarpField | null = null;
  private selection: Selection | null = null;
  /** 選択範囲の縁を、どう変形して表示するか。動かしている途中だけ使う */
  selectionTransform: Affine = IDENTITY;
  /** 新しい紙にする範囲。その外を暗く表示する。キャンバスサイズを決めている間だけ使う */
  newPaper: Rect | null = null;
  /** 選んでいない所に色を付けて見せるか。選択範囲を調整している間だけ使う */
  veil = false;
  /** 紙の外の明るさ(0〜1) */
  outside = 0;
  /** 描画中のストロークが触れたタイルと範囲 */
  private readonly touched = new Set<number>();
  private strokeBounds: Bounds | null = null;
  private tailBounds: Bounds | null = null;
  /** 合成し直しが必要な範囲 */
  private dirty: Bounds | null = null;

  private constructor(
    readonly device: GPUDevice,
    private readonly context: GPUCanvasContext,
    adjustment: (node: Adjustment) => AdjustmentProgram | undefined,
  ) {
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });

    const shader = (code: string) => device.createShaderModule({ code: fullscreenCode + code });
    const stroke = shader(strokeCode);
    const display = shader(displayCode);
    const flat = shader(flatCode);

    const uniform = (binding: number): GPUBindGroupLayoutEntry =>
      ({ binding, visibility: GPUShaderStage.FRAGMENT, buffer: {} });
    const texture = (binding: number): GPUBindGroupLayoutEntry =>
      ({ binding, visibility: GPUShaderStage.FRAGMENT, texture: {} });
    this.strokeLayout = device.createBindGroupLayout({ entries: [texture(0), texture(1)] });
    this.flatLayout = device.createBindGroupLayout({ entries: [uniform(0), texture(1)] });

    const colorPipeline = (
      module: GPUShaderModule,
      layout: GPUBindGroupLayout,
      blend: GPUBlendState,
    ) => device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module },
      fragment: { module, targets: [{ format: LAYER_FORMAT, blend }] },
    });
    this.inkPipeline = colorPipeline(stroke, this.strokeLayout, over('one'));
    this.erasePipeline = colorPipeline(stroke, this.strokeLayout, over('zero'));
    this.lockedInkPipeline = colorPipeline(stroke, this.strokeLayout, ATOP);
    this.flatInkPipeline = colorPipeline(flat, this.flatLayout, over('one'));
    this.flatErasePipeline = colorPipeline(flat, this.flatLayout, over('zero'));
    this.flatLockedPipeline = colorPipeline(flat, this.flatLayout, ATOP);

    const simplePipeline = (module: GPUShaderModule, target: GPUTextureFormat) => device.createRenderPipeline({
      layout: 'auto',
      vertex: { module },
      fragment: { module, targets: [{ format: target }] },
    });
    this.displayPipeline = simplePipeline(display, format);
    this.cutPipeline = simplePipeline(shader(smoothCode + cutCode), LAYER_FORMAT);
    this.shrinkPipeline = simplePipeline(shader(shrinkCode), LAYER_FORMAT);
    this.placePipeline = simplePipeline(shader(placeCode), LAYER_FORMAT);
    this.pushPipeline = simplePipeline(shader(fieldCode + pushCode), WARP_FORMAT);
    this.warpPipeline = simplePipeline(shader(fieldCode + smoothCode + warpCode), LAYER_FORMAT);

    this.paperUniform = this.createUniform(16);
    this.styleBuffer = this.createUniform(16);
    this.viewBuffer = this.createUniform(96);
    this.jobBuffer = this.createUniform(32);
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.committed = new MarkBuffer(device);
    this.tail = new MarkBuffer(device);
    this.compositor = new Compositor(device, this.styleBuffer, this.sampler, adjustment);
  }

  get maxSize(): number {
    return this.device.limits.maxTextureDimension2D;
  }

  /** 紙の大きさを決め、作業用テクスチャを作り直す。以前の Surface は、元の大きさに戻すまで描けない */
  setPaper(width: number, height: number): void {
    if (this.workspace) {
      const { stroke, tail, picture, selection, tiles } = this.workspace;
      tiles.destroy();
      for (const texture of [stroke, tail, picture, selection]) texture.destroy();
    }
    const { device } = this;
    const create = (format: GPUTextureFormat, usage = 0) => device.createTexture({
      size: [width, height],
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | usage,
    });
    this.releaseFilterSteps();
    this.warpStep?.destroy();
    this.warpStep = null;
    const stroke = create(STROKE_FORMAT);
    const tail = create(STROKE_FORMAT);
    const picture = create(LAYER_FORMAT, GPUTextureUsage.COPY_SRC);
    const selection = create(MASK_FORMAT, GPUTextureUsage.COPY_DST);
    const strokeView = stroke.createView();
    const tailView = tail.createView();
    const pictureView = picture.createView();
    const selectionView = selection.createView();
    device.queue.writeBuffer(this.paperUniform, 0, new Float32Array([width, height, 0, 0]));
    this.compositor.setPaper({ width, height, stroke: strokeView, tail: tailView, selection: selectionView });
    this.workspace = {
      width, height, stroke, tail, picture, selection, strokeView, tailView, pictureView, selectionView,
      tiles: new TileStore(device, width, height),
      strokeBind: device.createBindGroup({
        layout: this.strokeLayout,
        entries: [{ binding: 0, resource: strokeView }, { binding: 1, resource: selectionView }],
      }),
      displayBind: device.createBindGroup({
        layout: this.displayPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.viewBuffer } },
          { binding: 1, resource: pictureView },
          { binding: 2, resource: this.sampler },
          { binding: 3, resource: selectionView },
          { binding: 4, resource: strokeView },
          { binding: 5, resource: tailView },
        ],
      }),
    };
    this.uploadSelection(null);
    this.touched.clear();
    this.strokeBounds = null;
    this.tailBounds = null;
    this.invalidate();
  }

  createSurface(): Surface {
    return { ...this.compositor.createImage(), revision: 0 };
  }

  destroySurface(surface: Surface): void {
    surface.texture.destroy();
  }

  /** 以後の描画を選択範囲の中に限る。null なら紙全体に描ける */
  setSelection(selection: Selection | null): void {
    if (selection === this.selection) return;
    this.uploadSelection(selection);
  }

  copySurface(source: Surface): Surface {
    const copy = this.createSurface();
    const encoder = this.device.createCommandEncoder();
    encoder.copyTextureToTexture(
      { texture: source.texture }, { texture: copy.texture }, [this.paper.width, this.paper.height],
    );
    this.device.queue.submit([encoder.finish()]);
    return copy;
  }

  /** 前の大きさの紙の画素を、今の紙に写す。今の紙の左上は、前の紙の origin にある。extend なら端の画素を外へ延ばす */
  placeSurface(source: Surface, origin: { x: number; y: number }, extend: boolean): Surface {
    const placed = this.createSurface();
    this.device.queue.writeBuffer(this.jobBuffer, 0, new Float32Array([origin.x, origin.y, extend ? 1 : 0, 0]));
    const encoder = this.device.createCommandEncoder();
    this.drawOnce(encoder, this.placePipeline, placed.view, [{ buffer: this.jobBuffer }, source.view]);
    this.device.queue.submit([encoder.finish()]);
    return placed;
  }

  /** 選択範囲の中だけを写し取る。何も選んでいなければ全体になる */
  copySelected(source: Surface): Surface {
    const copy = this.createSurface();
    this.cut(source, copy, this.paper.selectionView, IDENTITY, false);
    return copy;
  }

  /**
   * source のうち mask の中だけを変形した結果を、target に書く。
   * 続けて動かす間に選択範囲が変わっても元の形を使えるよう、mask は createMask で別に持つ。
   * area があれば、その中だけを書き換える。rough なら、画素の間を粗く補って速く描く。
   */
  moveSelected(
    source: Surface,
    target: Surface,
    mask: GPUTexture,
    matrix: Affine,
    { area, rough }: { area: Bounds | null; rough: boolean },
  ): void {
    target.revision++;
    this.cut(source, target, mask.createView(), matrix, true, area ?? this.whole, rough);
    this.dirty = union(this.dirty, area ?? this.whole);
  }

  /** どこもずれていない、ゆがみの量を作る */
  createWarp(): WarpField {
    return this.device.createTexture({
      size: [Math.ceil(this.paper.width / WARP_SCALE), Math.ceil(this.paper.height / WARP_SCALE)],
      format: WARP_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
    });
  }

  copyWarp(from: WarpField, to: WarpField): void {
    const encoder = this.device.createCommandEncoder();
    encoder.copyTextureToTexture({ texture: from }, { texture: to }, [from.width, from.height]);
    this.device.queue.submit([encoder.finish()]);
  }

  /** 中心が center に来るまで shift だけ押した分を、ゆがみの量に足す。area は、ブラシが触れる範囲 */
  pushWarp(field: WarpField, center: Point, shift: Point, radius: number, area: Bounds): void {
    const step = (this.warpStep ??= this.createWarp());
    const { left, top, right, bottom } = area;
    const cells = clip({
      left: left / WARP_SCALE, top: top / WARP_SCALE, right: right / WARP_SCALE, bottom: bottom / WARP_SCALE,
    }, field.width, field.height)!;
    this.device.queue.writeBuffer(this.jobBuffer, 0, new Float32Array([
      center.x, center.y, shift.x, shift.y, radius, WARP_SCALE, 0, 0,
    ]));
    const encoder = this.device.createCommandEncoder();
    const resources = [{ buffer: this.jobBuffer }, field.createView(), this.paper.selectionView];
    this.drawOnce(encoder, this.pushPipeline, step.createView(), resources, cells);
    const origin = [cells.left, cells.top];
    encoder.copyTextureToTexture(
      { texture: step, origin }, { texture: field, origin }, [cells.right - cells.left, cells.bottom - cells.top],
    );
    this.device.queue.submit([encoder.finish()]);
  }

  /** base をゆがめた絵のうち、area の中を target に描く。返り値は、captured に、新しく触れたタイルの描く前の画素を足したもの */
  drawWarp(field: WarpField, base: Surface, target: Surface, area: Bounds, captured: Snapshot | null): Snapshot {
    const { tiles, selectionView } = this.paper;
    const encoder = this.device.createCommandEncoder();
    const fresh = [...tiles.touching(area)].filter((index) => !captured?.tiles.has(index));
    const added = tiles.capture(encoder, target.texture, fresh);
    target.revision++;
    this.drawOnce(encoder, this.warpPipeline, target.view, [field.createView(), base.view, selectionView], area);
    this.device.queue.submit([encoder.finish()]);
    this.dirty = union(this.dirty, area);
    return { tiles: new Map([...(captured?.tiles ?? []), ...added.tiles]) };
  }

  createMask(selection: Selection | null): GPUTexture {
    const { width, height } = this.paper;
    const texture = this.device.createTexture({
      size: [width, height],
      format: MASK_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.writeMask(texture, selection);
    return texture;
  }

  /** 画像を (x, y) に置く。紙からはみ出す部分は捨てる */
  writeImage(surface: Surface, image: ImageBitmap, x: number, y: number): void {
    const left = Math.max(0, x);
    const top = Math.max(0, y);
    const width = Math.min(this.paper.width, x + image.width) - left;
    const height = Math.min(this.paper.height, y + image.height) - top;
    if (width <= 0 || height <= 0) return;
    this.device.queue.copyExternalImageToTexture(
      { source: image, origin: [left - x, top - y] },
      { texture: surface.texture, origin: [left, top], premultipliedAlpha: true },
      [width, height],
    );
  }

  /** 複数のレイヤーを見た目どおりに 1 枚へまとめる */
  flatten(layers: LayerNodes): Surface {
    const result = this.createSurface();
    const encoder = this.device.createCommandEncoder();
    this.compositor.compose(encoder, result, { layers, active: null, editMask: false, paper: false }, this.whole);
    this.device.queue.submit([encoder.finish()]);
    return result;
  }

  beginStroke(style: StrokeStyle): void {
    const { erase, build, lock } = style;
    this.style = style;
    this.device.queue.writeBuffer(this.styleBuffer, 0, new Float32Array([erase, build, lock, 0].map(Number)));
  }

  /** 描きかけのストロークを捨てる */
  cancelStroke(): void {
    const encoder = this.device.createCommandEncoder();
    this.endStroke(encoder);
    this.device.queue.submit([encoder.finish()]);
  }

  /** レイヤーの構成や中身が変わったとき、全体を合成し直させる */
  invalidate(): void {
    this.dirty = this.whole;
  }

  /** 確定した印を描き足し、仮の末尾を差し替える */
  drawStroke(committed: Marks, tail: Marks): void {
    this.addToStroke(committed);
    const previousTail = this.tailBounds;
    this.tailBounds = this.boundsOf(tail);
    this.dirty = union(this.dirty, union(previousTail, this.tailBounds));

    this.tail.write(tail);
    const encoder = this.device.createCommandEncoder();
    this.drawMarks(encoder, this.committed, this.paper.strokeView, 'load');
    this.drawMarks(encoder, this.tail, this.paper.tailView, 'clear');
    this.device.queue.submit([encoder.finish()]);
  }

  /** 残りの印を描いてストロークをレイヤーに焼き込む。紙にも選択範囲にも触れていなければ null */
  commitStroke(surface: Surface, rest: Marks): Snapshot | null {
    this.addToStroke(rest);
    const { strokeView, strokeBind } = this.paper;
    const encoder = this.device.createCommandEncoder();
    this.drawMarks(encoder, this.committed, strokeView, 'load');

    let snapshot: Snapshot | null = null;
    const selected = this.selection && new Set(this.paper.tiles.touching(this.selection.bounds));
    const touched = selected ? [...this.touched].filter((index) => selected.has(index)) : [...this.touched];
    if (touched.length > 0 && this.strokeBounds) {
      surface.revision++;
      snapshot = this.paper.tiles.capture(encoder, surface.texture, touched);
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: surface.view, loadOp: 'load', storeOp: 'store' }],
      });
      const { erase, lock } = this.style!;
      pass.setPipeline(erase ? this.erasePipeline : lock ? this.lockedInkPipeline : this.inkPipeline);
      pass.setBindGroup(0, strokeBind);
      scissor(pass, this.strokeBounds);
      pass.draw(3);
      pass.end();
    }
    this.endStroke(encoder);
    this.device.queue.submit([encoder.finish()]);
    return snapshot;
  }

  /** 残りの印を描き、ストロークの濃さ(0〜255)を読み出して捨てる。紙に触れていなければ null */
  async readStroke(rest: Marks): Promise<{ bounds: Bounds; alpha: Uint8Array } | null> {
    this.addToStroke(rest);
    const { strokeView } = this.paper;
    const bounds = this.strokeBounds;
    const encoder = this.device.createCommandEncoder();
    this.drawMarks(encoder, this.committed, strokeView, 'load');
    if (!bounds) {
      this.endStroke(encoder);
      this.device.queue.submit([encoder.finish()]);
      return null;
    }
    const reading = this.shrink(encoder, strokeView, 1, bounds);
    this.cancelStroke(); // 読み出しは送り終えているので、すぐ次の線を描き始められる
    const { data } = await reading;
    const alpha = new Uint8Array(data.length / 4);
    for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
    return { bounds, alpha };
  }

  /** source にフィルタをかけた結果を target に書く。値は先に writeParams で渡しておく */
  runFilter(program: FilterProgram, source: Surface, target: Surface): void {
    const { width, height } = this.paper;
    const { passes, layout, uniform } = program;
    target.revision++;
    while (this.filterSteps.length < Math.min(2, passes - 1)) {
      this.filterSteps.push(this.device.createTexture({
        size: [width, height],
        format: STROKE_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      }));
    }
    const encoder = this.device.createCommandEncoder();
    for (let i = 0; i < passes; i++) {
      const job = (this.filterJobs[i] ??= this.createUniform(16));
      const last = i === passes - 1;
      this.device.queue.writeBuffer(job, 0, new Float32Array([width, height, i, last ? 1 : 0]));
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: last ? target.view : this.filterSteps[i % 2].createView(),
          loadOp: 'clear',
          storeOp: 'store',
        }],
      });
      pass.setPipeline(last ? program.final : program.middle);
      pass.setBindGroup(0, this.device.createBindGroup({
        layout,
        entries: [
          { binding: 0, resource: { buffer: job } },
          { binding: 1, resource: { buffer: uniform } },
          { binding: 2, resource: i === 0 ? source.view : this.filterSteps[(i - 1) % 2].createView() },
          { binding: 3, resource: source.view },
          { binding: 4, resource: this.sampler },
          { binding: 5, resource: this.paper.selectionView },
        ],
      }));
      pass.draw(3);
      pass.end();
    }
    this.device.queue.submit([encoder.finish()]);
    this.invalidate();
  }

  /** フィルタを使い終えたら、紙と同じ大きさの作業用テクスチャを返す */
  releaseFilterSteps(): void {
    for (const texture of this.filterSteps) texture.destroy();
    this.filterSteps = [];
  }

  /** 選択範囲の中(選んでいなければ全体)を 1 色で塗る。color が null なら消す。lock なら透明な所には塗らない */
  fillSelected(surface: Surface, color: Color | null, lock = false): Snapshot {
    const { device, paper } = this;
    const bounds = this.selection?.bounds ?? this.whole;
    surface.revision++;
    device.queue.writeBuffer(this.jobBuffer, 0, new Float32Array([...(color ?? [0, 0, 0]), 1]));
    const encoder = device.createCommandEncoder();
    const snapshot = paper.tiles.capture(encoder, surface.texture, paper.tiles.touching(bounds));
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: surface.view, loadOp: 'load', storeOp: 'store' }],
    });
    pass.setPipeline(!color ? this.flatErasePipeline : lock ? this.flatLockedPipeline : this.flatInkPipeline);
    pass.setBindGroup(0, device.createBindGroup({
      layout: this.flatLayout,
      entries: [
        { binding: 0, resource: { buffer: this.jobBuffer } },
        { binding: 1, resource: paper.selectionView },
      ],
    }));
    scissor(pass, bounds);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    this.dirty = union(this.dirty, bounds);
    return snapshot;
  }

  /** before から変わった画素をレイヤーに書き込む。bounds は変わりうる範囲。何も変わらなければ null */
  writeChanges(surface: Surface, before: Pixels, after: Pixels, bounds: Bounds): Snapshot | null {
    const { tiles } = this.paper;
    const { width } = after;
    const old = new Uint32Array(before.data.buffer);
    const next = new Uint32Array(after.data.buffer);
    const changed = [...tiles.touching(bounds)].filter((index) => {
      const { left, top, right, bottom } = tiles.boundsOf(index);
      for (let y = top; y < bottom; y++) {
        for (let i = y * width + left, end = y * width + right; i < end; i++) if (old[i] !== next[i]) return true;
      }
      return false;
    });
    if (changed.length === 0) return null;
    surface.revision++;

    const encoder = this.device.createCommandEncoder();
    const snapshot = tiles.capture(encoder, surface.texture, changed);
    this.device.queue.submit([encoder.finish()]);
    for (const index of changed) {
      const { left, top, right, bottom } = tiles.boundsOf(index);
      const data = new Uint32Array((right - left) * (bottom - top));
      for (let y = top; y < bottom; y++) {
        data.set(next.subarray(y * width + left, y * width + right), (y - top) * (right - left));
      }
      this.device.queue.writeTexture(
        { texture: surface.texture, origin: [left, top] },
        data,
        { bytesPerRow: (right - left) * 4 },
        [right - left, bottom - top],
      );
      this.dirty = union(this.dirty, { left, top, right, bottom });
    }
    return snapshot;
  }

  /** レイヤーとスナップショットの中身を入れ替える。undo と redo の両方に使う */
  swap(surface: Surface, snapshot: Snapshot): void {
    const { tiles } = this.paper;
    surface.revision++;
    for (const index of snapshot.tiles.keys()) this.dirty = union(this.dirty, tiles.boundsOf(index));
    tiles.swap(surface.texture, snapshot);
  }

  release(snapshot: Snapshot): void {
    this.paper.tiles.release(snapshot);
  }

  /** 変わった範囲だけ合成し直して、画面に出す */
  present(picture: PictureInput, view: View): void {
    const { axisX, axisY, origin } = view.inverse();
    const back = invert(this.selectionTransform);
    const select = this.style?.select;
    const { x, y, width, height } = this.newPaper ?? { x: 0, y: 0, width: 0, height: 0 };
    this.device.queue.writeBuffer(this.viewBuffer, 0, new Float32Array([
      axisX.x, axisX.y, axisY.x, axisY.y, origin.x, origin.y, view.zoom, picture.paper ? 1 : 0,
      back.a, back.b, back.c, back.d, back.e, back.f, this.selection ? 1 : 0, select === 'add' ? 1 : select ? 2 : 0,
      x, y, x + width, y + height,
      this.outside, this.veil ? 1 : 0, 0, 0,
    ]));
    const encoder = this.device.createCommandEncoder();
    this.compose(encoder, picture);
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: this.context.getCurrentTexture().createView(),
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    pass.setPipeline(this.displayPipeline);
    pass.setBindGroup(0, this.paper.displayBind);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  /** 全レイヤーの合成結果を、呼んだ時点の状態で読み出す */
  async readPicture(picture: PictureInput): Promise<Pixels> {
    const encoder = this.device.createCommandEncoder();
    this.compose(encoder, picture);
    return this.readTexture(encoder, this.paper.picture);
  }

  /** 全レイヤーの合成結果のうち 1 画素だけを読み出す */
  async readPoint(picture: PictureInput, x: number, y: number): Promise<Pixels> {
    const encoder = this.device.createCommandEncoder();
    this.compose(encoder, picture);
    return this.readTexture(encoder, this.paper.picture, { x, y, width: 1, height: 1 });
  }

  /** レイヤーの画素を、呼んだ時点の状態で読み出す。gentle なら、描く手を止めないよう少しずつ写す */
  async readSurface(surface: Surface, gentle = false): Promise<Pixels> {
    return this.readTexture(this.device.createCommandEncoder(), surface.texture, undefined, gentle);
  }

  /** レイヤーを scale 分の 1 に縮めて、呼んだ時点の状態で読み出す */
  async readShrunk(surface: Surface, scale: number): Promise<Pixels> {
    return this.shrink(this.device.createCommandEncoder(), surface.view, scale);
  }

  /** 全レイヤーの合成結果を scale 分の 1 に縮めて、呼んだ時点の状態で読み出す */
  async readShrunkPicture(picture: PictureInput, scale: number): Promise<Pixels> {
    const encoder = this.device.createCommandEncoder();
    this.compose(encoder, picture);
    return this.shrink(encoder, this.paper.pictureView, scale);
  }

  /** area だけを縮めて読み出す。最初の await までに送信を終える */
  private async shrink(encoder: GPUCommandEncoder, source: GPUTextureView, scale: number, area = this.whole): Promise<Pixels> {
    const { device } = this;
    const { left, top, right, bottom } = area;
    const texture = device.createTexture({
      size: [Math.ceil((right - left) / scale), Math.ceil((bottom - top) / scale)],
      format: LAYER_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    device.queue.writeBuffer(this.jobBuffer, 0, new Float32Array([scale, left, top, 0]));
    this.drawOnce(encoder, this.shrinkPipeline, texture.createView(), [{ buffer: this.jobBuffer }, source]);
    const pixels = await this.readTexture(encoder, texture);
    texture.destroy();
    return pixels;
  }

  /** encoder に積んだ処理に続けて読み出す。最初の await までに送信を終える */
  private async readTexture(
    encoder: GPUCommandEncoder,
    texture: GPUTexture,
    { x, y, width, height } = { x: 0, y: 0, width: texture.width, height: texture.height },
    gentle = false,
  ): Promise<Pixels> {
    const stride = Math.ceil((width * 4) / 256) * 256;
    const buffer = this.device.createBuffer({
      size: stride * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    encoder.copyTextureToBuffer({ texture, origin: [x, y] }, { buffer, bytesPerRow: stride }, [width, height]);
    this.device.queue.submit([encoder.finish()]);

    await buffer.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(buffer.getMappedRange());
    const data = new Uint8Array(width * height * 4);
    let began = performance.now();
    for (let row = 0; row < height; row++) {
      if (gentle && performance.now() - began > SLICE) {
        await new Promise((resolve) => setTimeout(resolve));
        began = performance.now();
      }
      data.set(mapped.subarray(row * stride, row * stride + width * 4), row * width * 4);
    }
    buffer.destroy();
    return { width, height, data };
  }

  private get paper(): Workspace {
    if (!this.workspace) throw new Error('setPaper が呼ばれていません');
    return this.workspace;
  }

  private get whole(): Bounds {
    return { left: 0, top: 0, right: this.paper.width, bottom: this.paper.height };
  }

  private uploadSelection(selection: Selection | null): void {
    this.selection = selection;
    this.writeMask(this.paper.selection, selection);
  }

  private writeMask(texture: GPUTexture, selection: Selection | null): void {
    if (selection) {
      const { width, height, mask } = selection;
      this.device.queue.writeTexture({ texture }, mask, { bytesPerRow: width }, [width, height]);
      return;
    }
    const encoder = this.device.createCommandEncoder();
    encoder.beginRenderPass({
      colorAttachments: [{ view: texture.createView(), loadOp: 'clear', clearValue: [1, 0, 0, 0], storeOp: 'store' }],
    }).end();
    this.device.queue.submit([encoder.finish()]);
  }

  private cut(
    source: Surface,
    target: Surface,
    mask: GPUTextureView,
    matrix: Affine,
    keep: boolean,
    area = this.whole,
    rough = false,
  ): void {
    const { a, b, c, d, e, f } = invert(matrix);
    this.device.queue.writeBuffer(this.jobBuffer, 0, new Float32Array([
      a, b, c, d, e, f, keep ? 1 : 0, isShift(matrix) ? 1 : rough ? 2 : 0,
    ]));
    const encoder = this.device.createCommandEncoder();
    this.drawOnce(encoder, this.cutPipeline, target.view, [{ buffer: this.jobBuffer }, source.view, mask], area);
    this.device.queue.submit([encoder.finish()]);
  }

  /** target 全体か area の中を 1 回で描く。resources は binding の番号順 */
  private drawOnce(
    encoder: GPUCommandEncoder,
    pipeline: GPURenderPipeline,
    target: GPUTextureView,
    resources: GPUBindingResource[],
    area?: Bounds,
  ): void {
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: target, loadOp: area ? 'load' : 'clear', storeOp: 'store' }],
    });
    if (area) scissor(pass, area);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: resources.map((resource, binding) => ({ binding, resource })),
    }));
    pass.draw(3);
    pass.end();
  }

  private createUniform(size: number): GPUBuffer {
    return this.device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  private compose(encoder: GPUCommandEncoder, picture: PictureInput): void {
    if (!this.dirty) return;
    // 選択ペンの線は、選んでいるレイヤーに描いているように見せない
    const input = this.style?.select ? { ...picture, active: null, editMask: false } : picture;
    this.compositor.compose(encoder, { texture: this.paper.picture, view: this.paper.pictureView }, input, this.dirty);
    this.dirty = null;
  }

  /** ストロークの作業領域を空にし、触れていた範囲を合成し直させる */
  private endStroke(encoder: GPUCommandEncoder): void {
    this.clear(encoder, this.paper.strokeView);
    this.clear(encoder, this.paper.tailView);
    this.dirty = union(this.dirty, union(this.strokeBounds, this.tailBounds));
    this.touched.clear();
    this.strokeBounds = null;
    this.tailBounds = null;
  }

  private addToStroke(marks: Marks): void {
    this.committed.write(marks);
    this.markTouched(marks);
    const bounds = this.boundsOf(marks);
    this.strokeBounds = union(this.strokeBounds, bounds);
    this.dirty = union(this.dirty, bounds);
  }

  private markTouched(marks: Marks): void {
    for (let i = 0; i < marks.count; i++) {
      const bounds = this.boundsOf(marks, i, i + 1);
      if (bounds) for (const index of this.paper.tiles.touching(bounds)) this.touched.add(index);
    }
  }

  /** 印が触れうる画素の範囲。紙の外なら null */
  private boundsOf({ data, count }: Marks, from = 0, to = count): Bounds | null {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (let i = from; i < to; i++) {
      // 先頭に [x, y, 半径, 道のり] が 2 組並ぶ
      for (let j = i * FLOATS_PER_MARK, end = j + 8; j < end; j += 4) {
        // シェーダーが塗りうる、傾いた四角形の角まで含める
        const pad = (Math.max(data[j + 2], 0.5) + 1) * Math.SQRT2;
        left = Math.min(left, data[j] - pad);
        top = Math.min(top, data[j + 1] - pad);
        right = Math.max(right, data[j] + pad);
        bottom = Math.max(bottom, data[j + 1] + pad);
      }
    }
    return clip({ left, top, right, bottom }, this.paper.width, this.paper.height);
  }

  private drawMarks(
    encoder: GPUCommandEncoder,
    marks: MarkBuffer,
    view: GPUTextureView,
    loadOp: GPULoadOp,
  ): void {
    if (marks.count === 0 && loadOp === 'load') return;
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp, storeOp: 'store' }] });
    if (this.style) {
      pass.setPipeline(this.style.program.pipeline);
      pass.setBindGroup(0, this.style.program.bind);
      marks.draw(pass);
    }
    pass.end();
  }

  private clear(encoder: GPUCommandEncoder, view: GPUTextureView): void {
    encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] }).end();
  }
}
