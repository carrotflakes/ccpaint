import { blendIndex, type BlendMode } from './blend';
import type { Bounds } from './bounds';
import { LAYER_FORMAT, type FilterProgram } from './extension/programs';
import { chainsOf, walk, type Adjustment, type LayerNode, type LayerNodes, type NodeId } from './layer-tree';
import type { Surface } from './renderer';
import fullscreenCode from './shaders/fullscreen.wgsl?raw';
import layerCode from './shaders/layer.wgsl?raw';

/** 1 枚の絵として見せるのに必要な情報 */
export interface PictureInput {
  layers: LayerNodes;
  /** 描いている途中のストロークを受け取るレイヤー */
  active: NodeId | null;
  /** ストロークを、レイヤーではなくマスクで受け取るか */
  editMask: boolean;
  /** 白い用紙を敷くか */
  paper: boolean;
}

/** シェーダーから 1 枚の絵として読めるテクスチャ */
export interface Image {
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  readonly bind: GPUBindGroup;
}

/** 作業領域のうち、合成に使うもの */
export interface CompositorInput {
  width: number;
  height: number;
  stroke: GPUTextureView;
  tail: GPUTextureView;
  selection: GPUTextureView;
}

/** 調整レイヤーに使うフィルタと、設定項目の値を並べたもの */
export interface AdjustmentProgram {
  program: FilterProgram;
  params: number[];
}

/** ユニフォームバッファの中で、1 組の値を置く間隔 */
const SLOT = 256;
const SLOT_FLOATS = SLOT / 4;
const DRAW_BYTES = 32;

/** 重ねていく先。1 枚目は、前の合成結果を消さずに上書きする */
interface Target {
  image: { texture: GPUTexture; view: GPUTextureView };
  /** まだ何も重ねていない */
  fresh: boolean;
  /** 1 なら白い紙の上に重ねる */
  paper: number;
}

interface DrawOptions {
  opacity?: number;
  mode?: BlendMode;
  mask?: Surface | null;
  live?: 0 | 1 | 2;
  atop?: boolean;
  solid?: boolean;
}

/** レイヤーの木を 1 枚の絵に重ねる。どの計算も画素ごとなので、変わった範囲だけをやり直せる */
export class Compositor {
  private readonly imageLayout: GPUBindGroupLayout;
  private readonly sharedLayout: GPUBindGroupLayout;
  private readonly basePipeline: GPURenderPipeline;
  private readonly overPipeline: GPURenderPipeline;
  private readonly atopPipeline: GPURenderPipeline;
  /** 通常以外の合成モード */
  private readonly blendPipeline: GPURenderPipeline;
  private readonly mixPipeline: GPURenderPipeline;
  /** マスクがないときに渡す、使われない絵 */
  private readonly blank: GPUBindGroup;

  private input: CompositorInput | null = null;
  private shared: GPUBindGroup | null = null;
  /** 使い終わった、紙と同じ大きさの作業用の絵 */
  private spare: Image[] = [];
  private everywhere: GPUTexture | null = null;
  /** 重ねる 1 回ごとの値。送る前に values に溜める */
  private uniforms: GPUBuffer | null = null;
  private values = new Float32Array(0);
  private used = 0;

  // --- 1 回の合成の間だけ使う ---
  private encoder!: GPUCommandEncoder;
  private bounds!: Bounds;
  private picture!: PictureInput;
  private pass: { encoder: GPURenderPassEncoder; target: Target } | null = null;

