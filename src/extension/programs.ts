import helpersCode from '../shaders/helpers.wgsl?raw';
import markCode from '../shaders/mark.wgsl?raw';
import filterCode from '../shaders/filter.wgsl?raw';
import type { Brush, Filter, Params, Values } from './api';
import { FLOATS_PER_MARK } from './marks';

/** 描画中のストロークの色。塗り重ねで薄い色が切り捨てられないよう、16bit で持つ */
export const STROKE_FORMAT: GPUTextureFormat = 'rgba16float';
export const LAYER_FORMAT: GPUTextureFormat = 'rgba8unorm';

const DEFAULT_SHADE = `fn shade(m: Mark) -> vec4f {
  return vec4f(m.color, m.coverage * m.opacity);
}`;

export interface BrushProgram {
  pipeline: GPURenderPipeline;
  bind: GPUBindGroup;
  uniform: GPUBuffer;
}

export interface FilterProgram {
  passes: number;
  layout: GPUBindGroupLayout;
  uniform: GPUBuffer;
  /** 最後の回はレイヤーに、途中の回は精度の高い作業用テクスチャに書く */
  final: GPURenderPipeline;
  middle: GPURenderPipeline;
}

/** 拡張の WGSL が間違っているとき。行番号は拡張に書かれた WGSL の中で数える */
export class ShaderError extends Error {}

const FRAGMENT = 2; // GPUShaderStage.FRAGMENT
const VERTEX = 1;

/** paper は紙の大きさを入れたユニフォームバッファ */
export async function compileBrush(device: GPUDevice, paper: GPUBuffer, brush: Brush): Promise<BrushProgram> {
  const params = brush.params ?? {};
  const module = await compile(device, [paramsCode(params), helpersCode, markCode], brush.shader ?? DEFAULT_SHADE, 'fn shade(m: Mark) -> vec4f');
  const layout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: VERTEX, buffer: {} },
      { binding: 1, visibility: FRAGMENT, buffer: {} },
    ],
  });
  const blend: GPUBlendComponent = brush.blend === 'build'
    ? { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
    : { operation: 'max', srcFactor: 'one', dstFactor: 'one' };
  const pipeline = await createPipeline(device, {
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: {
      module,
      entryPoint: 'mark_vs',
      buffers: [{
        arrayStride: FLOATS_PER_MARK * 4,
        stepMode: 'instance',
        attributes: [
          ...[0, 1, 2, 3, 4].map((i): GPUVertexAttribute => (
            { shaderLocation: i, offset: i * 16, format: 'float32x4' }
          )),
          { shaderLocation: 5, offset: 80, format: 'float32x2' },
        ],
      }],
    },
    fragment: {
      module,
      entryPoint: 'mark_fs',
      targets: [{ format: STROKE_FORMAT, blend: { color: blend, alpha: blend } }],
    },
    primitive: { topology: 'triangle-strip' },
  });
  return { pipeline, ...bindBrush(device, pipeline, paper, params) };
}

/** 設定項目を入れるバッファと、それをシェーダーに渡す組を作る */
export function bindBrush(
  device: GPUDevice,
  pipeline: GPURenderPipeline,
  paper: GPUBuffer,
  params: Params,
): Pick<BrushProgram, 'bind' | 'uniform'> {
  const uniform = createParamsBuffer(device, params);
  const bind = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: paper } },
      { binding: 1, resource: { buffer: uniform } },
    ],
  });
  return { bind, uniform };
}

export async function compileFilter(device: GPUDevice, filter: Filter): Promise<FilterProgram> {
  const params = filter.params ?? {};
  const module = await compile(device, [paramsCode(params), helpersCode, filterCode], filter.shader, 'fn render(p: vec2f) -> vec4f');
  const layout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: FRAGMENT, buffer: {} },
      { binding: 1, visibility: FRAGMENT, buffer: {} },
      { binding: 2, visibility: FRAGMENT, texture: {} },
      { binding: 3, visibility: FRAGMENT, texture: {} },
      { binding: 4, visibility: FRAGMENT, sampler: {} },
      { binding: 5, visibility: FRAGMENT, texture: {} },
    ],
  });
  const create = (format: GPUTextureFormat) => createPipeline(device, {
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module, entryPoint: 'filter_vs' },
    fragment: { module, entryPoint: 'filter_fs', targets: [{ format }] },
  });
  const [final, middle] = await Promise.all([create(LAYER_FORMAT), create(STROKE_FORMAT)]);
  return { passes: filter.passes ?? 1, layout, uniform: createParamsBuffer(device, params), final, middle };
}

/** 色は vec4f の境目に揃える決まりがあるので、先に並べる */
function sortedKeys(params: Params): { colors: string[]; numbers: string[] } {
  const keys = Object.keys(params);
  const isColor = (key: string) => params[key].type === 'color';
  return { colors: keys.filter(isColor), numbers: keys.filter((key) => !isColor(key)) };
}

/** シェーダーの Params と同じ並びの数値 */
export function paramNumbers(params: Params, values: Values<Params>): number[] {
  const { colors, numbers } = sortedKeys(params);
  return [
    ...colors.flatMap((key) => [1, 3, 5].map((i) => Number.parseInt(String(values[key]).slice(i, i + 2), 16) / 255).concat(1)),
    ...numbers.map((key) => Number(values[key])),
  ];
}

export function writeParams(device: GPUDevice, program: { uniform: GPUBuffer }, params: Params, values: Values<Params>): void {
  const numbers = paramNumbers(params, values);
  if (numbers.length > 0) device.queue.writeBuffer(program.uniform, 0, new Float32Array(numbers));
}

/** 設定項目を、シェーダーから params.名前 で読めるようにする */
function paramsCode(params: Params): string {
  const { colors, numbers } = sortedKeys(params);
  const fields = [...colors.map((key) => `  ${key}: vec4f,`), ...numbers.map((key) => `  ${key}: f32,`)];
  if (fields.length === 0) fields.push('  unused_: f32,');
  return `struct Params {\n${fields.join('\n')}\n}\n@group(0) @binding(1) var<uniform> params: Params;`;
}

function createParamsBuffer(device: GPUDevice, params: Params): GPUBuffer {
  const { colors, numbers } = sortedKeys(params);
  return device.createBuffer({
    size: Math.max(16, colors.length * 16 + Math.ceil(numbers.length / 4) * 16),
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
}

async function compile(device: GPUDevice, base: string[], code: string, signature: string): Promise<GPUShaderModule> {
  const before = base.join('\n') + '\n';
  const offset = before.split('\n').length - 1;
  // 拡張の間違いで、アプリ全体のエラー通知を鳴らさない
  device.pushErrorScope('validation');
  const module = device.createShaderModule({ code: before + code });
  void device.popErrorScope();
  const { messages } = await module.getCompilationInfo();
  const errors = messages.filter((m) => m.type === 'error');
  if (errors.length === 0) return module;

  const lines = code.split('\n');
  const text = errors.slice(0, 3).map(({ lineNum, message }) => {
    const line = lineNum - offset;
    // 土台側で起きるのは、決まった名前の関数がないか、引数や戻り値の型が違うとき
    if (line < 1 || line > lines.length) return `「${signature} { … }」の形の関数が必要です(${message})`;
    return `WGSL の ${line} 行目「${lines[line - 1].trim()}」: ${message}`;
  });
  throw new ShaderError(text.join('\n'));
}

async function createPipeline(device: GPUDevice, descriptor: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> {
  try {
    return await device.createRenderPipelineAsync(descriptor);
  } catch (error) {
    throw new ShaderError(error instanceof Error ? error.message : String(error));
  }
}
