/**
 * OpenRaster(.ora)の読み書き。レイヤーごとの PNG と構成を記した XML を ZIP にまとめた形式で、
 * Krita や GIMP でも開ける。https://www.openraster.org/
 */
import { BLEND_MODES, blendFromOp } from '../blend';
import type { Structure } from '../document';
import { createLayer, newId, surfacesOf, walk, type LayerNode, type LayerNodes } from '../layer-tree';
import type { Pixels, Renderer, Surface } from '../renderer';
import type { ParamValues } from '../settings';
import { toStraight, trim } from './pixels';
import { encodePng, type Bytes } from './png';
import { readZip, writeZip } from './zip';

/** 用紙を表すレイヤーの印。他のソフトでは無視され、ただの白いレイヤーに見える */
const PAPER_ATTRIBUTE = 'ccpaint-paper';

/**
 * OpenRaster に決まりのないものは、独自の属性で記す。ほかのソフトでは無視され、
 * クリッピングとマスクは外れて見え、調整レイヤーは空のレイヤーに見える。
 */
const CLIP = 'ccpaint-clip';
const LOCK = 'ccpaint-lock';
const MASK = 'ccpaint-mask';
const FILTER = 'ccpaint-filter';
const PARAMS = 'ccpaint-params';

const EMPTY = 'data/empty.png';