  constructor(
    private readonly device: GPUDevice,
    private readonly style: GPUBuffer,
    private readonly sampler: GPUSampler,
    /** 使えなくなったフィルタなら undefined。調整なしとして扱う */
    private readonly adjustment: (node: Adjustment) => AdjustmentProgram | undefined,
  ) {
    const texture = (binding: number): GPUBindGroupLayoutEntry =>
      ({ binding, visibility: GPUShaderStage.FRAGMENT, texture: {} });
    this.imageLayout = device.createBindGroupLayout({ entries: [texture(0)] });
    this.sharedLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
        texture(1), texture(2), texture(3),
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: { hasDynamicOffset: true } },
      ],
    });
    const module = device.createShaderModule({ code: fullscreenCode + layerCode });
    const plain = [this.sharedLayout, this.imageLayout, this.imageLayout];
    const pipeline = (entryPoint: string, bindGroupLayouts: GPUBindGroupLayout[], blend?: GPUBlendState) =>
      device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts }),
        vertex: { module },
        fragment: { module, entryPoint, targets: [{ format: LAYER_FORMAT, blend }] },
      });
    this.basePipeline = pipeline('fs_base', plain);
    this.overPipeline = pipeline('fs', plain, over('one'));
    this.atopPipeline = pipeline('fs', plain, ATOP);
    this.blendPipeline = pipeline('fs_blend', [...plain, this.imageLayout]);
    this.mixPipeline = pipeline('fs_mix', [...plain, this.imageLayout]);
    this.blank = this.bindImage(device.createTexture({
      size: [1, 1], format: LAYER_FORMAT, usage: GPUTextureUsage.TEXTURE_BINDING,
    }).createView());
  }

  /** 紙の大きさが変わったときに呼ぶ */
  setPaper(input: CompositorInput): void {
    for (const { texture } of this.spare) texture.destroy();
    this.spare = [];
    this.everywhere?.destroy();
    this.everywhere = null;
    this.input = input;
    this.shared = null;
  }

  createImage(): Image {
    const { width, height } = this.input!;
    const texture = this.device.createTexture({
      size: [width, height],
      format: LAYER_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
        | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
    });
    const view = texture.createView();
    return { texture, view, bind: this.bindImage(view) };
  }

  /** bounds の中だけを合成し直す。target は COPY_SRC でも使えること */
  compose(
    encoder: GPUCommandEncoder,
    image: { texture: GPUTexture; view: GPUTextureView },
    picture: PictureInput,
    bounds: Bounds,
  ): void {
    this.reserve(picture.layers);
    this.encoder = encoder;
    this.picture = picture;
    this.bounds = bounds;
    // 乗算や色の調整は紙の色にも効くので、紙を敷いた上で合成する
    const target: Target = { image, fresh: true, paper: picture.paper && changesPaper(picture.layers) ? 1 : 0 };
    this.stack(picture.layers, target);
    this.settle(target);
    this.finishPass();
    this.device.queue.writeBuffer(this.uniforms!, 0, this.values, 0, this.used * SLOT_FLOATS);
  }

  private stack(nodes: LayerNodes, target: Target): void {
    for (const { base, clips } of chainsOf(nodes)) {
      if (base.visible) this.node(base, clips.filter((n) => n.visible), target, false);
    }
  }

  private node(node: LayerNode, clips: LayerNode[], target: Target, atop: boolean): void {
    if (node.kind === 'adjust') {
      this.adjust(node, target);
      return;
    }
    const edited = node.id === this.picture.active;
    const outer: DrawOptions = {
      opacity: node.opacity,
      mode: node.mode === 'through' ? 'normal' : node.mode,
      mask: node.mask,
      live: edited && this.picture.editMask ? 2 : 0,
      atop,
    };
    const live = edited && !this.picture.editMask ? 1 : 0;
    if (node.kind === 'layer' && clips.length === 0) {
      this.draw(target, node.surface.bind, live ? { ...outer, live } : outer);
      return;
    }
    if (node.kind === 'group' && node.mode === 'through' && clips.length === 0 && !atop) {
      this.through(node.children, target, outer);
      return;
    }
    const image = this.acquire();
    const inner: Target = { image, fresh: true, paper: 0 };
    if (node.kind === 'layer') this.draw(inner, node.surface.bind, { live });
    else this.stack(node.children, inner);
    if (!inner.fresh) {
      for (const clip of clips) this.node(clip, [], inner, true);
      this.draw(target, image.bind, outer);
    }
    this.spare.push(image);
  }

  private through(children: LayerNodes, target: Target, outer: DrawOptions): void {
    if (outer.opacity === 1 && !outer.mask) {
      this.stack(children, target);
      return;
    }
    this.settle(target);
    const before = this.copy(target);
    this.stack(children, target);
    const after = this.copy(target);
    this.run(this.mixPipeline, target, after.bind, outer, before.bind);
    this.spare.push(before, after);
  }

  private adjust(node: Adjustment, target: Target): void {
    const found = this.adjustment(node);
    if (!found || (target.fresh && target.paper === 0)) return;
    this.settle(target);
    const before = this.copy(target);
    const after = this.acquire();
    this.filter(found, before.view, after.view);
    this.draw(target, after.bind, {
      opacity: node.opacity,
      mode: node.mode,
      mask: node.mask,
      live: node.id === this.picture.active && this.picture.editMask ? 2 : 0,
      atop: true,
      solid: true,
    });
    this.spare.push(before, after);
  }

  private filter({ program, params }: AdjustmentProgram, source: GPUTextureView, target: GPUTextureView): void {
    const { width, height } = this.input!;
    this.finishPass();
    const pass = this.encoder.beginRenderPass({ colorAttachments: [{ view: target, loadOp: 'load', storeOp: 'store' }] });
    scissor(pass, this.bounds);
    pass.setPipeline(program.final);
    pass.setBindGroup(0, this.device.createBindGroup({
      layout: program.layout,
      entries: [
        { binding: 0, resource: { buffer: this.uniforms!, offset: this.put([width, height, 0, 1]), size: 16 } },
        { binding: 1, resource: { buffer: this.uniforms!, offset: this.put(params), size: program.uniform.size } },
        { binding: 2, resource: source },
        { binding: 3, resource: source },
        { binding: 4, resource: this.sampler },
        { binding: 5, resource: this.whole() },
      ],
    }));
    pass.draw(3);
    pass.end();
  }

  /** まだ何も重ねていなければ、紙か透明で埋める */
  private settle(target: Target): void {
    if (target.fresh) this.draw(target, this.blank, { opacity: 0 });
  }

  private draw(target: Target, image: GPUBindGroup, options: DrawOptions): void {
    const { mode = 'normal', atop } = options;
    if (target.fresh) {
      target.fresh = false;
      this.run(this.basePipeline, target, image, options);
    } else if (mode === 'normal') {
      this.run(atop ? this.atopPipeline : this.overPipeline, target, image, options);
    } else {
      const backdrop = this.copy(target);
      this.run(this.blendPipeline, target, image, options, backdrop.bind);
      this.spare.push(backdrop);
    }
  }

  private run(
    pipeline: GPURenderPipeline,
    target: Target,
    image: GPUBindGroup,
    { opacity = 1, mode = 'normal', mask, live = 0, atop, solid }: DrawOptions,
    backdrop?: GPUBindGroup,
  ): void {
    if (this.pass?.target !== target) {
      this.finishPass();
      const encoder = this.encoder.beginRenderPass({
        colorAttachments: [{ view: target.image.view, loadOp: 'load', storeOp: 'store' }],
      });
      scissor(encoder, this.bounds);
      this.pass = { encoder, target };
    }
    const pass = this.pass.encoder;
    const offset = this.put([
      opacity, live, blendIndex(mode), target.paper, mask ? 1 : 0, atop ? 1 : 0, solid ? 1 : 0,
    ]);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.shared!, [offset]);
    pass.setBindGroup(1, image);
    pass.setBindGroup(2, mask?.bind ?? this.blank);
    if (backdrop) pass.setBindGroup(3, backdrop);
    pass.draw(3);
  }

  private finishPass(): void {
    this.pass?.encoder.end();
    this.pass = null;
  }

  /** 書き込み先は同時に読めないので、ここまでの結果を写す。使い終えたら spare に戻す */
  private copy(target: Target): Image {
    this.finishPass();
    const image = this.acquire();
    const { left, top, right, bottom } = this.bounds;
    const origin = [left, top];
    this.encoder.copyTextureToTexture(
      { texture: target.image.texture, origin }, { texture: image.texture, origin }, [right - left, bottom - top],
    );
    return image;
  }

  private acquire(): Image {
    return this.spare.pop() ?? this.createImage();
  }

  private bindImage(view: GPUTextureView): GPUBindGroup {
    return this.device.createBindGroup({ layout: this.imageLayout, entries: [{ binding: 0, resource: view }] });
  }

  /** 選択範囲の代わりに渡す、どこでも 1 のマスク。調整レイヤーは選択範囲に左右されない */
  private whole(): GPUTextureView {
    if (!this.everywhere) {
      const { width, height } = this.input!;
      this.everywhere = this.device.createTexture({
        size: [width, height], format: 'r8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      const encoder = this.device.createCommandEncoder();
      encoder.beginRenderPass({
        colorAttachments: [{
          view: this.everywhere.createView(), loadOp: 'clear', clearValue: [1, 0, 0, 0], storeOp: 'store',
        }],
      }).end();
      this.device.queue.submit([encoder.finish()]);
    }
    return this.everywhere.createView();
  }

  /** 値を溜め、バッファの中の位置を返す */
  private put(values: number[]): number {
    this.values.set(values, this.used * SLOT_FLOATS);
    return this.used++ * SLOT;
  }

  /** 記録を始めた後ではバッファを取り替えられないので、先に足りる大きさにする */
  private reserve(nodes: LayerNodes): void {
    this.used = 0;
    // 1 枚につき多くて 4 回(埋める、中身、重ねる、フィルタの値)使う
    const slots = 4 * [...walk(nodes)].length + 2;
    if (this.values.length < slots * SLOT_FLOATS) {
      this.uniforms?.destroy();
      this.values = new Float32Array(slots * 2 * SLOT_FLOATS);
      this.uniforms = this.device.createBuffer({
        size: this.values.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.shared = null;
    }
    const { stroke, tail, selection } = this.input!;
    this.shared ??= this.device.createBindGroup({
      layout: this.sharedLayout,
      entries: [
        { binding: 0, resource: { buffer: this.style } },
        { binding: 1, resource: stroke },
        { binding: 2, resource: tail },
        { binding: 3, resource: selection },
        { binding: 4, resource: { buffer: this.uniforms!, size: DRAW_BYTES } },
      ],
    });
  }
}

/** 下の絵に重ねる。srcFactor が zero なら、重ねる代わりに消す */
export function over(srcFactor: GPUBlendFactor): GPUBlendState {
  const component: GPUBlendComponent = { operation: 'add', srcFactor, dstFactor: 'one-minus-src-alpha' };
  return { color: component, alpha: component };
}

/** 下の絵がある所だけに重ね、下の絵の濃さは変えない */
export const ATOP: GPUBlendState = {
  color: { operation: 'add', srcFactor: 'dst-alpha', dstFactor: 'one-minus-src-alpha' },
  alpha: { operation: 'add', srcFactor: 'zero', dstFactor: 'one' },
};

export function scissor(pass: GPURenderPassEncoder, { left, top, right, bottom }: Bounds): void {
  pass.setScissorRect(left, top, right - left, bottom - top);
}

/** 白い紙があるかどうかで、レイヤーの見え方が変わるか */
function changesPaper(nodes: LayerNodes): boolean {
  return [...walk(nodes)].some((n) => n.visible && (n.kind === 'adjust' || (n.mode !== 'normal' && n.mode !== 'through')));
}
