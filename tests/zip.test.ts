import { describe, expect, it } from 'vitest';
import { crc32 } from '../src/file/crc32';
import { encodePng, pipe } from '../src/file/png';
import { readZip, writeZip } from '../src/file/zip';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('ファイル形式', () => {
  it('CRC32 が規格の検査値と一致する', () => {
    expect(crc32(bytes('123456789'))).toBe(0xcbf43926);
    expect(crc32(bytes('1234'), bytes('56789'))).toBe(0xcbf43926);
  });

  it('ZIP に書いたものを読み戻せる', async () => {
    const read = readZip(writeZip([
      { name: 'mimetype', data: bytes('image/openraster') },
      { name: 'data/線画.png', data: new Uint8Array([1, 2, 3]) },
      { name: 'empty', data: new Uint8Array() },
    ]));
    expect(new TextDecoder().decode((await read('mimetype'))!)).toBe('image/openraster');
    expect([...(await read('data/線画.png'))!]).toEqual([1, 2, 3]);
    expect(await read('empty')).toHaveLength(0);
    expect(await read('無い')).toBeNull();
  });

  it('他のソフトが圧縮した ZIP も読める', async () => {
    const text = 'レイヤー'.repeat(100);
    const packed = await pipe(bytes(text), new CompressionStream('deflate-raw'));
    const file = writeZip([{ name: 'stack.xml', data: packed }]);
    // 圧縮方式を deflate に書き換える(目次側の値を読む)
    const at = file.length - 22 - (46 + 'stack.xml'.length);
    new DataView(file.buffer).setUint16(at + 10, 8, true);
    expect(new TextDecoder().decode((await readZip(file)('stack.xml'))!)).toBe(text);
  });

  it('ZIP でないファイルを断る', () => {
    expect(() => readZip(bytes('PNG ではない何か'))).toThrow('ZIP');
  });

  it('PNG の画素が元と一致する', async () => {
    const rgba = Uint8Array.from({ length: 3 * 4 * 4 }, (_, i) => (i * 37) & 255);
    const png = await encodePng(3, 4, rgba);
    const size = new DataView(png.buffer).getUint32(33);
    const raw = await pipe(png.slice(41, 41 + size), new DecompressionStream('deflate'));
    const stride = 3 * 4;
    const out = new Uint8Array(rgba.length);
    for (let y = 0; y < 4; y++) {
      expect(raw[y * (stride + 1)]).toBe(2);
      for (let i = 0; i < stride; i++) {
        out[y * stride + i] = raw[y * (stride + 1) + 1 + i] + (y > 0 ? out[(y - 1) * stride + i] : 0);
      }
    }
    expect([...out]).toEqual([...rgba]);
  });
});
