import { crc32 } from './crc32';

export type Bytes = Uint8Array<ArrayBuffer>;

/**
 * RGBA8(アルファ非乗算)を PNG にする。
 * canvas.toBlob はアルファ乗算を経由して半透明の色がずれうるので使わない。
 */
export async function encodePng(width: number, height: number, rgba: Uint8Array): Promise<Bytes> {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const out = y * (stride + 1);
    const row = y * stride;
    raw[out] = 2; // 1 行上との差分。線画は縦に似た行が続くのでよく縮む
    for (let i = 0; i < stride; i++) {
      raw[out + 1 + i] = rgba[row + i] - (y > 0 ? rgba[row - stride + i] : 0);
    }
  }

  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8); // 8bit RGBA
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ...chunk('IHDR', header),
    ...chunk('IDAT', await pipe(raw, new CompressionStream('deflate'))),
    ...chunk('IEND', new Uint8Array()),
  ]);
}

export async function pipe(data: Bytes, transform: GenericTransformStream): Promise<Bytes> {
  const stream = new Blob([data]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function concat(parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function chunk(type: string, data: Bytes): Uint8Array[] {
  const name = new TextEncoder().encode(type);
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, data.length);
  const crc = new Uint8Array(4);
  new DataView(crc.buffer).setUint32(0, crc32(name, data));
  return [length, name, data, crc];
}
