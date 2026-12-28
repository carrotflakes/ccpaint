import { crc32 } from './crc32';
import { concat, pipe, type Bytes } from './png';

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const UTF8 = 0x0800;

/** 検査値を計算し終えた中身。Blob にしておくと、まとめるときに写さずに済む */
export interface Packed {
  data: Blob;
  crc: number;
}

export interface ZipEntry extends Packed {
  name: string;
}

export function pack(data: Bytes): Packed {
  return { data: new Blob([data]), crc: crc32(data) };
}

/** 中身の PNG は圧縮済みなので、無圧縮でまとめる */
export function writeZip(entries: readonly ZipEntry[]): Blob {
  const parts: BlobPart[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const { name, data, crc } of entries) {
    const encoded: Bytes = new TextEncoder().encode(name);
    // ローカルヘッダーと目次に共通する、必要バージョンから追加領域の長さまでの 26 バイト
    const common = new DataView(new ArrayBuffer(26));
    common.setUint16(0, 20, true);
    common.setUint16(2, UTF8, true);
    common.setUint16(8, 0x21, true); // 日付は 1980-01-01 に固定
    common.setUint32(10, crc, true);
    common.setUint32(14, data.size, true);
    common.setUint32(18, data.size, true);
    common.setUint16(22, encoded.length, true);
    const shared = new Uint8Array(common.buffer);

    parts.push(uint32(LOCAL), shared, encoded, data);
    const tail = new DataView(new ArrayBuffer(14));
    tail.setUint32(10, offset, true);
    directory.push(uint32(CENTRAL), new Uint8Array([20, 0]), shared, new Uint8Array(tail.buffer), encoded);
    offset += 30 + encoded.length + data.size;
  }
  const index = concat(directory);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, END, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, index.length, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, index, end.buffer]);
}

/** 名前から中身を取り出す関数を返す。無ければ null */
export function readZip(file: Bytes): (name: string) => Promise<Bytes | null> {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let end = file.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== END) end--;
  if (end < 0) throw new Error('ZIP 形式のファイルではありません');

  const entries = new Map<string, { method: number; size: number; offset: number }>();
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    if (view.getUint32(at, true) !== CENTRAL) throw new Error('ZIP の目次が壊れています');
    const nameLength = view.getUint16(at + 28, true);
    entries.set(new TextDecoder().decode(file.subarray(at + 46, at + 46 + nameLength)), {
      method: view.getUint16(at + 10, true),
      size: view.getUint32(at + 20, true),
      offset: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }

  return async (name) => {
    const entry = entries.get(name);
    if (!entry) return null;
    const { method, size, offset } = entry;
    const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    const data = file.slice(start, start + size);
    if (method === 0) return data;
    if (method === 8) return pipe(data, new DecompressionStream('deflate-raw'));
    throw new Error(`対応していない圧縮方式です(${method})`);
  };
}

function uint32(value: number): Bytes {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
}