/** pixels には、structure が使うすべての画素を入れておく */
export async function writeOra(
  structure: Structure,
  picture: Pixels,
  pixels: ReadonlyMap<Surface, Pixels>,
): Promise<Bytes> {
  const { width, height } = picture;
  const saved = new Map(await Promise.all([...surfacesOf(structure.layers)].map(async (surface, i) => {
    const trimmed = trim(pixels.get(surface)!);
    const { width: w, height: h } = trimmed.pixels;
    const data = await encodePng(w, h, toStraight(trimmed.pixels, false));
    return [surface, { name: `data/layer${i}.png`, data, x: trimmed.x, y: trimmed.y }] as const;
  })));
  const white = new Uint8Array(width * height * 4).fill(255);
  const merged = toStraight(picture, structure.paper);

  // XML は上のレイヤーが先
  const lines = (nodes: LayerNodes): string[] => nodes.toReversed().flatMap((node) => {
    const attributes = {
      name: node.name,
      opacity: node.opacity,
      visibility: node.visible ? 'visible' : 'hidden',
      'composite-op': BLEND_MODES[node.mode === 'through' ? 'normal' : node.mode].op,
      ...(node.id === structure.active ? { selected: 'true' } : {}),
      ...(node.clip ? { [CLIP]: 'true' } : {}),
      ...(node.mask ? maskAttributes(saved.get(node.mask)!) : {}),
    };
    if (node.kind === 'group') {
      const isolation = node.mode === 'through' ? 'auto' : 'isolate';
      return [`<stack ${list({ ...attributes, isolation })}>`, ...lines(node.children).map((l) => `  ${l}`), '</stack>'];
    }
    if (node.kind === 'adjust') {
      return [`<layer ${list({ ...attributes, src: EMPTY, x: 0, y: 0, [FILTER]: node.filter, [PARAMS]: JSON.stringify(node.params) })}/>`];
    }
    const { name: src, x, y } = saved.get(node.surface)!;
    return [`<layer ${list({ ...attributes, src, x, y, ...(node.locked ? { [LOCK]: 'true' } : {}) })}/>`];
  });
  const paper = `<layer ${list({
    name: '用紙',
    src: 'data/paper.png',
    x: 0,
    y: 0,
    opacity: 1,
    visibility: structure.paper ? 'visible' : 'hidden',
    'composite-op': 'svg:src-over',
    [PAPER_ATTRIBUTE]: 'true',
  })}/>`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<image version="0.0.3" w="${width}" h="${height}">
  <stack>
    ${[...lines(structure.layers), paper].join('\n    ')}
  </stack>
</image>
`;
  const adjusted = [...walk(structure.layers)].some((n) => n.kind === 'adjust');

  const text = (s: string) => new TextEncoder().encode(s);
  return writeZip([
    { name: 'mimetype', data: text('image/openraster') }, // 先頭に置く決まり
    { name: 'stack.xml', data: text(xml) },
    ...saved.values(),
    ...(adjusted ? [{ name: EMPTY, data: await encodePng(1, 1, new Uint8Array(4)) }] : []),
    { name: 'data/paper.png', data: await encodePng(width, height, white) },
    { name: 'mergedimage.png', data: await encodePng(width, height, merged) },
    { name: 'Thumbnails/thumbnail.png', data: await thumbnail(width, height, merged) },
  ]);
}

export interface LoadedOra {
  width: number;
  height: number;
  /** setPaper 済みの renderer にレイヤーを作る */
  build(renderer: Renderer): Structure;
  /** 見た目を再現できなかった点 */
  warnings: string[];
}

export async function readOra(file: Bytes): Promise<LoadedOra> {
  const read = readZip(file);
  const xml = await read('stack.xml');
  if (!xml) throw new Error('OpenRaster 形式のファイルではありません');
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(xml), 'text/xml');
  const image = doc.querySelector('image');
  const width = Number(image?.getAttribute('w'));
  const height = Number(image?.getAttribute('h'));
  const root = image?.querySelector(':scope > stack');
  if (!root || !(width > 0 && height > 0)) throw new Error('stack.xml の内容が壊れています');

  const warnings = new Set<string>();
  let paper = true;
  let count = 0;
  let selected: LayerNode | null = null;

  const readImage = async (src: string | null, owner: string): Promise<ImageBitmap> => {
    const png = await read(src ?? '');
    if (!png) throw new Error(`レイヤー「${owner}」の画像がありません`);
    // 色を変えず、アルファも乗算しない。乗算は GPU へ送るときに 1 度だけ行う
    return createImageBitmap(new Blob([png], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  };

  /** 画像を読み終えた、レイヤーを作る手順 */
  type Builder = (renderer: Renderer) => LayerNode;
  const visit = async (stack: Element, x0: number, y0: number): Promise<Builder[]> => {
    const builders: Builder[] = [];
    for (const node of stack.children) {
      if (node.tagName !== 'stack' && node.tagName !== 'layer') continue;
      const visible = node.getAttribute('visibility') !== 'hidden';
      if (node.hasAttribute(PAPER_ATTRIBUTE)) {
        paper = visible;
        continue;
      }
      const x = x0 + Number(node.getAttribute('x') ?? 0);
      const y = y0 + Number(node.getAttribute('y') ?? 0);
      const op = node.getAttribute('composite-op') ?? BLEND_MODES.normal.op;
      const mode = blendFromOp(op) ?? 'normal';
      if (!blendFromOp(op)) warnings.add(`対応していない合成モード(${op})`);
      const name = node.getAttribute('name') || `${node.tagName === 'stack' ? 'グループ' : 'レイヤー'} ${++count}`;
      const mask = node.hasAttribute(MASK) ? await readImage(node.getAttribute(MASK), name) : null;
      const place = (renderer: Renderer, bitmap: ImageBitmap, left: number, top: number): Surface => {
        const surface = renderer.createSurface();
        renderer.writeImage(surface, bitmap, Math.round(left), Math.round(top));
        bitmap.close();
        return surface;
      };
      const common = (renderer: Renderer) => ({
        id: newId(),
        name,
        opacity: Math.min(1, Math.max(0, Number(node.getAttribute('opacity') ?? 1))),
        visible,
        mode,
        clip: node.getAttribute(CLIP) === 'true',
        mask: mask && place(renderer, mask, Number(node.getAttribute(`${MASK}-x`)), Number(node.getAttribute(`${MASK}-y`))),
      });
      const add = (build: Builder) => builders.unshift((renderer) => {
        const built = build(renderer);
        if (node.getAttribute('selected') === 'true') selected = built;
        return built;
      });

      const filter = node.getAttribute(FILTER);
      if (node.tagName === 'stack') {
        const children = await visit(node, x, y);
        const through = node.getAttribute('isolation') === 'auto' && mode === 'normal';
        add((renderer) => ({
          ...common(renderer), kind: 'group', children: children.map((c) => c(renderer)), mode: through ? 'through' : mode,
        }));
      } else if (filter) {
        const params = parseParams(node.getAttribute(PARAMS));
        add((renderer) => ({ ...common(renderer), kind: 'adjust', filter, params }));
      } else {
        const bitmap = await readImage(node.getAttribute('src'), name);
        const locked = node.getAttribute(LOCK) === 'true';
        add((renderer) => ({ ...common(renderer), kind: 'layer', surface: place(renderer, bitmap, x, y), locked }));
      }
    }
    return builders;
  };
  const builders = await visit(root, 0, 0);

  return {
    width,
    height,
    warnings: [...warnings],
    build(renderer) {
      const layers = builders.map((build) => build(renderer));
      if (layers.length === 0) layers.push(createLayer(renderer.createSurface(), 'レイヤー 1'));
      return { layers, active: (selected ?? layers[layers.length - 1]).id, editMask: false, paper, selection: null };
    },
  };
}

function parseParams(json: string | null): ParamValues {
  const values: unknown = JSON.parse(json ?? '{}');
  return Object.fromEntries(Object.entries(values ?? {}).filter(([, v]) => ['number', 'boolean', 'string'].includes(typeof v)));
}

async function thumbnail(width: number, height: number, rgba: Uint8Array<ArrayBuffer>): Promise<Bytes> {
  const scale = Math.min(1, 256 / Math.max(width, height));
  const image = new ImageData(new Uint8ClampedArray(rgba.buffer), width, height);
  const bitmap = await createImageBitmap(image, {
    resizeWidth: Math.max(1, Math.round(width * scale)),
    resizeHeight: Math.max(1, Math.round(height * scale)),
    resizeQuality: 'high',
  });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
}

function maskAttributes({ name, x, y }: { name: string; x: number; y: number }): Record<string, string | number> {
  return { [MASK]: name, [`${MASK}-x`]: x, [`${MASK}-y`]: y };
}

function list(attributes: Record<string, string | number>): string {
  const escape = (s: string) => s
    // XML に書けない制御文字は捨てる
    .replace(/[\u0000-\u001f\ufffe\uffff]/g, '')
    .replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return Object.entries(attributes).map(([k, v]) => `${k}="${escape(String(v))}"`).join(' ');
}
